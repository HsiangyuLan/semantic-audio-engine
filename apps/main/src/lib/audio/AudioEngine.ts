/**
 * AudioEngine — 主站 AudioContext + AudioWorklet 單例
 *
 * 防禦 React Strict Mode 重複 mount：全域僅持有一個 AudioContext 實例。
 * PianoRoll 拖曳預覽經 SAB PARAMETER 區寫入 per-track GATE/FREQ（Phase 5.2）。
 */

import {
  MAX_TRACKS,
  MEMORY_MAP,
  PARAM_ENUM,
  getTrackOffset,
  isValidTrackIndex,
  type DAWSession,
  type TrackSynthParams,
} from "@sae/dsp-protocol";

import { FloatAtomicCodec } from "./floatAtomicCodec";

const WORKLET_URL = "/wasm/semantic-bridge-processor.js";
const WASM_URL = "/wasm/dsp_core.wasm";
const PROCESSOR_NAME = "semantic-bridge-processor";
const SAB_TOTAL_BYTES = MEMORY_MAP.TOTAL_BYTES;

/** 與 C++ Synthesizer kMaxBeat 對齊（Ignition 遺留 API） */
const IGNITION_MAX_BEAT = 32;
const BEAT_SAB_SCALE = 1000;

const FREQ_MIN_HZ = 20;
const FREQ_MAX_HZ = 20000;

function sanitizeParam(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  return 0;
}

export interface AudioEngineNoteUpdatePayload {
  readonly type: "UPDATE_NOTE";
  readonly trackId: string;
  readonly noteId: string;
  readonly startBeat: number;
}

export interface AudioEngineNoteUpdatedAck {
  readonly type: "NOTE_UPDATED";
  readonly trackId: string;
  readonly noteId: string;
  readonly startBeat: number;
  readonly ack: boolean;
}

type WorkletInboundMessage = AudioEngineNoteUpdatePayload;
type WorkletOutboundMessage =
  | AudioEngineNoteUpdatedAck
  | { readonly type: "PROCESSOR_READY"; readonly processor: string }
  | { readonly type: "PROCESSOR_ERROR"; readonly reason: string };

export class AudioEngine {
  private static instance: AudioEngine | null = null;

  private audioContext: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private initPromise: Promise<boolean> | null = null;
  private sab: SharedArrayBuffer | null = null;
  private dataView: DataView | null = null;
  private controlIntView: Int32Array | null = null;
  private readonly gateAtomicCodec = new FloatAtomicCodec();
  private gateIntIndexByTrack: readonly number[] = [];

  private constructor() {}

  static getInstance(): AudioEngine {
    if (AudioEngine.instance === null) {
      AudioEngine.instance = new AudioEngine();
    }
    return AudioEngine.instance;
  }

  /** Lock-free 遙測視圖：UI 以 Atomics.load 輪詢 slot 0 */
  getTelemetryView(): Int32Array | null {
    if (this.sab === null) return null;
    return new Int32Array(this.sab);
  }

  /** PARAM 區 Float32 視圖（遙測 HUD 用） */
  getParamFloatView(): Float32Array | null {
    if (this.sab === null) return null;
    return new Float32Array(
      this.sab,
      MEMORY_MAP.PARAMETER.GAIN,
      MAX_TRACKS * (44 >> 2),
    );
  }

  /** Ignition Gate：SAB int32 index 1（legacy；拖曳預覽改走 per-track GATE） */
  setIgnitionGate(open: boolean): void {
    const view = this.getTelemetryView();
    if (view === null) return;
    Atomics.store(view, 1, open ? 1 : 0);
  }

  /** Ignition 頻率：SAB int32 index 0（legacy） */
  setSabStartBeat(startBeat: number): void {
    const view = this.getTelemetryView();
    if (view === null) return;
    if (!Number.isFinite(startBeat)) return;
    const clamped = Math.max(0, Math.min(IGNITION_MAX_BEAT, startBeat));
    Atomics.store(view, 0, Math.floor(clamped * BEAT_SAB_SCALE));
  }

