/**
 * applyDawSession — DAWSession → SAB PARAMETER 綁定 + 16 分格點音符排程
 *
 * 不修改 C++ / WASM 佈局；僅透過 SemanticBridge 既有 API：
 *   compileTrackVibe → DataView / Atomics.store(GATE)
 *   signalResetAndPlay → Atomics.store(CONTROL) → Worklet 下一 block 重置
 *
 * 排程策略（Ring 2 對齊）：
 *   1. 引擎端 re-quantize（applyGenericQuantizer）
 *   2. notes → trackData 16-step 0/1 矩陣（buildTrackStepData）
 *   3. 僅在格點 === 1 時 triggerNote；Kick 固定 55Hz
 */

import type { MutableRefObject } from "react";
import {
  MAX_TRACKS,
  MEMORY_MAP,
  PARAMETER_REGION_START_BYTE,
  PARAMETER_REGION_END_BYTE,
  applyGenericQuantizer,
  buildTrackStepData,
  globalStepToMs,
  inferGenreProfile,
  SIXTEENTH_GRID_STEP,
  type DAWSession,
  type DAWTrack,
  type TrackSynthParams,
  type TrackStepData,
} from "@sae/dsp-protocol";

import type { AudioEngineApi, AudioEngineStatus } from "./useAudioEngine";

export type SequenceStatusSetter = (
  status:
    | { phase: "idle" }
    | { phase: "playing"; trackName: string; totalNotes: number }
    | { phase: "done" }
) => void;

export interface PlaybackClockSnapshot {
  readonly originAudioTime: number | null;
  readonly bpm: number;
  readonly active: boolean;
}

export type PlaybackClockSetter = (clock: PlaybackClockSnapshot) => void;

export interface IngestDawSessionArgs {
  readonly audio: AudioEngineApi;
  readonly session: DAWSession;
  readonly autoPlay: boolean;
  readonly seqTimerIdsRef: MutableRefObject<ReturnType<typeof setTimeout>[]>;
  readonly setSequenceStatus: SequenceStatusSetter;
  readonly setLatestSession: (session: DAWSession) => void;
  readonly setPendingPlaySession: (session: DAWSession | null) => void;
  readonly setPlaybackClock?: PlaybackClockSetter;
}

const SEMANTIC_READY_POLL_MS = 50;
const SEMANTIC_READY_TIMEOUT_MS = 8_000;
const MIN_NOTE_MS = 50;
const AUDIO_CLOCK_LOOKAHEAD_SEC = 0.05;

function stepDurationSec(bpm: number): number {
  return globalStepToMs(1, bpm, SIXTEENTH_GRID_STEP) / 1000;
}

function stepAtAudioTime(
  originAudioTime: number,
  globalStep: number,
  bpm: number
): number {
  return (
    originAudioTime +
    globalStepToMs(globalStep, bpm, SIXTEENTH_GRID_STEP) / 1000
  );
}

function scheduleAtAudioTime(
  audio: AudioEngineApi,
  whenSec: number,
  fn: () => void,
  ids: ReturnType<typeof setTimeout>[]
): void {
  const ctxNow = audio.getAudioContextTime();
  if (ctxNow === null) return;
  const delayMs = Math.max(0, (whenSec - ctxNow) * 1000);
  ids.push(setTimeout(fn, delayMs));
}

function drumTriggerFreqHz(params: TrackSynthParams, midiPitch: number): number {
  if (params.isDrum < 0.5) {
    return 440 * Math.pow(2, (midiPitch - 69) / 12);
  }
  if (params.drumType < 0.5) {
    return 55;
  }
  return 200;
}

/** Ring 2 — 引擎端再次量化，確保 2+3+2+3 格點對齊 */
export function requantizeSessionForPlayback(session: DAWSession): DAWSession {
  const profile = inferGenreProfile(
    "",
    session.rationale,
    session.tracks.map((t) => t.name)
  );
  return applyGenericQuantizer(session, profile);
}

export function snapshotParameterRegion(
  sab: SharedArrayBuffer | null
): SharedArrayBuffer | ArrayBuffer | null {
  if (sab === null) return null;
  return sab.slice(PARAMETER_REGION_START_BYTE, PARAMETER_REGION_END_BYTE);
}

