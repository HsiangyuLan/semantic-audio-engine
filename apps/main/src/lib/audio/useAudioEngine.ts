"use client";

/**
 * useAudioEngine — 主站代理版（Phase 6.5 TransportBar）
 *
 * 主站 (:3000) 絕不編譯 / fetch WASM。
 * 所有音訊控制經 window.postMessage 轉發至 engine iframe (:3001)。
 * UI 狀態由引擎回傳的 ENGINE_AUDIO_STATUS 同步。
 */

import { useCallback, useMemo } from "react";

import type {
  GenerativeVibe,
  TrackSynthParams,
} from "@sae/dsp-protocol";

import { useEngineBridgeContext } from "@/lib/handshake/EngineBridgeContext";
import { resumeParentAudioContext } from "@/lib/audio/parentAudioUnlock";

export type {
  AudioEngineApi,
  AudioEngineStatus,
  AudioEngineTelemetry,
} from "../../../../engine/src/lib/audio/useAudioEngine";

import type {
  AudioEngineApi,
  AudioEngineStatus,
  AudioEngineTelemetry,
} from "../../../../engine/src/lib/audio/useAudioEngine";

const NOOP_ASYNC = async (): Promise<void> => {};
const NOOP_BOOL = (): boolean => false;
const NOOP_VOID = (): void => {};

function needsAudioBootstrap(phase: AudioEngineStatus["phase"]): boolean {
  return (
    phase === "idle" ||
    phase === "wasm_compiling" ||
    phase === "wasm_ready" ||
    phase === "audio_starting"
  );
}

export function useAudioEngine(): AudioEngineApi {
  const bridge = useEngineBridgeContext();
  const {
    audioStatus,
    testToneActive,
    telemetry,
    audioContextTime,
  } = bridge;

  const status: AudioEngineStatus = audioStatus;

  /** User Gesture 內強制建立 + resume AudioContext（iframe 端 Lazy Init） */
  const startAudioEngine = useCallback(async (): Promise<void> => {
    bridge.unlockParentAudioContext();
    void resumeParentAudioContext();
    bridge.sendToEngine({ type: "ENGINE_AUDIO_RESUME" });
    bridge.sendToEngine({ type: "TRANSPORT_ENGAGE" });
  }, [bridge]);

  const resumeAudioEngine = useCallback(async (): Promise<void> => {
    bridge.unlockParentAudioContext();
    void resumeParentAudioContext();
    bridge.sendToEngine({ type: "ENGINE_AUDIO_RESUME" });
    if (needsAudioBootstrap(status.phase)) {
      await startAudioEngine();
    }
  }, [bridge, startAudioEngine, status.phase]);

  const stopAudioEngine = useCallback(async (): Promise<void> => {
    bridge.sendToEngine({ type: "TRANSPORT_STOP" });
  }, [bridge]);

  const playTestTone = useCallback((): void => {
    if (needsAudioBootstrap(status.phase)) {
      void startAudioEngine().then(() => {
        bridge.sendToEngine({ type: "TRANSPORT_PLAY" });
      });
      return;
    }
    bridge.sendToEngine({ type: "ENGINE_AUDIO_RESUME" });
    bridge.sendToEngine({ type: "TRANSPORT_PLAY" });
  }, [bridge, startAudioEngine, status.phase]);

  const stopTestTone = useCallback((): void => {
    bridge.sendToEngine({ type: "TRANSPORT_PAUSE" });
  }, [bridge]);

  const getAudioContextTime = useCallback((): number | null => {
    return audioContextTime;
  }, [audioContextTime]);

  const engineTelemetry: AudioEngineTelemetry = telemetry;

  return useMemo(
    (): AudioEngineApi => ({
      status,
      telemetry: engineTelemetry,
      startAudioEngine,
      stopAudioEngine,
      resumeAudioEngine,
      setTargetGain: NOOP_BOOL,
      playTestTone,
      stopTestTone,
      testToneActive,
      applyVibe: NOOP_BOOL,
      setPreset: NOOP_BOOL,
      semanticReady:
        status.phase === "audio_playing" || status.phase === "audio_starting",
      setGate: NOOP_VOID,
      compileGenerativeVibe: (_vibe: GenerativeVibe): void => {
        void _vibe;
      },
      isAiOwned: false,
      releaseAiLock: NOOP_VOID,
      midiAccessState: "off",
      requestWebMidi: NOOP_ASYNC,
      midiPanic: NOOP_VOID,
      kbOctave: 4,
      kbActiveNotes: new Set<number>(),
      kbEnabled: false,
      enableKb: NOOP_VOID,
      disableKb: NOOP_VOID,
      triggerNote: (_freqHz: number, _velocity: number, _trackIndex?: number): void => {
        void _freqHz;
        void _velocity;
        void _trackIndex;
      },
      releaseNote: (_trackIndex?: number): void => {
        void _trackIndex;
      },
      compileTrackVibe: (_trackIndex: number, _params: TrackSynthParams): void => {
        void _trackIndex;
        void _params;
      },
      panicAllTracks: NOOP_VOID,
      signalResetAndPlay: NOOP_VOID,
      getAudioContextTime,
    }),
    [
      status,
      engineTelemetry,
      testToneActive,
      startAudioEngine,
      stopAudioEngine,
      resumeAudioEngine,
      playTestTone,
      stopTestTone,
      getAudioContextTime,
    ]
  );
}

/** 主站 UI 專用：播放時鐘快照（來自引擎 ENGINE_AUDIO_STATUS 廣播） */
export function useEnginePlaybackClock(): {
  readonly sequencePlaying: boolean;
  readonly playbackOriginAudioTime: number | null;
  readonly playbackBpm: number;
  readonly audioContextTime: number | null;
} {
  const bridge = useEngineBridgeContext();
  return {
    sequencePlaying: bridge.sequencePlaying,
    playbackOriginAudioTime: bridge.playbackOriginAudioTime,
    playbackBpm: bridge.playbackBpm,
    audioContextTime: bridge.audioContextTime,
  };
}
