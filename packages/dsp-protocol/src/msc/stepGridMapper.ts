/**
 * stepGridMapper — DAWTrack notes → 16 分音符格點陣列（trackData）
 *
 * 引擎端排程 SSOT：逐格解析 0/1 矩陣，對齊 AudioWorklet 時間軸。
 *
 * Jersey Club Kick 絕對格點（0-indexed）：[0, 2, 5, 7, 10] → 2+3+2+3
 */

import type { DAWTrack, NoteEvent } from "../ai_schema";
import { JERSEY_CLUB_KICK_STEPS } from "./microTimingMatrix";

export { JERSEY_CLUB_KICK_STEPS };

export function isJerseyKickStep(stepInBar: number): boolean {
  return (JERSEY_CLUB_KICK_STEPS as readonly number[]).includes(stepInBar);
}

export const SIXTEENTH_GRID_STEP = 0.25;
export const STEPS_PER_BAR = 16;

export type StepCell = 0 | 1;

export interface StepHitEvent {
  readonly globalStep: number;
  readonly barIndex: number;
  readonly stepInBar: number;
  readonly pitch: number;
  readonly velocity: number;
  readonly durationSteps: number;
}

export interface TrackStepData {
  readonly trackName: string;
  /** 每小節 16 步 0/1 矩陣（trackData） */
  readonly trackData: readonly (readonly StepCell[])[];
  readonly hits: readonly StepHitEvent[];
}

export function beatToGlobalStep(
  startBeat: number,
  gridStep = SIXTEENTH_GRID_STEP
): number {
  return Math.max(0, Math.round(startBeat / gridStep));
}

export function globalStepToMs(
  globalStep: number,
  bpm: number,
  gridStep = SIXTEENTH_GRID_STEP
): number {
  const msPerBeat = 60_000 / bpm;
  return globalStep * msPerBeat * gridStep;
}

function emptyBar(): StepCell[] {
  return Array<StepCell>(STEPS_PER_BAR).fill(0);
}

/**
 * 將量化後的 notes 轉譯為逐格 trackData 與 StepHit 事件列表。
 * 僅在格點為 1 時產生 hit（供 triggerNote 排程）。
 */
export function buildTrackStepData(
  track: DAWTrack,
  cycleBeats = 4,
  gridStep = SIXTEENTH_GRID_STEP
): TrackStepData {
  const notes: NoteEvent[] = [...track.notes].sort(
    (a, b) => a.startBeat - b.startBeat
  );

  if (notes.length === 0) {
    return {
      trackName: track.name,
      trackData: [emptyBar()],
      hits: [],
    };
  }

  const maxBeat = Math.max(
    ...notes.map((n) => n.startBeat + n.durationBeats)
  );
  const barCount = Math.max(1, Math.ceil(maxBeat / cycleBeats));

  const trackData: StepCell[][] = Array.from({ length: barCount }, () =>
    emptyBar()
  );

  const velocityByStep = new Map<number, number>();
  const durationByStep = new Map<number, number>();
  const pitchByStep = new Map<number, number>();

  for (const note of notes) {
    const globalStep = beatToGlobalStep(note.startBeat, gridStep);
    const barIndex = Math.floor(globalStep / STEPS_PER_BAR);
    const stepInBar = globalStep % STEPS_PER_BAR;

    if (barIndex < 0 || barIndex >= barCount) continue;

    trackData[barIndex]![stepInBar] = 1;
    const prevVel = velocityByStep.get(globalStep) ?? 0;
    velocityByStep.set(globalStep, Math.max(prevVel, note.velocity));
    pitchByStep.set(globalStep, note.pitch);
    const durSteps = Math.max(1, Math.round(note.durationBeats / gridStep));
    durationByStep.set(globalStep, durSteps);
  }

  const hits: StepHitEvent[] = [];
  for (let bar = 0; bar < barCount; bar++) {
    for (let step = 0; step < STEPS_PER_BAR; step++) {
      if (trackData[bar]![step] !== 1) continue;

      const globalStep = bar * STEPS_PER_BAR + step;
      hits.push({
        globalStep,
        barIndex: bar,
        stepInBar: step,
        pitch: pitchByStep.get(globalStep) ?? 60,
        velocity: velocityByStep.get(globalStep) ?? 0.8,
        durationSteps: durationByStep.get(globalStep) ?? 1,
      });
    }
  }

  return { trackName: track.name, trackData, hits };
}