export async function waitForSemanticReady(
  getStatus: () => AudioEngineStatus,
  getSemanticReady: () => boolean
): Promise<boolean> {
  if (getSemanticReady()) return true;

  const deadline = Date.now() + SEMANTIC_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, SEMANTIC_READY_POLL_MS));
    if (getSemanticReady()) return true;
    const phase = getStatus().phase;
    if (phase === "audio_error") return false;
  }
  return getSemanticReady();
}

/**
 * 將 DAWSession tracks 的 synthParams 批次寫入 SAB PARAMETER 區，
 * 並發送 signalResetAndPlay 讓 Worklet 於下一 audio block 同步 C++ 狀態。
 */
export function bindSessionParametersToSab(
  audio: AudioEngineApi,
  session: DAWSession
): void {
  audio.panicAllTracks();

  const playable = session.tracks.slice(0, MAX_TRACKS);
  for (let t = 0; t < playable.length; t++) {
    const track = playable[t]!;
    audio.compileTrackVibe(t, track.synthParams);
  }

  audio.signalResetAndPlay();

  console.log(
    "[Engine-Receiver] 🔗 SAB PARAMETER 區已批次寫入",
    "| tracks:",
    playable.length,
    "| bytes:",
    PARAMETER_REGION_END_BYTE - PARAMETER_REGION_START_BYTE,
    "| MEMORY_MAP.TOTAL:",
    MEMORY_MAP.TOTAL_BYTES,
    "| signalResetAndPlay → Atomics.store(CONTROL) dispatched"
  );
}

function scheduleStepHit(
  audio: AudioEngineApi,
  track: DAWTrack,
  trackIdx: number,
  hit: TrackStepData["hits"][number],
  bpm: number,
  originAudioTime: number | null,
  ids: ReturnType<typeof setTimeout>[]
): number {
  const stepSec = stepDurationSec(bpm);
  const durSec = Math.max(MIN_NOTE_MS / 1000, hit.durationSteps * stepSec);
  const freq = drumTriggerFreqHz(track.synthParams, hit.pitch);

  if (originAudioTime === null) {
    const startMs = globalStepToMs(hit.globalStep, bpm, SIXTEENTH_GRID_STEP);
    const durMs = Math.max(
      MIN_NOTE_MS,
      hit.durationSteps * globalStepToMs(1, bpm, SIXTEENTH_GRID_STEP)
    );

    ids.push(
      setTimeout(() => {
        audio.triggerNote(freq, hit.velocity, trackIdx);
      }, startMs)
    );
    ids.push(
      setTimeout(() => {
        audio.releaseNote(trackIdx);
      }, startMs + durMs)
    );

    return startMs + durMs;
  }

  const triggerAt = stepAtAudioTime(originAudioTime, hit.globalStep, bpm);
  const releaseAt = triggerAt + durSec;

  scheduleAtAudioTime(
    audio,
    triggerAt,
    () => {
      audio.triggerNote(freq, hit.velocity, trackIdx);
      console.log(
        "[Engine-Receiver] 🥁 SAB GATE trigger",
        "| track:",
        trackIdx,
        track.name,
        "| step:",
        hit.stepInBar,
        "| freq:",
        freq,
        "| ctx:",
        audio.getAudioContextTime()?.toFixed(3)
      );
    },
    ids
  );
  scheduleAtAudioTime(audio, releaseAt, () => audio.releaseNote(trackIdx), ids);

  const ctxNow = audio.getAudioContextTime() ?? 0;
  return Math.max(0, (releaseAt - ctxNow) * 1000);
}

