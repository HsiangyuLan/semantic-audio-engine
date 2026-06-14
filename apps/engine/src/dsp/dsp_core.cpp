// =============================================================================
//  Semantic Audio Engine — Phase 5.2 WASM DSP 核心（4-Track Polyphony）
//  dsp_core.cpp
//
//  本檔案是整個音訊管線中【唯一允許 sample-level 迴圈】的位置。
//
//  ─── 絕對紅線 (.cursorrules) ───
//   1. 所有 sample-level 運算僅在此檔案 (C++ → WASM) 完成。
//   2. 強制 AGC：禁止任何輸出 Peak 超過 0dBFS。
//      → Phase 5.2 升級為 tanh 母線軟壓縮 + hard ceiling 雙保險。
//   3. UI/DSP 嚴格解耦：本內核不持有任何 UI 狀態。
//
//  ─── Phase 5.2 多軌架構 ───
//
//   Phase 4.5：單一 g_voice 全域狀態（單音 monophonic）
//   Phase 5.2：g_voices[MAX_TRACKS=4]，每軌獨立保有：
//     • osc_phase / smoothed_freq        — 振盪器（square 相位累積）
//     • x1, x2, y1, y2                    — DF1 Biquad 延遲線
//     • env_current / gate_prev_open      — ADSR envelope
//     • current_gain / current_cutoff     — 一階 IIR 平滑
//
//   Sample loop：遍歷 4 軌、各別運算後加總到 mixedSample，
//   最後以 tanhf 軟飽和 → 0dBFS hard ceiling 寫入 output。
//
//  ─── Aliasing 安全防禦（80/20 規則）───
//
//   Square 波無 band-limited 處理時，高頻基波會折返出尖銳泛音雜訊。
//   Phase 5.2 採用 6 kHz 硬截斷：
//     if (freq > 6000.0f) freq = 6000.0f;
//
//   在 48 kHz 取樣率下，6 kHz 基波的奇次泛音 (18, 30, 42 kHz...) 的
//   折返頻率全數落在 18 kHz 以上，超出多數人耳上限，可接受。
//   未來 Phase 6+ 可改用 PolyBLEP 或 wavetable 取代硬截斷。
//
//  ─── Master Bus tanh 軟壓縮 ───
//
//   4 軌齊發時 mixedSample 可能 > 1.0 → 觸發 hard ceiling 削峰失真。
//   Phase 5.2 在加總後套 tanhf：
//     output = tanhf(mixed)
//
//   性質：
//     • |x| < 0.3：近線性，THD < 1%（不可聞）
//     • |x| → ∞：漸近 ±1，永不削峰（紅線 #2 強制 AGC）
//     • C^∞ 平滑可微，無不連續點
//
//   tanhf 在 WASM 為 ~30 cycles/call（libm 實現），128 samples × 375 blocks/s
//   = 1.44M cycles/sec，對 modern CPU 可忽略。
// =============================================================================

#include <emscripten/emscripten.h>
#include <cmath>
#include <math.h>
#include <stdint.h>

#include "Synthesizer.h"

// DSP Ignition：1 = 僅正弦預覽（PianoRoll MVP）；0 = Phase 5.2 四軌混音
#define DSP_IGNITION_SINE_ONLY 0

// =============================================================================
//  編譯期常數
// =============================================================================

#define BLOCK_SIZE 128
#define MAX_CHANNELS 2

// ─── Phase 5.2 4-Track Polyphony 常數 ────────────────────────────────────────
//
// 必須與 packages/dsp-protocol/src/dsp_parameters.ts 的 MAX_TRACKS、
// TRACK_STRIDE_BYTES、PARAM_ENUM 嚴格一致。
//
// 軌道數量上限 — 同步 dsp_parameters.ts 的 MAX_TRACKS
#define MAX_TRACKS 4

// 軌內 PARAM_ENUM 偏移（單位：float index，= bytes/4）
//   ⚠️ 必須與 dsp_parameters.ts PARAM_ENUM 順序完全一致
#define PARAM_ENUM_GAIN          0
#define PARAM_ENUM_CUTOFF        1
#define PARAM_ENUM_FILTER_MODE   2
#define PARAM_ENUM_GATE          3
#define PARAM_ENUM_RELEASE_MS    4
#define PARAM_ENUM_NOISE_MIX     5
#define PARAM_ENUM_FREQ          6
#define PARAM_ENUM_VELOCITY      7
#define PARAM_ENUM_DRIVE         8
#define PARAM_ENUM_IS_DRUM       9
#define PARAM_ENUM_DRUM_TYPE    10
#define PARAMS_PER_TRACK        11

// 全域 g_param_buffer 元素數 = MAX_TRACKS × PARAMS_PER_TRACK = 44
#define PARAM_COUNT (MAX_TRACKS * PARAMS_PER_TRACK)

