// =============================================================================
//  Semantic Audio Engine — DSP Ignition Sine Oscillator
//  Synthesizer.cpp
// =============================================================================

#include "Synthesizer.h"

#include <algorithm>
#include <cmath>
#include <math.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

// ─── Mapping bounds (match UI: floor(startBeat * 1000), beat clamp 0–32) ───
static constexpr float kBeatSabScale = 1000.0f;
static constexpr float kMaxBeat = 32.0f;
static const int32_t kStartBeatScaledMin = 0;
static const int32_t kStartBeatScaledMax = 32000;
static const float kFreqMinHz = 220.0f;
static const float kFreqMaxHz = 880.0f;

// Output gain — headroom before hard ceiling (red line #2 AGC)
static const float kIgnitionGain = 0.35f;
static const float kAgcCeiling = 0.999f;
static const float kAgcFloor = -0.999f;

static int32_t g_start_beat_scaled = 0;
static int32_t g_gate_open = 0;
static float g_sine_phase = 0.0f;
static float g_smoothed_hz = kFreqMinHz;
static float g_pitch_glide_alpha = 0.0f;

static inline float hard_ceiling(float x) {
    if (x > kAgcCeiling) return kAgcCeiling;
    if (x < kAgcFloor) return kAgcFloor;
    return x;
}

float map_start_beat_to_hz(int32_t beat_scaled) {
    if (beat_scaled < kStartBeatScaledMin) {
        beat_scaled = kStartBeatScaledMin;
    }
    if (beat_scaled > kStartBeatScaledMax) {
        beat_scaled = kStartBeatScaledMax;
    }
    float beat = (float)beat_scaled / kBeatSabScale;
    beat = std::clamp(beat, 0.0f, kMaxBeat);
    const float t = beat / kMaxBeat;
    float hz = kFreqMinHz + t * (kFreqMaxHz - kFreqMinHz);
    if (!isfinite(hz)) {
        hz = kFreqMinHz;
    }
    if (hz < kFreqMinHz) {
        hz = kFreqMinHz;
    } else if (hz > kFreqMaxHz) {
        hz = kFreqMaxHz;
    }
    return hz;
}

void synthesizer_set_start_beat_scaled(int32_t beat_scaled) {
    g_start_beat_scaled = beat_scaled;
}

void synthesizer_set_gate_open(int32_t gate) {
    g_gate_open = (gate != 0) ? 1 : 0;
}

void synthesizer_reset() {
    g_start_beat_scaled = 0;
    g_gate_open = 0;
    g_sine_phase = 0.0f;
    g_smoothed_hz = kFreqMinHz;
}

void synthesizer_render_block(float* out, int num_samples, float sample_rate) {
    if (out == nullptr || num_samples <= 0) {
        return;
    }
    if (sample_rate < 8000.0f || sample_rate > 192000.0f || !isfinite(sample_rate)) {
        sample_rate = 48000.0f;
    }

    if (g_gate_open == 0) {
        for (int i = 0; i < num_samples; i++) {
            out[i] = 0.0f;
        }
        return;
    }

    g_pitch_glide_alpha = 1.0f - expf(-1.0f / (sample_rate * 0.005f));

    const float target_hz = map_start_beat_to_hz(g_start_beat_scaled);
    const float inv_sr = 1.0f / sample_rate;
    const float two_pi = 2.0f * (float)M_PI;

    for (int i = 0; i < num_samples; i++) {
        g_smoothed_hz += g_pitch_glide_alpha * (target_hz - g_smoothed_hz);

        float hz = g_smoothed_hz;
        if (!isfinite(hz)) {
            hz = kFreqMinHz;
        }
        if (hz < kFreqMinHz) {
            hz = kFreqMinHz;
        } else if (hz > kFreqMaxHz) {
            hz = kFreqMaxHz;
        }

        g_sine_phase += hz * inv_sr;
        if (g_sine_phase >= 1.0f) {
            g_sine_phase -= floorf(g_sine_phase);
        }

        float sample = sinf(two_pi * g_sine_phase) * kIgnitionGain;
        if (!isfinite(sample)) {
            sample = 0.0f;
        }
        out[i] = hard_ceiling(sample);
    }
}
