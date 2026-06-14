/**
 * =============================================================================
 *  Semantic Audio Engine — Phase 5.2 SAB 記憶體佈局 SSOT (4-Track Polyphony)
 *  dsp_parameters.ts
 *
 *  此檔為跨 origin / 跨 thread / 跨語言（TS ↔ C++）的單一真相源 (SSOT)。
 *
 *  ─── Phase 5.2 重構：4-Track Polyphony Stride 架構 ───
 *
 *   舊設計 (Phase 4.5)：單軌 (Monophonic) 8 個 PARAM 掛在 byte 64-95。
 *   新設計 (Phase 5.2+)：4 軌共 44 個 PARAM 連續排列在 byte 64-239：
 *
 *     Track 0 → bytes 64-107   (stride offset 0)
 *     Track 1 → bytes 108-151  (stride offset 44)
 *     Track 2 → bytes 152-195  (stride offset 88)
 *     Track 3 → bytes 196-239  (stride offset 132)
 *
 *   每軌內部 11 × float32 順序固定（見 PARAM_ENUM）：
 *     +0   GAIN, +4   CUTOFF, +8   FILTER_MODE, +12  GATE,
 *     +16  RELEASE_MS, +20  NOISE_MIX, +24  FREQ, +28  VELOCITY,
 *     +32  DRIVE, +36  IS_DRUM, +40  DRUM_TYPE
 *
 *  ─── 區段化記憶體模型 (Region-based Memory Model) ───
 *
 *    ┌──────────────────────────────────────────────────────────────────────┐
 *    │ Bytes 0-31    TELEMETRY  (8 × int32, 引擎→UI)                         │
 *    │   • RATIO_SCALED  byte 0  (Atomics int32)                             │
 *    │   • BUFFER_FILL   byte 4  (Atomics int32)                             │
 *    │                                                                        │
 *    │ Bytes 32-63   CONTROL    (8 × int32, 雙向控制)                        │
 *    │   • SIGNAL_FLAG   byte 32 (Atomics int32, Phase 5+ 預留)              │
 *    │   • OWNER_AI      byte 36 (Atomics int32, Phase 4.5 mutex)            │
 *    │                                                                        │
 *    │ Bytes 64-239  PARAMETER  (4 軌 × 44 bytes/軌 = 176 bytes)             │
 *    │   ▶ 每軌透過 getTrackOffset(trackIdx, paramEnum) 計算位址             │
 *    │                                                                        │
 *    │ Bytes 192-255 RESERVED   (Phase 6+ 多 voice / EQ band / FX bus)       │
 *    └──────────────────────────────────────────────────────────────────────┘
 *
 *  ─── Stride 設計優勢 ───
 *   • Cache-line 對齊：32 bytes/track 完美塞進 64-byte L1 cache line（×2）
 *   • C++ 端用 g_param_buffer[track*8 + param] 連續訪問 → 預取友好
 *   • Worklet bulk memcpy 一次傳輸所有 4 軌 32 floats → 零 JS 邏輯開銷
 *   • 新增軌道只需擴 MAX_TRACKS（< 8 受 256-byte SAB 限制）
 *
 *  ─── 反向相容（Phase 4.5 → 5.2） ───
 *   `MEMORY_MAP.PARAMETER.GAIN = 64` 仍指向 Track 0 的 GAIN，
 *   舊 caller (KB / MIDI / vibe slider / single-vibe AI compile) 全部
 *   隱含寫入 Track 0，行為與單音時代一致。
 *
 *  ─── Track 0 的角色（架構約定） ───
 *   • Track 0 為「互動 / 監聽」軌 — KB、Web MIDI、滑桿 vibe、單一 AI 編譯
 *   • Tracks 1-3 為「DAW playback」軌 — Phase 5.1 DAWSession 多軌排程使用
 * =============================================================================
 */

// =============================================================================
//  Phase 5.2 — 多軌核心常數
// =============================================================================

/** 同時可發聲軌道上限（VoiceState 陣列長度與 Cache-line 共設計） */
export const MAX_TRACKS = 4;

/** 每軌記憶體 stride（bytes）。44 bytes = 11 × float32 */
export const TRACK_STRIDE_BYTES = 44;