// Aliasing 安全防禦上限（單位 Hz）— Phase 5.2 80/20 規則
#define ALIASING_GUARD_FREQ_MAX 6000.0f

// AGC ceiling：-0.0087 dBFS，留出 32-bit float 量化誤差餘裕
static const float kAgcCeiling = 0.999f;
static const float kAgcFloor = -0.999f;

// =============================================================================
//  Ring Buffer (Phase 2.2/2.3 PI 控制器漂移補償用) — 不變
// =============================================================================

#define RING_BUFFER_SIZE 16384
#define RING_BUFFER_MASK 16383

alignas(64) static float g_ring_buffer[RING_BUFFER_SIZE];
static uint32_t g_write_ptr = 0;
static double g_read_ptr = 0.0;

// =============================================================================
//  Phase 2.3 — PI Controller 狀態（共享，控制 ring buffer 消耗率）
// =============================================================================

static double g_resample_ratio = 1.0;
static double g_error_integral = 0.0;

static const double KP = 1e-6;
static const double KI = 1e-9;
static const double DEADBAND = 4.0;
static const double RATIO_MAX = 1.001;
static const double RATIO_MIN = 0.999;
static const double HARD_RESET_THRESHOLD = 4096.0;
static const double TARGET_FILL_LEVEL = (double)(RING_BUFFER_SIZE / 2);

// =============================================================================
//  靜態 buffer
// =============================================================================

alignas(16) static float g_input_buffer[BLOCK_SIZE * MAX_CHANNELS];
alignas(16) static float g_output_buffer[BLOCK_SIZE * MAX_CHANNELS];
alignas(16) static float g_param_buffer[PARAM_COUNT]; // 44 floats（4 軌 × 11）

// =============================================================================
//  共享 DSP 狀態（不分軌 — sample rate、smoothing α、pitch glide α）
// =============================================================================

static float g_smooth_alpha = 0.0042f;       // block-level cutoff IIR α
static float g_sample_rate = 48000.0f;
static float g_pitch_glide_alpha = 0.0f;     // init(): 1 - exp(-1/(sr*0.005))

// =============================================================================
//  Phase 6.3 — Polynomial Soft-Clipper（每軌獨立 drive）
// =============================================================================

class SoftClipper {
private:
    float m_drive = 1.0f;
    float m_preGain = 1.0f;
    float m_postGain = 1.0f;
public:
    SoftClipper() {}
    void setDrive(float drive) {
        m_drive = std::fmax(1.0f, std::fmin(drive, 5.0f));
        m_preGain = m_drive;
        m_postGain = 1.5f / std::sqrt(m_drive);
    }
    inline float process(float input) {
        float x = input * m_preGain;
        x = std::fmax(-1.0f, std::fmin(x, 1.0f));
        float y = x - (x * x * x) * 0.3333333f;
        return y * m_postGain;
    }
};

// =============================================================================
//  Phase 5.2 — Per-Track VoiceState（多軌核心）
//
//  每軌獨立保留所有跨 sample 的狀態。Sample loop 內以 g_voices[t] 存取。
//  alignas(64) 對齊 cache line — 4 軌 × 64 bytes = 256 bytes，剛好 4 cache lines。
// =============================================================================

struct VoiceState {
    // ── 振盪器 ────────────────────────────────────────
    float smoothed_freq;   // pitch glide IIR 平滑後頻率
    float osc_phase;       // [0, 1) 相位累積

    // ── DF1 Biquad delay line ─────────────────────────
    float x1, x2, y1, y2;

    // ── Envelope ──────────────────────────────────────
    float env_current;     // [0, 1] ADSR linear ramp 當前值
    bool  gate_prev_open;  // 邊緣偵測（GATE 0→1 觸發 biquad reset）

    // ── Macro tidal gain smoothing ───────────────────
    float current_gain;    // 一階 IIR 平滑後的「實際輸出增益」

    // ── Cutoff smoothing ──────────────────────────────
    float current_cutoff;  // 一階 IIR 平滑後的 normalized cutoff [0, 1]

    // ── Soft-clip drive ───────────────────────────────
    SoftClipper clipper;

    // ── Procedural Drum Synth（Phase 6.4）──────────────────────────────
    float drum_pitch_env;   // Kick pitch-drop envelope [0, 1]
    float drum_sine_phase;  // Kick sine phase [0, 1)
};

alignas(64) static VoiceState g_voices[MAX_TRACKS];

// ─── Denormal Guard ──────────────────────────────────────────────────────────
static volatile float g_denormal_guard = 1e-18f;