export function scheduleSessionPlayback(
  audio: AudioEngineApi,
  session: DAWSession,
  seqTimerIdsRef: MutableRefObject<ReturnType<typeof setTimeout>[]>,
  setSequenceStatus: SequenceStatusSetter,
  setPlaybackClock?: PlaybackClockSetter
): void {
  for (const id of seqTimerIdsRef.current) clearTimeout(id);
  seqTimerIdsRef.current = [];

  if (!audio.semanticReady || session.tracks.length === 0) {
    console.warn(
      "[Engine-Receiver] scheduleSessionPlayback 略過 — semanticReady=",
      audio.semanticReady,
      "tracks=",
      session.tracks.length
    );
    return;
  }

  const quantized = requantizeSessionForPlayback(session);
  bindSessionParametersToSab(audio, quantized);

  const playable = quantized.tracks.slice(0, MAX_TRACKS);
  const stepSchedules = playable.map((track) => buildTrackStepData(track));
  const totalHits = stepSchedules.reduce((sum, s) => sum + s.hits.length, 0);

  setSequenceStatus({
    phase: "playing",
    trackName: `${playable.length} track(s): ${playable.map((t) => t.name).join(" + ")}`,
    totalNotes: totalHits,
  });

  let lastEndMs = 0;
  const ids: ReturnType<typeof setTimeout>[] = [];
  const ctxTime = audio.getAudioContextTime();
  const originAudioTime =
    ctxTime !== null ? ctxTime + AUDIO_CLOCK_LOOKAHEAD_SEC : null;

  if (originAudioTime !== null) {
    console.log(
      "[Engine-Receiver] ⏱ Step 時鐘已綁定 AudioContext",
      "| origin:",
      originAudioTime.toFixed(3),
      "s",
      "| bpm:",
      quantized.bpm
    );
    setPlaybackClock?.({
      originAudioTime,
      bpm: quantized.bpm,
      active: true,
    });
  } else {
    console.warn(
      "[Engine-Receiver] AudioContext 未 running — 降級為 wall-clock 排程"
    );
    setPlaybackClock?.({
      originAudioTime: null,
      bpm: quantized.bpm,
      active: true,
    });
  }

  for (let t = 0; t < playable.length; t++) {
    const track = playable[t]!;
    const schedule = stepSchedules[t]!;

    console.log(
      "[Engine-Receiver] 🎹 trackData 16-step",
      track.name,
      schedule.trackData.map((bar) => bar.join("")).join(" | ")
    );

    for (const hit of schedule.hits) {
      lastEndMs = Math.max(
        lastEndMs,
        scheduleStepHit(
          audio,
          track,
          t,
          hit,
          quantized.bpm,
          originAudioTime,
          ids
        )
      );
    }
  }

  ids.push(
    setTimeout(() => {
      audio.panicAllTracks();
      setSequenceStatus({ phase: "done" });
      setPlaybackClock?.({
        originAudioTime: null,
        bpm: quantized.bpm,
        active: false,
      });
      setTimeout(() => setSequenceStatus({ phase: "idle" }), 1200);
    }, lastEndMs + 50)
  );

  seqTimerIdsRef.current = ids;

  console.log(
    "[Engine-Receiver] ▶ 16 分格點排程已啟動",
    "| bpm:",
    quantized.bpm,
    "| stepHits:",
    totalHits,
    "| timers:",
    ids.length
  );
}

export async function ingestAndPlayDawSession(
  args: IngestDawSessionArgs
): Promise<void> {
  const {
    audio,
    session,
    autoPlay,
    seqTimerIdsRef,
    setSequenceStatus,
    setLatestSession,
    setPendingPlaySession,
  } = args;

  setLatestSession(session);

  await audio.resumeAudioEngine();

  if (!audio.semanticReady) {
    await audio.startAudioEngine();
    const ready = await waitForSemanticReady(
      () => audio.status,
      () => audio.semanticReady
    );
    if (!ready) {
      console.warn(
        "[Engine-Receiver] 音訊引擎未在時限內就緒 → 暫存 pendingPlaySession"
      );
      if (autoPlay) {
        setPendingPlaySession(session);
      }
      return;
    }
  }

  if (!autoPlay) return;

  scheduleSessionPlayback(
    audio,
    session,
    seqTimerIdsRef,
    setSequenceStatus,
    args.setPlaybackClock
  );
}

export function logReceivedSession(session: DAWSession): void {
  const quantized = requantizeSessionForPlayback(session);

  console.log(
    "[Engine-Receiver] 📥 成功收到 MSC 量化後的 JSON 參數",
    {
      bpm: quantized.bpm,
      rationale: quantized.rationale,
      tracks: quantized.tracks.map((track: DAWTrack) => {
        const stepData = buildTrackStepData(track);
        return {
          name: track.name,
          synthParams: track.synthParams,
          trackData: stepData.trackData,
          stepHits: stepData.hits.length,
          startBeats: track.notes.map((n) => n.startBeat),
        };
      }),
    }
  );
}