/**
 * PARAM_ENUM — 軌內參數的 byte offset（相對於該軌起始）
 *
 * ⚠️ 順序必須與 C++ `dsp_core.cpp` 的 `PARAM_ENUM_*` 巨集嚴格一致。
 *    新增參數時必須同步修改三處：
 *      1. 此處 PARAM_ENUM
 *      2. C++ PARAM_ENUM_* 巨集
 *      3. 增量超過 32 bytes 必須擴 TRACK_STRIDE_BYTES
 */
export const PARAM_ENUM = {
  GAIN:        0,   // 線性增益乘數 [0, 2]
  CUTOFF:      4,   // 正規化 cutoff [0, 1]，對數映射 20Hz~12kHz
  FILTER_MODE: 8,   // 0.0=LPF, 1.0=HPF
  GATE:        12,  // 0.0=Release, 1.0=Attack（envelope 觸發）
  RELEASE_MS:  16,  // Envelope release 時長 [10, 2000] ms
  NOISE_MIX:   20,  // 白噪音混合比例 [0, 0.1]
  FREQ:        24,  // square 基波頻率 (Hz) — Aliasing guard 在 C++ 內 clamp ≤ 6 kHz
  VELOCITY:    28,  // 演奏力度 [0, 1]（macro gain × ADSR 後乘算）
  DRIVE:       32,  // 多項式 soft-clip 驅動 [1.0, 5.0]；1.0=純淨不失真
  IS_DRUM:     36,  // 0.0=合成器, 1.0=演算法鼓機
  /**
   * isDrum=1：0=Kick/808, 1=Snare, 2=Hi-hat
   * isDrum=0（旋律軌）：0=Sine, 1=Square（預設）, 2=Sawtooth
   */
  DRUM_TYPE:   40,
} as const;

/** 每軌 float32 數量（= TRACK_STRIDE_BYTES / 4） */
export const PARAMS_PER_TRACK = TRACK_STRIDE_BYTES >> 2; // = 11

// =============================================================================
//  PARAMETER 區段邊界
// =============================================================================

/** PARAMETER 區段起始 byte（即 Track 0 的起點） */
export const PARAMETER_REGION_START_BYTE = 64;

/** PARAMETER 區段結束 byte（半開區間 [start, end)） */
export const PARAMETER_REGION_END_BYTE =
  PARAMETER_REGION_START_BYTE + MAX_TRACKS * TRACK_STRIDE_BYTES; // = 240

// =============================================================================
//  getTrackOffset — Stride 位址計算（核心 SSOT 函式）
//
//  公式：absoluteByteOffset = 64 + (trackIndex × 32) + paramEnumOffset
//
//  範例：
//    getTrackOffset(0, PARAM_ENUM.GAIN)     === 64
//    getTrackOffset(0, PARAM_ENUM.FREQ)     === 88
//    getTrackOffset(1, PARAM_ENUM.GAIN)     === 96
//    getTrackOffset(2, PARAM_ENUM.GATE)     === 140
//    getTrackOffset(3, PARAM_ENUM.VELOCITY) === 188
//
//  防禦：trackIndex 越界 / paramEnumOffset 不對齊 → throw RangeError。
//  Hot path（worklet/sample-loop）不應呼叫此函式 — 應預先計算並快取。
// =============================================================================
export function getTrackOffset(
  trackIndex: number,
  paramEnumOffset: number
): number {
  if (
    !Number.isInteger(trackIndex) ||
    trackIndex < 0 ||
    trackIndex >= MAX_TRACKS
  ) {
    throw new RangeError(
      `[getTrackOffset] trackIndex ${trackIndex} 越界 [0, ${MAX_TRACKS})`
    );
  }
  if (
    !Number.isInteger(paramEnumOffset) ||
    paramEnumOffset < 0 ||
    paramEnumOffset >= TRACK_STRIDE_BYTES ||
    (paramEnumOffset & 0x3) !== 0
  ) {
    throw new RangeError(
      `[getTrackOffset] paramEnumOffset ${paramEnumOffset} 必須為 [0, ${TRACK_STRIDE_BYTES}) 內 4-byte 對齊`
    );
  }
  return PARAMETER_REGION_START_BYTE + trackIndex * TRACK_STRIDE_BYTES + paramEnumOffset;
}