// ─── RESET_AND_PLAY 旗標（跨執行緒，由 AudioWorklet set_reset_flag(1) 寫入）──
//
//  TS SemanticBridge → SAB CONTROL.SIGNAL_FLAG
//  → Worklet Atomics.exchange → set_reset_flag(1)
//  → process_audio_block() 開頭偵測 → 全狀態歸零 → g_reset_pending = 0
//
//  volatile 確保編譯器不快取寄存器副本（單一 worklet 執行緒存取，無需 atomic）。
static volatile int g_reset_pending = 0;

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

// =============================================================================
//  Phase 4 — Macro Gain Tidal Smoothing（每軌套用）
// =============================================================================
static const float MACRO_GAIN_ALPHA = 0.0000138f;

// =============================================================================
//  LCG 白噪音引擎（共享 — 跨軌噪音相位隨機可接受）
// =============================================================================

static uint32_t g_lcg_seed = 196314165u;

static inline float generate_noise() {
    g_lcg_seed = g_lcg_seed * 1664525u + 1013904223u;
    return ((float)g_lcg_seed / 2147483648.0f) - 1.0f;
}

// =============================================================================
//  內部 helper（inline）
// =============================================================================

// hard ceiling：tanh 軟壓縮後的最後保險
static inline float hard_ceiling(float x) {
    if (x > kAgcCeiling) return kAgcCeiling;
    if (x < kAgcFloor) return kAgcFloor;
    return x;
}

// 4-point Cubic Hermite 插值（ring buffer 消耗用，多軌共享）
static inline float hermite_interpolate(
    float y0, float y1, float y2, float y3, float mu
) {
    const float c0 = y1;
    const float c1 = 0.5f * (y2 - y0);
    const float c2 = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
    const float c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2);
    return ((c3 * mu + c2) * mu + c1) * mu + c0;
}

// =============================================================================
//  公開 API
// =============================================================================