  private initSabViews(): void {
    if (this.sab === null) return;
    this.dataView = new DataView(this.sab);
    this.controlIntView = new Int32Array(this.sab);
    const gateIdx: number[] = [];
    for (let t = 0; t < MAX_TRACKS; t++) {
      gateIdx.push(getTrackOffset(t, PARAM_ENUM.GATE) >> 2);
    }
    this.gateIntIndexByTrack = gateIdx;
  }

  private setTrackGate(trackIndex: number, open: boolean): void {
    if (this.controlIntView === null) return;
    if (!isValidTrackIndex(trackIndex)) return;
    Atomics.store(
      this.controlIntView,
      this.gateIntIndexByTrack[trackIndex] as number,
      this.gateAtomicCodec.encode(open ? 1.0 : 0.0),
    );
  }

  /** 寫入指定軌 FREQ（Hz，20–20000） */
  setTrackFreq(trackIndex: number, freqHz: number): void {
    if (this.dataView === null) return;
    if (!isValidTrackIndex(trackIndex)) return;
    let f = Number.isFinite(freqHz) ? freqHz : 440;
    f = Math.max(FREQ_MIN_HZ, Math.min(FREQ_MAX_HZ, f));
    this.dataView.setFloat32(
      getTrackOffset(trackIndex, PARAM_ENUM.FREQ),
      f,
      true,
    );
  }

  /** Note On：FREQ + VELOCITY + GATE=1 */
  previewNoteOn(
    trackIndex: number,
    freqHz: number,
    velocity = 1.0,
  ): void {
    if (this.dataView === null) return;
    if (!isValidTrackIndex(trackIndex)) return;
    this.setTrackFreq(trackIndex, freqHz);
    let v = sanitizeParam(velocity);
    v = Math.max(0, Math.min(1, v));
    this.dataView.setFloat32(
      getTrackOffset(trackIndex, PARAM_ENUM.VELOCITY),
      v,
      true,
    );
    this.setTrackGate(trackIndex, true);
  }

  /** Note Off：GATE=0（C++ release 平滑衰減） */
  previewNoteOff(trackIndex: number): void {
    this.setTrackGate(trackIndex, false);
  }

  /** 單軌 synthParams → SAB PARAMETER（對齊 SemanticBridge.compileTrackVibe） */
  compileTrackVibe(trackIndex: number, params: TrackSynthParams): void {
    if (this.dataView === null) return;
    if (!isValidTrackIndex(trackIndex)) return;
    const commit = (paramEnum: number, value: number): void => {
      this.dataView!.setFloat32(
        getTrackOffset(trackIndex, paramEnum),
        sanitizeParam(value),
        true,
      );
    };
    commit(PARAM_ENUM.GAIN, params.gain);
    commit(PARAM_ENUM.CUTOFF, params.cutoff);
    commit(PARAM_ENUM.FILTER_MODE, params.filterMode);
    commit(PARAM_ENUM.RELEASE_MS, params.releaseMs);
    commit(PARAM_ENUM.NOISE_MIX, params.noiseMix);
    commit(PARAM_ENUM.DRIVE, params.drive);
    commit(PARAM_ENUM.IS_DRUM, params.isDrum);
    commit(PARAM_ENUM.DRUM_TYPE, params.drumType);
  }

  /** 批次綁定 session 前 4 軌音色（拖曳預覽用） */
  bindSessionSynthParams(session: DAWSession): void {
    if (this.dataView === null) return;
    const playable = session.tracks.slice(0, MAX_TRACKS);
    for (let t = 0; t < playable.length; t++) {
      this.compileTrackVibe(t, playable[t]!.synthParams);
    }
  }

  /** 惰性初始化 Worklet；需在 User Gesture 上下文中首次呼叫成功率最高 */
  async ensureWorkletReady(): Promise<boolean> {
    if (typeof window === "undefined") return false;
    if (this.workletNode !== null && this.audioContext?.state === "running") {
      return true;
    }

    if (this.initPromise !== null) {
      return this.initPromise;
    }

    this.initPromise = this.bootstrapWorklet();
    return this.initPromise;
  }