// =============================================================================
//  MEMORY_MAP — 主 SSOT（Phase 4.5 既有結構保留 → Track 0 alias）
// =============================================================================
export const MEMORY_MAP = {
  /** TELEMETRY 區段 — 引擎寫入，UI 讀取 (Atomics int32) */
  TELEMETRY: {
    RATIO_SCALED: 0,
    BUFFER_FILL: 4,
    // bytes 8-31 reserved
    // Ignition MVP: int32 index 1 repurposed as IGNITION_GATE (0=silent, 1=sine).
    // Main-site worklet does not write BUFFER_FILL during Ignition; see semantic-bridge-processor.
  },

  /** CONTROL 區段 — 雙向控制旗標 (Atomics int32) */
  CONTROL: {
    SIGNAL_FLAG: 32,
    OWNER_AI: 36,
    // bytes 40-63 reserved
  },

  /**
   * PARAMETER 區段 — Track 0 alias
   *
   * Phase 5.2 後 Track 0 是「監聽軌」（KB / MIDI / vibe slider / Phase 4 single-vibe AI
   * compile 都隱含寫入此處）。其餘 Tracks 1-3 透過 getTrackOffset 動態定址。
   */
  PARAMETER: {
    GAIN:        PARAMETER_REGION_START_BYTE + PARAM_ENUM.GAIN,        // 64
    CUTOFF:      PARAMETER_REGION_START_BYTE + PARAM_ENUM.CUTOFF,      // 68
    FILTER_MODE: PARAMETER_REGION_START_BYTE + PARAM_ENUM.FILTER_MODE, // 72
    GATE:        PARAMETER_REGION_START_BYTE + PARAM_ENUM.GATE,        // 76
    RELEASE_MS:  PARAMETER_REGION_START_BYTE + PARAM_ENUM.RELEASE_MS,  // 80
    NOISE_MIX:   PARAMETER_REGION_START_BYTE + PARAM_ENUM.NOISE_MIX,   // 84
    FREQ:        PARAMETER_REGION_START_BYTE + PARAM_ENUM.FREQ,        // 88
    VELOCITY:    PARAMETER_REGION_START_BYTE + PARAM_ENUM.VELOCITY,    // 92
  },

  /** SAB 總長度 (Phase 5.2 = 256 bytes，預留 64 bytes 給 Phase 6+) */
  TOTAL_BYTES: 256,
} as const;

// =============================================================================
//  Atomics-friendly 衍生：int32 indices for CONTROL & TELEMETRY
// =============================================================================
export const CONTROL_INT32_INDEX_SIGNAL_FLAG = MEMORY_MAP.CONTROL.SIGNAL_FLAG >> 2; // = 8
export const CONTROL_INT32_INDEX_OWNER_AI    = MEMORY_MAP.CONTROL.OWNER_AI    >> 2; // = 9

/**
 * RESET_AND_PLAY 信號值
 *
 * SemanticBridge.signalResetAndPlay() 將此值以 Atomics.store 寫入
 * CONTROL.SIGNAL_FLAG（int32 index 8）。
 * AudioWorklet process() 以 Atomics.exchange 攔截後呼叫 WASM set_reset_flag(1)，
 * dsp_core.cpp process_audio_block() 開頭偵測並執行全狀態重置（VoiceState + ring buffer）。
 */
export const SIGNAL_RESET_AND_PLAY = 1 as const;

export const OWNER_USER = 0;
export const OWNER_AI   = 1;

// =============================================================================
//  Worklet PARAMETER 區段轉發數量
//
//  4 軌 × 11 floats = 44 floats（176 bytes 連續），worklet 單次 TypedArray.set
//  全部 memcpy 至 WASM g_param_buffer。
// =============================================================================
export const PARAMETER_FORWARD_COUNT = MAX_TRACKS * PARAMS_PER_TRACK; // = 44

// =============================================================================
//  舊 API 向後相容（Phase 4.5 之前）— 由 MEMORY_MAP 衍生，零 SSOT 漂移
//
//  以下 PARAM_INDEX_* 全部指向 Track 0 的對應 int32 index，
//  KB / MIDI / vibe slider 等既有路徑無需修改即可正確寫入 Track 0。
// =============================================================================
export const TELEMETRY_INDEX_RATIO_SCALED = MEMORY_MAP.TELEMETRY.RATIO_SCALED >> 2; // = 0
export const TELEMETRY_INDEX_BUFFER_FILL  = MEMORY_MAP.TELEMETRY.BUFFER_FILL  >> 2; // = 1
export const TELEMETRY_RATIO_SCALE = 1e9;