extern "C" {

// Forward declarations
void push_sample(float sample);
float read_interpolated_sample(double fractional_position);

// ─── Per-track helper：將參數預設值寫入指定軌的 g_param_buffer 條目 ─────────
static inline void seed_track_params(int t) {
    const int base = t * PARAMS_PER_TRACK;
    g_param_buffer[base + PARAM_ENUM_GAIN]        = 1.0f;
    g_param_buffer[base + PARAM_ENUM_CUTOFF]      = 1.0f;
    g_param_buffer[base + PARAM_ENUM_FILTER_MODE] = 0.0f;
    g_param_buffer[base + PARAM_ENUM_GATE]        = 0.0f;
    g_param_buffer[base + PARAM_ENUM_RELEASE_MS]  = 50.0f;
    g_param_buffer[base + PARAM_ENUM_NOISE_MIX]   = 0.0f;
    g_param_buffer[base + PARAM_ENUM_FREQ]        = 440.0f;
    g_param_buffer[base + PARAM_ENUM_VELOCITY]    = 1.0f;
    g_param_buffer[base + PARAM_ENUM_DRIVE]       = 1.0f;
    g_param_buffer[base + PARAM_ENUM_IS_DRUM]     = 0.0f;
    g_param_buffer[base + PARAM_ENUM_DRUM_TYPE]   = 1.0f; // melodic: 1=square default
}

// ─── Per-track helper：重置軌道的 VoiceState ────────────────────────────────
static inline void reset_voice(int t) {
    VoiceState& v = g_voices[t];
    v.smoothed_freq  = 440.0f;
    v.osc_phase      = 0.0f;
    v.x1 = v.x2 = v.y1 = v.y2 = 0.0f;
    v.env_current    = 0.0f;
    v.gate_prev_open = false;
    v.current_gain   = 1.0f;
    v.current_cutoff = 1.0f;
    v.clipper.setDrive(1.0f);
    v.drum_pitch_env  = 0.0f;
    v.drum_sine_phase = 0.0f;
}

// ─────────────────────────────────────────────────────────────────────────────
//  init() — 由 AudioWorkletProcessor 在 constructor 中呼叫一次
// ─────────────────────────────────────────────────────────────────────────────
EMSCRIPTEN_KEEPALIVE
void init(float sample_rate, float smooth_ms) {
    if (sample_rate < 8000.0f || sample_rate > 192000.0f) {
        sample_rate = 48000.0f;
    }
    if (smooth_ms < 0.1f || smooth_ms > 1000.0f) {
        smooth_ms = 5.0f;
    }
    g_sample_rate = sample_rate;
    const float tau_sec = smooth_ms * 0.001f;
    g_smooth_alpha = 1.0f - expf(-1.0f / (tau_sec * sample_rate));

    // 清空整個 param buffer，再依軌種子化
    for (int i = 0; i < PARAM_COUNT; i++) {
        g_param_buffer[i] = 0.0f;
    }
    for (int t = 0; t < MAX_TRACKS; t++) {
        seed_track_params(t);
        reset_voice(t);
    }

    g_pitch_glide_alpha = 1.0f - expf(-1.0f / (g_sample_rate * 0.005f));

    // PI 控制器復位
    g_resample_ratio = 1.0;
    g_error_integral = 0.0;

    g_write_ptr = 0;
    const uint32_t target_lag = (uint32_t)(RING_BUFFER_SIZE / 2);
    g_read_ptr = (double)((g_write_ptr - target_lag) & RING_BUFFER_MASK);

    for (int i = 0; i < RING_BUFFER_SIZE; i++) {
        g_ring_buffer[i] = 0.0f;
    }

    synthesizer_reset();
}

// ─── 指標定錨 API ────────────────────────────────────────────────────────────

EMSCRIPTEN_KEEPALIVE
float* get_input_ptr() { return g_input_buffer; }

EMSCRIPTEN_KEEPALIVE
float* get_output_ptr() { return g_output_buffer; }

EMSCRIPTEN_KEEPALIVE
float* get_param_ptr() { return g_param_buffer; }

// ─── RESET_AND_PLAY 信號接收 API ─────────────────────────────────────────────
//
//  AudioWorklet process() 在 Atomics.exchange 攔截到 SIGNAL_FLAG=1 後呼叫此函式，
//  將 g_reset_pending 設為 1。下一個 process_audio_block() 開頭的攔截邏輯
//  執行完整重置後自動清零。
EMSCRIPTEN_KEEPALIVE
void set_reset_flag(int v) {
    g_reset_pending = v;
}

// ─── DSP Ignition：startBeat (SAB int32 index 0, ×1000) → sine frequency ─────
EMSCRIPTEN_KEEPALIVE
void set_start_beat_scaled(int32_t beat_scaled) {
    synthesizer_set_start_beat_scaled(beat_scaled);
}

// ─── DSP Ignition：Gate (SAB int32 index 1) — 0=silent, non-zero=sine output ──
EMSCRIPTEN_KEEPALIVE
void set_gate_open(int32_t gate) {
    synthesizer_set_gate_open(gate);
}

// ─── 常數查詢 API ────────────────────────────────────────────────────────────

EMSCRIPTEN_KEEPALIVE
int get_block_size() { return BLOCK_SIZE; }

EMSCRIPTEN_KEEPALIVE
int get_max_channels() { return MAX_CHANNELS; }

EMSCRIPTEN_KEEPALIVE
int get_param_count() { return PARAM_COUNT; }

EMSCRIPTEN_KEEPALIVE
int get_max_tracks() { return MAX_TRACKS; }

// ─────────────────────────────────────────────────────────────────────────────
//  process_audio_block() — Phase 5.2 多軌混音主函式
//
//  ─── 三段式架構 ───
//   [A] Block-Average PI 更新（共享 ring buffer 漂移補償）
//   [B] Producer：input → ring buffer
//   [C] Per-Track Pre-compute：每軌讀參數 + 計算 Biquad coef + envelope rate
//   [D] Sample Loop：4 軌各自合成 → 加總 → tanh 軟壓縮 → output
// ─────────────────────────────────────────────────────────────────────────────
EMSCRIPTEN_KEEPALIVE
void process_audio_block(int num_samples) {
    if (num_samples <= 0 || num_samples > BLOCK_SIZE) {
        return;
    }

    // ═══════════════════════════════════════════════════════════════════════
    //  [RESET] RESET_AND_PLAY 攔截（載入新 DAWSession 時由 Worklet 觸發）
    //
    //  重置項目：
    //    1. 全部 4 軌 VoiceState（osc_phase / biquad delay / envelope / gain）
    //    2. Ring buffer 寫指標歸零 + 讀指標定錨至 target_lag（= SIZE/2）
    //    3. PI 控制器積分器清零、ratio 歸 1.0
    //  不重置：g_sample_rate / g_smooth_alpha / g_pitch_glide_alpha（由 init() 設定）
    // ═══════════════════════════════════════════════════════════════════════
    if (g_reset_pending) {
        g_reset_pending = 0;

        for (int t = 0; t < MAX_TRACKS; t++) {
            reset_voice(t);
        }

        g_write_ptr = 0;
        const uint32_t target_lag = (uint32_t)(RING_BUFFER_SIZE / 2);
        g_read_ptr = (double)((uint32_t)(0u - target_lag) & RING_BUFFER_MASK);
        g_error_integral = 0.0;
        g_resample_ratio = 1.0;

        synthesizer_reset();
    }

#if DSP_IGNITION_SINE_ONLY
    synthesizer_render_block(g_output_buffer, num_samples, g_sample_rate);
    return;
#endif

    // ═══════════════════════════════════════════════════════════════════════
    //  [A] Block-Average PI 更新（共享，與軌道無關）
    // ═══════════════════════════════════════════════════════════════════════
    {
        const uint32_t read_int = (uint32_t)g_read_ptr;
        const uint32_t fill_raw = (g_write_ptr - read_int) & RING_BUFFER_MASK;
        const double current_fill = (double)fill_raw;
        const double raw_error = current_fill - TARGET_FILL_LEVEL;

        if (fabs(raw_error) > HARD_RESET_THRESHOLD) {
            const uint32_t target_lag = (uint32_t)(RING_BUFFER_SIZE / 2);
            g_read_ptr = (double)((g_write_ptr - target_lag) & RING_BUFFER_MASK);
            g_error_integral = 0.0;
            g_resample_ratio = 1.0;
        } else {
            double effective_error = 0.0;
            if (raw_error > DEADBAND) {
                effective_error = raw_error - DEADBAND;
            } else if (raw_error < -DEADBAND) {
                effective_error = raw_error + DEADBAND;
            }
            g_error_integral += effective_error;
            double new_ratio = 1.0
                + (effective_error * KP)
                + (g_error_integral * KI);
            if (new_ratio > RATIO_MAX) {
                new_ratio = RATIO_MAX;
                g_error_integral -= effective_error;
            } else if (new_ratio < RATIO_MIN) {
                new_ratio = RATIO_MIN;
                g_error_integral -= effective_error;
            }
            g_resample_ratio = new_ratio;
        }
    }

    float* __restrict__ in = g_input_buffer;
    float* __restrict__ out = g_output_buffer;

    // ═══════════════════════════════════════════════════════════════════════
    //  [B] Producer — input 全數寫入 ring buffer（漂移補償用）
    // ═══════════════════════════════════════════════════════════════════════
    for (int i = 0; i < num_samples; i++) {
        push_sample(in[i]);
    }

    // ═══════════════════════════════════════════════════════════════════════
    //  [C] Per-Track Pre-compute（block-level，sample loop 外）
    //
    //  為每軌一次性計算：
    //    • Biquad b0/b1/b2/a1/a2（cutoff IIR 平滑後對映 RBJ Cookbook）
    //    • envelope attack/release linear ramp 速率
    //    • noise_mix / vel_param 範圍 clamp
    //    • GATE 邊緣偵測（觸發 biquad hard reset 阻斷 NaN 病毒）
    //
    //  陣列大小固定 4，編譯器可完全展開。
    // ═══════════════════════════════════════════════════════════════════════
    float t_b0[MAX_TRACKS], t_b1[MAX_TRACKS], t_b2[MAX_TRACKS];
    float t_a1[MAX_TRACKS], t_a2[MAX_TRACKS];
    float t_target_gain[MAX_TRACKS];
    float t_attack_inc[MAX_TRACKS], t_release_dec[MAX_TRACKS];
    bool  t_gate_open[MAX_TRACKS];
    float t_noise_mix[MAX_TRACKS];
    float t_vel[MAX_TRACKS];
    bool  t_is_drum[MAX_TRACKS];
    int   t_drum_type[MAX_TRACKS];

    for (int t = 0; t < MAX_TRACKS; t++) {
        const int base = t * PARAMS_PER_TRACK;
        VoiceState& v = g_voices[t];

        // ─── target_gain ─────────────────────────────────────────────────
        float tg = g_param_buffer[base + PARAM_ENUM_GAIN];
        if (!isfinite(tg)) tg = 1.0f;
        t_target_gain[t] = tg;

        // ─── cutoff IIR 平滑 + RBJ 係數（block-level）─────────────────────
        float target_cutoff = g_param_buffer[base + PARAM_ENUM_CUTOFF];
        if (!isfinite(target_cutoff)) target_cutoff = 1.0f;
        if (target_cutoff < 0.0f) target_cutoff = 0.0f;
        else if (target_cutoff > 1.0f) target_cutoff = 1.0f;

        float fmode = g_param_buffer[base + PARAM_ENUM_FILTER_MODE];
        if (!isfinite(fmode)) fmode = 0.0f;

        float is_drum_p = g_param_buffer[base + PARAM_ENUM_IS_DRUM];
        if (!isfinite(is_drum_p)) is_drum_p = 0.0f;
        t_is_drum[t] = (is_drum_p >= 0.5f);

        float drum_type_p = g_param_buffer[base + PARAM_ENUM_DRUM_TYPE];
        if (!isfinite(drum_type_p)) drum_type_p = 0.0f;
        if (drum_type_p < 0.0f) drum_type_p = 0.0f;
        else if (drum_type_p > 2.0f) drum_type_p = 2.0f;
        t_drum_type[t] = (int)(drum_type_p + 0.5f);

        float effective_cutoff = target_cutoff;
        bool is_hpf = (fmode > 0.5f);
        if (t_is_drum[t]) {
            if (t_drum_type[t] == 0) {
                // Kick: LPF body, ignore user HPF
                is_hpf = false;
                effective_cutoff = std::fmin(effective_cutoff, 0.55f);
            } else if (t_drum_type[t] == 1) {
                // Snare: band-ish LPF around mid cutoff
                is_hpf = false;
                effective_cutoff = std::fmax(0.35f, std::fmin(0.65f, effective_cutoff));
            } else {
                // Hi-hat: bright HPF
                is_hpf = true;
                effective_cutoff = std::fmax(0.72f, effective_cutoff);
            }
        }

        v.current_cutoff += g_smooth_alpha * (effective_cutoff - v.current_cutoff);

        const float freq_hz = 20.0f * powf(600.0f, v.current_cutoff);
        const float w0 = 2.0f * (float)M_PI * freq_hz / g_sample_rate;
        const float bq_alpha = sinf(w0) / (2.0f * 0.7071f);
        const float cosw = cosf(w0);
        const float a0_inv = 1.0f / (1.0f + bq_alpha);
        t_a1[t] = (-2.0f * cosw) * a0_inv;
        t_a2[t] = (1.0f - bq_alpha) * a0_inv;

        if (is_hpf) {
            const float opc = 1.0f + cosw;
            t_b0[t] = (opc * 0.5f) * a0_inv;
            t_b1[t] = (-opc) * a0_inv;
            t_b2[t] = t_b0[t];
        } else {
            const float omc = 1.0f - cosw;
            t_b0[t] = (omc * 0.5f) * a0_inv;
            t_b1[t] = omc * a0_inv;
            t_b2[t] = t_b0[t];
        }

        // ─── envelope rates ──────────────────────────────────────────────
        float gate_p = g_param_buffer[base + PARAM_ENUM_GATE];
        if (!isfinite(gate_p)) gate_p = 0.0f;
        const bool gate_open = (gate_p > 0.5f);
        t_gate_open[t] = gate_open;

        float release_ms = g_param_buffer[base + PARAM_ENUM_RELEASE_MS];
        if (!isfinite(release_ms) || release_ms < 1.0f) release_ms = 50.0f;
        if (release_ms > 10000.0f) release_ms = 10000.0f;

        if (t_is_drum[t]) {
            if (t_drum_type[t] == 0) {
                t_attack_inc[t]  = 1.0f / (g_sample_rate * 0.0015f); // 1.5 ms
                t_release_dec[t] = 1.0f / (g_sample_rate * release_ms * 0.001f);
            } else if (t_drum_type[t] == 1) {
                t_attack_inc[t]  = 1.0f / (g_sample_rate * 0.002f);  // 2 ms
                t_release_dec[t] = 1.0f / (g_sample_rate * 0.100f);  // 100 ms snare tail
            } else {
                t_attack_inc[t]  = 1.0f / (g_sample_rate * 0.0008f); // 0.8 ms
                t_release_dec[t] = 1.0f / (g_sample_rate * 0.035f);  // 35 ms hihat
            }
        } else {
            // 旋律軌 release 下限 15ms，避免極短 release 造成 click
            if (release_ms < 15.0f) release_ms = 15.0f;
            t_attack_inc[t]  = 1.0f / (g_sample_rate * 0.010f);
            t_release_dec[t] = 1.0f / (g_sample_rate * release_ms * 0.001f);
        }

        // ─── GATE 0→1：hard reset DF1 延遲線 + drum pitch env ─────────────
        if (gate_open && !v.gate_prev_open) {
            v.x1 = v.x2 = v.y1 = v.y2 = 0.0f;
            if (t_is_drum[t] && t_drum_type[t] == 0) {
                v.drum_pitch_env  = 1.0f;
                v.drum_sine_phase = 0.0f;
            }
        }
        v.gate_prev_open = gate_open;

        // ─── noise_mix ───────────────────────────────────────────────────
        float nm = g_param_buffer[base + PARAM_ENUM_NOISE_MIX];
        if (!isfinite(nm) || nm < 0.0f) nm = 0.0f;
        if (nm > 1.0f) nm = 1.0f;
        t_noise_mix[t] = nm;

        // ─── velocity ────────────────────────────────────────────────────
        float vp = g_param_buffer[base + PARAM_ENUM_VELOCITY];
        if (!isfinite(vp) || vp < 0.0f) vp = 0.0f;
        if (vp > 1.0f) vp = 1.0f;
        t_vel[t] = vp;

        // ─── soft-clip drive ─────────────────────────────────────────────
        float drive = g_param_buffer[base + PARAM_ENUM_DRIVE];
        if (!isfinite(drive)) drive = 1.0f;
        if (drive < 1.0f) drive = 1.0f;
        else if (drive > 5.0f) drive = 5.0f;
        v.clipper.setDrive(drive);
    }

    // ═══════════════════════════════════════════════════════════════════════
    //  [D] Sample Loop — 4 軌獨立合成 → 加總 → tanh 軟壓縮
    // ═══════════════════════════════════════════════════════════════════════
    const double size_d = (double)RING_BUFFER_SIZE;
    const float inv_sr = 1.0f / g_sample_rate;

    for (int i = 0; i < num_samples; i++) {
        // 維持 ring 消耗率（PI/ASRC 水位一致）— 結果丟棄
        (void)read_interpolated_sample(g_read_ptr);

        // ── 4 軌獨立合成並加總 ──────────────────────────────────────────
        double mixed = 0.0;

        for (int t = 0; t < MAX_TRACKS; t++) {
            const int base = t * PARAMS_PER_TRACK;
            VoiceState& v = g_voices[t];

            float y = 0.0f;

            if (t_is_drum[t]) {
                // ─── Procedural Drum Synth（Phase 6.4）────────────────────
                if (t_drum_type[t] == 0) {
                    // Kick/808: sine + exponential pitch drop → SoftClipper
                    float base_f = g_param_buffer[base + PARAM_ENUM_FREQ];
                    if (!isfinite(base_f)) base_f = 55.0f;
                    if (base_f < 30.0f) base_f = 30.0f;
                    else if (base_f > 120.0f) base_f = 120.0f;

                    const float kick_start_hz = 150.0f;
                    const float kick_f =
                        base_f + (kick_start_hz - base_f) * v.drum_pitch_env;

                    v.drum_sine_phase += kick_f * inv_sr;
                    if (v.drum_sine_phase >= 1.0f) {
                        v.drum_sine_phase -= floorf(v.drum_sine_phase);
                    }
                    y = sinf(2.0f * (float)M_PI * v.drum_sine_phase);
                    if (t_noise_mix[t] > 0.0f) {
                        y += generate_noise() * t_noise_mix[t];
                    }

                    v.drum_pitch_env *= 0.9990f;
                    if (v.drum_pitch_env < 0.001f) v.drum_pitch_env = 0.0f;
                } else {
                    // Snare / Hi-hat: white noise → bandpass-ish biquad
                    const float noise = generate_noise();
                    y = fmaf(t_b0[t], noise,
                             fmaf(t_b1[t], v.x1,
                                  fmaf(t_b2[t], v.x2,
                                       fmaf(-t_a1[t], v.y1, -t_a2[t] * v.y2))));

                    y += g_denormal_guard;
                    y -= g_denormal_guard;

                    v.x2 = v.x1; v.x1 = noise;
                    v.y2 = v.y1; v.y1 = y;
                }
            } else {
                // ─── 1. 頻率讀取 + Aliasing Guard 6 kHz ─────────────────
                float target_f = g_param_buffer[base + PARAM_ENUM_FREQ];
                if (!isfinite(target_f)) target_f = 440.0f;
                if (target_f < 20.0f) target_f = 20.0f;
                else if (target_f > ALIASING_GUARD_FREQ_MAX) {
                    target_f = ALIASING_GUARD_FREQ_MAX;
                }

                // ─── 2. Pitch glide IIR 平滑（τ=5ms）────────────────────
                v.smoothed_freq += g_pitch_glide_alpha * (target_f - v.smoothed_freq);

                // ─── 3. 相位累積 square 振盪 ────────────────────────────
                v.osc_phase += v.smoothed_freq * inv_sr;
                if (v.osc_phase >= 1.0f) {
                    v.osc_phase -= floorf(v.osc_phase);
                }
                const float raw_osc = (v.osc_phase < 0.5f) ? 1.0f : -1.0f;

                // ─── 4. LCG 噪音注入 ─────────────────────────────────────
                const float noise = generate_noise() * t_noise_mix[t];
                const float mix = raw_osc + noise;

                // ─── 5. DF1 Biquad（fmaf 鏈優化）─────────────────────────
                y = fmaf(t_b0[t], mix,
                         fmaf(t_b1[t], v.x1,
                              fmaf(t_b2[t], v.x2,
                                   fmaf(-t_a1[t], v.y1, -t_a2[t] * v.y2))));

                // ─── 6. Denormal 防禦 ────────────────────────────────────
                y += g_denormal_guard;
                y -= g_denormal_guard;

                // ─── 7. 更新 DF1 delay line ──────────────────────────────
                v.x2 = v.x1; v.x1 = mix;
                v.y2 = v.y1; v.y1 = y;
            }

            // ─── 8. ADSR：Attack→Sustain(1.0) while gate open；Release 僅遞減至 0
            if (t_gate_open[t]) {
                v.env_current += t_attack_inc[t];
                if (v.env_current > 1.0f) v.env_current = 1.0f;
            } else {
                v.env_current -= t_release_dec[t];
                if (v.env_current < 0.0f) v.env_current = 0.0f;
            }

            // ─── 9. envelope shaping ───────────────────────────────────
            y *= v.env_current;

            // ─── 10. polynomial soft-clip（濾波 + envelope 後）──────────
            y = v.clipper.process(y);

            // ─── 11. Macro tidal gain smoothing（per-track）─────────────
            v.current_gain += MACRO_GAIN_ALPHA * (t_target_gain[t] - v.current_gain);

            // ─── 12. 加總到母線（gain × velocity 正交）──────────────────
            //     使用 64-bit 中介累計（4 軌相加最大 ~4.0，dynamic range 充足）
            mixed += (double)y * (double)v.current_gain * (double)t_vel[t];
        }

        // ── Master Bus tanh 軟壓縮（紅線 #2 強制 AGC）────────────────────
        // tanhf：4 軌齊發時 mixed 可達 4.0 → tanh(4.0) ≈ 0.9993，永不削峰。
        // 小訊號區（|x| < 0.3）幾乎線性，THD < 1% 不可聞。
        float out_sample = tanhf((float)mixed);

        // ── 最終 hard ceiling（理論上不會觸發，雙重保險）───────────────
        out_sample = hard_ceiling(out_sample);

        out[i] = out_sample;

        // ── 推進 read pointer（共享 PI ratio）────────────────────────────
        g_read_ptr += g_resample_ratio;
        if (g_read_ptr >= size_d) {
            g_read_ptr -= size_d;
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
//  reset() — 重置所有 VoiceState（音訊鏈重連 / 暫停恢復時呼叫）
// ─────────────────────────────────────────────────────────────────────────────
EMSCRIPTEN_KEEPALIVE
void reset() {
    for (int t = 0; t < MAX_TRACKS; t++) {
        reset_voice(t);
    }
    synthesizer_reset();
}

// ─────────────────────────────────────────────────────────────────────────────
//  Phase 2.2 — Ring Buffer API（不變）
// ─────────────────────────────────────────────────────────────────────────────

EMSCRIPTEN_KEEPALIVE
void push_sample(float sample) {
    g_ring_buffer[g_write_ptr & RING_BUFFER_MASK] = sample;
    g_write_ptr = (g_write_ptr + 1) & RING_BUFFER_MASK;
}

EMSCRIPTEN_KEEPALIVE
float read_interpolated_sample(double fractional_position) {
    if (!isfinite(fractional_position)) return 0.0f;
    const double int_part = floor(fractional_position);
    const float mu = (float)(fractional_position - int_part);
    const int32_t i_center = (int32_t)int_part;
    const uint32_t i0 = ((uint32_t)(i_center - 1)) & RING_BUFFER_MASK;
    const uint32_t i1 = ((uint32_t)(i_center))     & RING_BUFFER_MASK;
    const uint32_t i2 = ((uint32_t)(i_center + 1)) & RING_BUFFER_MASK;
    const uint32_t i3 = ((uint32_t)(i_center + 2)) & RING_BUFFER_MASK;
    return hermite_interpolate(
        g_ring_buffer[i0], g_ring_buffer[i1],
        g_ring_buffer[i2], g_ring_buffer[i3], mu
    );
}

// ─────────────────────────────────────────────────────────────────────────────
//  診斷 / Telemetry Getters
// ─────────────────────────────────────────────────────────────────────────────

EMSCRIPTEN_KEEPALIVE
uint32_t get_write_ptr() { return g_write_ptr; }

EMSCRIPTEN_KEEPALIVE
double get_read_ptr() { return g_read_ptr; }

EMSCRIPTEN_KEEPALIVE
int get_ring_buffer_size() { return RING_BUFFER_SIZE; }

EMSCRIPTEN_KEEPALIVE
double get_resample_ratio() { return g_resample_ratio; }

EMSCRIPTEN_KEEPALIVE
int get_buffer_fill_level() {
    const uint32_t read_int = (uint32_t)g_read_ptr;
    return (int)((g_write_ptr - read_int) & RING_BUFFER_MASK);
}

/**
 * get_track_current_gain — 診斷用：回傳指定軌道的 macro tidal gain
 * 越界回 0；不可在 process 路徑內呼叫。
 */
EMSCRIPTEN_KEEPALIVE
float get_track_current_gain(int track_index) {
    if (track_index < 0 || track_index >= MAX_TRACKS) return 0.0f;
    return g_voices[track_index].current_gain;
}

}  // extern "C"