  /**
   * 將音符時間更新推送至 Audio Thread（Render-free：僅 postMessage，不觸發 React）。
   */
  updateNote(trackId: string, noteId: string, newStartBeat: number): void {
    try {
      const payload: WorkletInboundMessage = {
        type: "UPDATE_NOTE",
        trackId,
        noteId,
        startBeat: newStartBeat,
      };

      if (this.workletNode !== null) {
        this.workletNode.port.postMessage(payload);
        console.log("[AudioEngineBridge] → AudioWorklet UPDATE_NOTE", payload);
        return;
      }

      void this.ensureWorkletReady()
        .then((ready) => {
          if (!ready || this.workletNode === null) {
            console.warn(
              "[AudioEngineBridge] Worklet unavailable — UPDATE_NOTE dropped",
              payload,
            );
            return;
          }
          this.workletNode.port.postMessage(payload);
          console.log("[AudioEngineBridge] → AudioWorklet UPDATE_NOTE (deferred)", payload);
        })
        .catch((error: unknown) => {
          console.error("[AudioEngineBridge] deferred updateNote failed", error);
        });
    } catch (error: unknown) {
      console.error("[AudioEngineBridge] updateNote blocked by browser policy", error);
    }
  }

  private async bootstrapWorklet(): Promise<boolean> {
    try {
      if (this.audioContext === null) {
        this.audioContext = new AudioContext();
        console.log("[AudioEngineBridge] AudioContext created", {
          sampleRate: this.audioContext.sampleRate,
          state: this.audioContext.state,
        });
      }

      const ctx = this.audioContext;

      if (ctx.state === "suspended") {
        try {
          await ctx.resume();
        } catch (resumeError: unknown) {
          console.warn(
            "[AudioEngineBridge] AudioContext.resume() blocked — awaiting user gesture",
            resumeError,
          );
          return false;
        }
      }

      if (this.workletNode === null) {
        console.log("[AudioEngineBridge] compileStreaming WASM", WASM_URL);
        const wasmModule = await WebAssembly.compileStreaming(fetch(WASM_URL));

        await ctx.audioWorklet.addModule(WORKLET_URL);
        console.log("[AudioEngineBridge] worklet module loaded", WORKLET_URL);

        const hasSAB = typeof SharedArrayBuffer !== "undefined";
        if (!hasSAB) {
          console.error("[AudioEngineBridge] SharedArrayBuffer unavailable — SAB telemetry disabled");
          return false;
        }

        this.sab = new SharedArrayBuffer(SAB_TOTAL_BYTES);
        const sabInit = new Int32Array(this.sab);
        Atomics.store(sabInit, 1, 0);
        this.initSabViews();
        const mode = "sab";

        const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
          processorOptions: {
            wasmModule,
            sab: this.sab,
            unifiedBuffer: this.sab,
            mode,
            smoothMs: 5.0,
          },
        });

        node.port.onmessage = (event: MessageEvent<WorkletOutboundMessage>): void => {
          const data = event.data;
          if (data === null || typeof data !== "object") return;

          if (data.type === "PROCESSOR_READY") {
            console.log("[AudioEngineBridge] ← AudioWorklet PROCESSOR_READY", data);
          } else if (data.type === "NOTE_UPDATED") {
            console.log(
              "[WASM-CORE][MainThread] NOTE_UPDATED ack from C++ bridge",
              data,
            );
          } else if (data.type === "PROCESSOR_ERROR") {
            console.error("[AudioEngineBridge] AudioWorklet processor error", data.reason);
          }
        };

        node.onprocessorerror = (event: Event): void => {
          console.error("[AudioEngineBridge] AudioWorklet processor error", event);
        };

        node.connect(ctx.destination);
        this.workletNode = node;
        console.log("[AudioEngineBridge] AudioWorkletNode connected → destination", {
          mode,
          wasmUrl: WASM_URL,
        });
      }

      return ctx.state === "running";
    } catch (error: unknown) {
      console.error("[AudioEngineBridge] bootstrapWorklet failed", error);
      return false;
    } finally {
      this.initPromise = null;
    }
  }
}