export const PARAM_INDEX_GAIN        = MEMORY_MAP.PARAMETER.GAIN        >> 2; // = 16
export const PARAM_INDEX_CUTOFF      = MEMORY_MAP.PARAMETER.CUTOFF      >> 2; // = 17
export const PARAM_INDEX_FILTER_MODE = MEMORY_MAP.PARAMETER.FILTER_MODE >> 2; // = 18
export const PARAM_INDEX_GATE        = MEMORY_MAP.PARAMETER.GATE        >> 2; // = 19
export const PARAM_INDEX_RELEASE_MS  = MEMORY_MAP.PARAMETER.RELEASE_MS  >> 2; // = 20
export const PARAM_INDEX_NOISE_MIX   = MEMORY_MAP.PARAMETER.NOISE_MIX   >> 2; // = 21
export const PARAM_INDEX_FREQ        = MEMORY_MAP.PARAMETER.FREQ        >> 2; // = 22
export const PARAM_INDEX_VELOCITY    = MEMORY_MAP.PARAMETER.VELOCITY    >> 2; // = 23

export const SAB_TOTAL_SLOTS = MEMORY_MAP.TOTAL_BYTES >> 2; // 64
export const SAB_TOTAL_BYTES = MEMORY_MAP.TOTAL_BYTES;      // 256

// 區段邊界 int32 index (legacy)
export const TELEMETRY_REGION_START = 0;
export const TELEMETRY_REGION_END   = 8;
export const CONTROL_REGION_START   = 8;
export const CONTROL_REGION_END     = 16;
export const PARAM_REGION_START = PARAMETER_REGION_START_BYTE >> 2;  // 16
export const PARAM_REGION_END   = PARAMETER_REGION_END_BYTE   >> 2;  // 60

export const PARAM_FORWARD_COUNT = PARAMETER_FORWARD_COUNT; // alias

// ─────────────────────────────────────────────────────────────────────────────
//  VIBE_PRESETS — 語意座標空間 (Semantic Coordinate Space)
//
//  Phase 5.2 註記：vibe 預設透過 SemanticBridge.applyVibe/applyPreset 預設寫入
//  Track 0（KB 監聽軌）。如需多軌個別 vibe，請走 commitTrackParam / compileTrackVibe。
// ─────────────────────────────────────────────────────────────────────────────
export const VIBE_PRESETS = {
  CHILL: {
    GAIN: 0.7,
    CUTOFF: 0.4,
    FILTER_MODE: 0.0,    // LPF
    RELEASE_MS: 150.0,
    NOISE_MIX: 0.02,
  },
  AGGRESSIVE: {
    GAIN: 1.5,
    CUTOFF: 0.9,
    FILTER_MODE: 0.0,    // LPF
    RELEASE_MS: 30.0,
    NOISE_MIX: 0.01,
  },
  DREAMY: {
    GAIN: 0.8,
    CUTOFF: 0.3,
    FILTER_MODE: 1.0,    // HPF
    RELEASE_MS: 600.0,
    NOISE_MIX: 0.04,
  },
  DEFAULT: {
    GAIN: 1.0,
    CUTOFF: 1.0,
    FILTER_MODE: 0.0,    // LPF
    RELEASE_MS: 50.0,
    NOISE_MIX: 0.0,
  },
} as const;

export type VibeName = keyof typeof VIBE_PRESETS;
export type VibeVector = (typeof VIBE_PRESETS)[VibeName];

// ─────────────────────────────────────────────────────────────────────────────
//  區段邊界判斷 helper
// ─────────────────────────────────────────────────────────────────────────────

export function isTelemetryIndex(index: number): boolean {
  return index >= TELEMETRY_REGION_START && index < TELEMETRY_REGION_END;
}

export function isControlIndex(index: number): boolean {
  return index >= CONTROL_REGION_START && index < CONTROL_REGION_END;
}

export function isParamIndex(index: number): boolean {
  return index >= PARAM_REGION_START && index < PARAM_REGION_END;
}

/**
 * isValidTrackIndex — runtime 防禦：確認 trackIndex 在合法範圍內
 */
export function isValidTrackIndex(trackIndex: number): boolean {
  return (
    Number.isInteger(trackIndex) &&
    trackIndex >= 0 &&
    trackIndex < MAX_TRACKS
  );
}
