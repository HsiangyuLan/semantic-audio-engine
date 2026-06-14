// =============================================================================
//  Semantic Audio Engine — DSP Ignition Sine Oscillator
//  Synthesizer.h
//
//  startBeat (SAB int32 index 0, scaled ×1000) → Hz mapping → sine wave output.
//  Sample-level loop lives only in Synthesizer.cpp (.cursorrules red line #1).
// =============================================================================

#ifndef SYNTHESIZER_H
#define SYNTHESIZER_H

#include <stdint.h>

float map_start_beat_to_hz(int32_t beat_scaled);
void synthesizer_set_start_beat_scaled(int32_t beat_scaled);
void synthesizer_set_gate_open(int32_t gate);
void synthesizer_reset();
void synthesizer_render_block(float* out, int num_samples, float sample_rate);

#endif  // SYNTHESIZER_H
