/**
 * Generic Quantizer — 基於 Micro-timing Matrix 的數學對齊（Quantization Snap）
 */

import type { DAWSession, DAWTrack, NoteEvent } from "../ai_schema";

import {
  clampDrumType,
  type DrumQuantizationSpec,
  type DrumTypeIndex,
  type GenreMicroTimingProfile,
} from "./microTimingMatrix";

const MAX_SNAP_DISTANCE_BEATS = 0.5;

function quantizeToGrid(beat: number, step: number): number {
  if (step <= 0) return beat;
  return Math.round(beat / step) * step;
}

function nearestQuantileCandidate(
  beat: number,
  quantiles: readonly number[],
  cycleBeats: number
): { snapped: number; distance: number } {
  const baseCycle = Math.floor(beat / cycleBeats);
  let best = beat;
  let minDist = Infinity;

  for (let c = baseCycle - 1; c <= baseCycle + 2; c++) {
    for (const q of quantiles) {
      const candidate = c * cycleBeats + q;
      const dist = Math.abs(beat - candidate);
      if (dist < minDist) {
        minDist = dist;
        best = candidate;
      }
    }
  }

  return { snapped: best, distance: minDist };
}

function applySwingOffset(
  beat: number,
  swingRatio: number,
  cycleBeats: number
): number {
  const barStart = Math.floor(beat / cycleBeats) * cycleBeats;
  const posInBar = beat - barStart;
  const eighthIndex = Math.round(posInBar / 0.5);
  const eighthStart = eighthIndex * 0.5;

  if (eighthIndex % 2 === 0) {
    return beat;
  }

  const offsetInEighth = posInBar - eighthStart;
  const straightHalf = 0.25;
  const swingHalf = straightHalf * (swingRatio / 0.5);
  const swungPos = eighthStart + (offsetInEighth / straightHalf) * swingHalf;
  return barStart + swungPos;
}

function snapJerseyKickBeat(
  startBeat: number,
  spec: DrumQuantizationSpec,
  profile: GenreMicroTimingProfile
): number {
  const working = quantizeToGrid(Math.max(0, startBeat), profile.gridStep);
  const { snapped } = nearestQuantileCandidate(
    working,
    spec.expectedQuantiles,
    profile.cycleBeats
  );
  return snapped;
}

export function snapStartBeat(
  startBeat: number,
  spec: DrumQuantizationSpec,
  profile: GenreMicroTimingProfile,
  drumType?: DrumTypeIndex
): number {
  if (profile.id === "jersey_club" && drumType === 0) {
    return snapJerseyKickBeat(startBeat, spec, profile);
  }

  let working = quantizeToGrid(Math.max(0, startBeat), profile.gridStep);

  if (profile.swingRatio !== undefined && profile.swingRatio !== 0.5) {
    working = applySwingOffset(working, profile.swingRatio, profile.cycleBeats);
    working = quantizeToGrid(working, profile.gridStep);
  }

  const { snapped, distance } = nearestQuantileCandidate(
    working,
    spec.expectedQuantiles,
    profile.cycleBeats
  );

  if (distance > MAX_SNAP_DISTANCE_BEATS) {
    return working;
  }

  const w = spec.snapWeight;
  return working * (1 - w) + snapped * w;
}

function snapTrackNotes(
  track: DAWTrack,
  profile: GenreMicroTimingProfile
): DAWTrack {
  const isDrum = track.synthParams.isDrum > 0.5;
  const drumType = clampDrumType(track.synthParams.drumType);
  const drumSpec = isDrum ? profile.drums[drumType] : undefined;
  const melodyStep = profile.melodyGridStep ?? profile.gridStep;

  const notes: NoteEvent[] = track.notes.map((note) => {
    let startBeat = note.startBeat;

    if (isDrum && drumSpec !== undefined) {
      startBeat = snapStartBeat(startBeat, drumSpec, profile, drumType);
    } else if (!isDrum && melodyStep > 0) {
      startBeat = quantizeToGrid(startBeat, melodyStep);
    }

    return {
      ...note,
      startBeat: Math.max(0, Math.round(startBeat * 1000) / 1000),
    };
  });

  notes.sort((a, b) => a.startBeat - b.startBeat);

  return { ...track, notes };
}

export function applyGenericQuantizer(
  session: DAWSession,
  profile: GenreMicroTimingProfile
): DAWSession {
  const bpm = Math.max(
    profile.bpmRange[0],
    Math.min(profile.bpmRange[1], session.bpm)
  );

  const tracks = session.tracks.map((track) => snapTrackNotes(track, profile));

  const tag = `[MSC:quantized→${profile.id}]`;
  const rationale = session.rationale.includes(tag)
    ? session.rationale
    : `${session.rationale} ${tag}`;

  return { rationale, bpm, tracks };
}

export function alignmentScore(
  session: DAWSession,
  profile: GenreMicroTimingProfile
): number {
  let total = 0;
  let aligned = 0;

  for (const track of session.tracks) {
    if (track.synthParams.isDrum <= 0.5) continue;
    const drumType = clampDrumType(track.synthParams.drumType) as DrumTypeIndex;
    const spec = profile.drums[drumType];
    if (spec === undefined) continue;

    for (const note of track.notes) {
      total++;
      const { distance } = nearestQuantileCandidate(
        note.startBeat,
        spec.expectedQuantiles,
        profile.cycleBeats
      );
      if (distance <= profile.gridStep * 0.51) {
        aligned++;
      }
    }
  }

  return total === 0 ? 1 : aligned / total;
}
