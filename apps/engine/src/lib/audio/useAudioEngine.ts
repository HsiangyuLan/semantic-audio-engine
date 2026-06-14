"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MEMORY_MAP,
  PARAM_ENUM,
  TELEMETRY_INDEX_RATIO_SCALED,
  TELEMETRY_INDEX_BUFFER_FILL,
  TELEMETRY_RATIO_SCALE,
  CONTROL_INT32_INDEX_OWNER_AI,
  OWNER_AI,
  VIBE_PRESETS,
  type VibeName,
  type GenerativeVibe,
  type TrackSynthParams,
} from "@sae/dsp-protocol";
import { SemanticBridge } from "./SemanticBridge";
import {
  MidiController,
  KbController,
  type MidiAccessState,
} from "./MidiController";

/**
 * useAudioEngine — WASM 音訊引擎生命週期 hook（Phase 2.1 → Phase 3）
 *
 * 職責：
 *   1. mount 時非同步串流編譯 dsp_core.wasm，緩存於 useRef
 *   2. 提供 startAudioEngine() — 必須由 User Gesture 觸發 (按鈕 onClick)
 *   3. 提供 setTargetGain(value) — 直接寫入 SAB PARAM_GAIN 槽
 *   4. 偵測 SharedArrayBuffer 可用性，雙模 (COI / non-COI) 自動切換
 *   5. cleanup 嚴格依序：telemetry interval → node.disconnect() → ctx.close()
 *
 * Phase 3 升級：
 *   • 統一 SAB 佈局 (TELEMETRY 0-7 + CONTROL 8-15 + PARAM 16-31)
 *   • 曝露 SemanticBridge 實例供 UI 呼叫 applyVibe / commitParam
 *   • setTargetGain 重新導向至 SemanticBridge (取代舊 paramBuffer 直接寫入)
 *
 * 控制平面：UI 只透過 setTargetGain / applyVibe / setPreset 進入此 hook。
 *           本 hook 不接受任何 React state 直連 → 嚴守 .cursorrules 紅線 #3。
 */

const WASM_URL = "/wasm/dsp_core.wasm";
const WORKLET_URL = "/workers/wasm-bypass-processor.js";
const PROCESSOR_NAME = "semantic-wasm-processor";

const TELEMETRY_POLL_MS = 100;

const MAIN_AUDIO_RUNNING_LOG =
  "🔥 [Main-Audio] 觸發強制作業：AudioContext 成功建立並切換為 RUNNING 狀態！";

function logMainAudioRunning(ctx: AudioContext): void {
  if (ctx.state === "running") {
    console.log(MAIN_AUDIO_RUNNING_LOG);
  }
}

// Phase 4.5：byte-offset MEMORY_MAP 主 SSOT 引用
const SAB_TOTAL_BYTES = MEMORY_MAP.TOTAL_BYTES;
const PARAM_GAIN_OFFSET = MEMORY_MAP.PARAMETER.GAIN;
const PARAM_GATE_OFFSET = MEMORY_MAP.PARAMETER.GATE;

export type AudioEngineStatus =
  | { phase: "idle" }
  | { phase: "wasm_compiling" }
  | { phase: "wasm_ready" }
  | { phase: "audio_starting" }
  | { phase: "audio_playing"; mode: "sab" | "postmessage" }
  | { phase: "audio_error"; reason: string };

/**
 * Phase 2.3 PI 控制器即時遙測快照
 *
 * 由 worklet 每 ~2.67ms 寫入 telemetry SAB，
 * 主 thread 每 100ms 輪詢一次，最終經 React state 渲染至 UI。
 */
export interface AudioEngineTelemetry {
  readonly resampleRatio: number;       // 典型 [0.999, 1.001]
  readonly bufferFillLevel: number;     // 整數，target = 8192
  readonly available: boolean;          // false → 尚未取得任何 telemetry (worklet 還沒寫過)
}

export interface AudioEngineApi {
  readonly status: AudioEngineStatus;
  readonly telemetry: AudioEngineTelemetry;
  readonly startAudioEngine: () => Promise<void>;
  readonly stopAudioEngine: () => Promise<void>;
  /** User Gesture 解鎖：resume suspended AudioContext */
  readonly resumeAudioEngine: () => Promise<void>;
  // Phase 4.5 升級：setTargetGain 受 OWNER_AI mutex 仲裁，回傳 false = 被鎖
  readonly setTargetGain: (value: number) => boolean;
  readonly playTestTone: () => void;
  readonly stopTestTone: () => void;
  readonly testToneActive: boolean;
  // Phase 3 — Semantic Bridge API（SAB 模式專屬；postMessage fallback 下為 no-op）
  // 回傳 false → 被 OWNER_AI mutex 阻擋，UI 應顯示鎖定提示
  readonly applyVibe: (a: VibeName, b: VibeName, intensity: number) => boolean;
  readonly setPreset: (vibe: VibeName) => boolean;
  readonly semanticReady: boolean;  // true 當 SAB 模式啟用且 bridge 已就緒
  // Phase 3.6 — 按鍵觸發 (Gate) 控制
  // 0.0 = Release (envelope 進入衰減), 1.0 = Attack (envelope 上升)
  // GATE 走 commitParamSystem 不受 mutex 限制（演奏訊號獨立於音色控制）
  readonly setGate: (value: number) => void;
  // Phase 4 — Silicon Demiurge AI 編譯器產出的潛在空間座標寫入
  // 內部會自動 acquireAiLock() 阻擋後續手動寫入
  readonly compileGenerativeVibe: (vibe: GenerativeVibe) => void;
  // Phase 4.5 — OWNER_AI Mutex 控制
  readonly isAiOwned: boolean;        // reactive state (100ms polling)
  readonly releaseAiLock: () => void; // UI 「🔓 Release Lock」按鈕
  // Phase 4.5 Web MIDI
  readonly midiAccessState: MidiAccessState;
  readonly requestWebMidi: () => Promise<void>;
  readonly midiPanic: () => void;
  // Phase 4.5 QWERTY SIL 鍵盤
  readonly kbOctave: number;
  readonly kbActiveNotes: ReadonlySet<number>;
  readonly kbEnabled: boolean;
  readonly enableKb: () => void;
  readonly disableKb: () => void;
  // 零延遲演奏 API（VirtualKeyboard pointer 事件直接呼叫，不經 React 排程）
  // trackIndex 預設 0（KB/MIDI 監聽軌）
  readonly triggerNote: (freqHz: number, velocity: number, trackIndex?: number) => void;
  readonly releaseNote: (trackIndex?: number) => void;
  // Phase 5.2 — 4-Track Polyphony 多軌排程 API（DAW playback 用）
  readonly compileTrackVibe: (trackIndex: number, params: TrackSynthParams) => void;
  readonly panicAllTracks: () => void;
  /** DAW session 載入前重置 C++ 時鐘 + ring buffer（Atomics → Worklet） */
  readonly signalResetAndPlay: () => void;
  /** AudioContext 時間軸（秒）；null = 尚未建立 */
  readonly getAudioContextTime: () => number | null;
}

export function useAudioEngine(): AudioEngineApi {
  const [status, setStatus] = useState<AudioEngineStatus>({ phase: "idle" });
  const [testToneActive, setTestToneActive] = useState<boolean>(false);

  // Phase 2.3 — Telemetry React state（每 100ms 由 polling effect 更新）
  const [telemetry, setTelemetry] = useState<AudioEngineTelemetry>({
    resampleRatio: 1.0,
    bufferFillLevel: 0,
    available: false,
  });

  // Phase 4.5 — OWNER_AI mutex reactive state（與 telemetry 同 100ms 輪詢）
  const [isAiOwned, setIsAiOwned] = useState<boolean>(false);

  const [midiAccessState, setMidiAccessState] = useState<MidiAccessState>("off");
  const midiControllerRef = useRef<MidiController | null>(null);

  // Phase 4.5 QWERTY SIL
  const [kbOctave, setKbOctave] = useState<number>(4);
  const [kbActiveNotes, setKbActiveNotes] = useState<ReadonlySet<number>>(new Set());
  const [kbEnabled, setKbEnabled] = useState<boolean>(false);
  const kbControllerRef = useRef<KbController | null>(null);

  // ── Refs：所有可變狀態都在 ref 中，避免 re-render 觸發音訊重建 ──────────
  const wasmModuleRef = useRef<WebAssembly.Module | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioNodeRef = useRef<AudioWorkletNode | null>(null);
  const oscillatorRef = useRef<OscillatorNode | null>(null);
  // Phase 3.5: 安全 GainNode (固定 0.15) — 防止鋸齒波高頻能量送入 WASM 後產生過載
  const safetyGainRef = useRef<GainNode | null>(null);

  // Phase 4.5 統一 SAB（MEMORY_MAP byte layout）
  // 僅在 SAB 模式為 SharedArrayBuffer，postMessage fallback 模式為 ArrayBuffer
  const sabBufferRef = useRef<SharedArrayBuffer | ArrayBuffer | null>(null);
  // 對 telemetry 輪詢用 (Atomics int32)；postMessage 模式下為 null
  const sabViewI32Ref = useRef<Int32Array | null>(null);

  // Phase 3 — SemanticBridge 實例（僅 SAB 模式有效；fallback 下為 null）
  const semanticBridgeRef = useRef<SemanticBridge | null>(null);

  // Phase 2.3 — Telemetry 輪詢計時器（讀取統一 SAB 的 TELEMETRY 區段 + OWNER_AI）
  const telemetryIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // 紀錄當前模式（影響 setTargetGain 的派發路徑）
  const modeRef = useRef<"sab" | "postmessage" | null>(null);

  // ─────────────────────────────────────────────────────────────────────────
  //  Effect 1: 串流編譯 WASM (mount 時並行於 Phase 1 handshake)
  // ─────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (wasmModuleRef.current !== null) {
      // Strict Mode mount2：已快取，直接跳到 ready
      setStatus({ phase: "wasm_ready" });
      return;
    }

    let cancelled = false;
    setStatus({ phase: "wasm_compiling" });
    console.log("[WASM-CORE] 開始串流編譯...", WASM_URL);

    WebAssembly.compileStreaming(fetch(WASM_URL))
      .then((module) => {
        if (cancelled) return;
        wasmModuleRef.current = module;
        console.log("[WASM-CORE] 串流編譯完成（已快取於 useRef）");
        setStatus({ phase: "wasm_ready" });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const reason = err instanceof Error ? err.message : String(err);
        console.error("[WASM-CORE] 串流編譯失敗", err);
        setStatus({ phase: "audio_error", reason: `WASM compile: ${reason}` });
      });

    return (): void => {
      cancelled = true;
    };
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  //  startAudioEngine — User Gesture 觸發
  // ─────────────────────────────────────────────────────────────────────────
  const startAudioEngine = useCallback(async (): Promise<void> => {
    const existing = audioContextRef.current;
    if (existing !== null) {
      if (existing.state === "suspended") {
        await existing.resume();
        console.log(
          "[AUDIO-WORKLET] 既有 AudioContext resume() | state:",
          existing.state
        );
        logMainAudioRunning(existing);
      } else {
        console.log(
          "[AUDIO-WORKLET] AudioContext 已存在 | state:",
          existing.state
        );
        logMainAudioRunning(existing);
      }
      return;
    }

    const wasmModule = wasmModuleRef.current;
    if (wasmModule === null) {
      const reason = "WASM module 尚未編譯完成";
      console.error("[WASM-CORE]", reason);
      setStatus({ phase: "audio_error", reason });
      return;
    }

    setStatus({ phase: "audio_starting" });

    let ctx: AudioContext | null = null;
    try {
      // ── 建立 AudioContext (User Gesture 上下文)─────────────────────────
      ctx = new AudioContext({ latencyHint: "interactive" });
      console.log(
        "[AUDIO-WORKLET] AudioContext 已建立 | sampleRate:", ctx.sampleRate,
        "| state:", ctx.state
      );

      // ── 載入 worklet 模組 ───────────────────────────────────────────────
      await ctx.audioWorklet.addModule(WORKLET_URL);
      console.log("[AUDIO-WORKLET] worklet module 已載入:", WORKLET_URL);

      // ── Phase 3 統一 SAB 雙模偵測 ──────────────────────────────────────
      //   SAB 模式：建立 128-byte SharedArrayBuffer，Atomics 跨 thread 一致性
      //   postMessage 模式：fallback 為 ArrayBuffer，僅 worklet 內可見
      //                    （此模式下 SemanticBridge 與 telemetry polling 都會關閉）
      const hasSAB = typeof globalThis.SharedArrayBuffer !== "undefined";
      let unifiedBuffer: SharedArrayBuffer | ArrayBuffer;
      let mode: "sab" | "postmessage";

      if (hasSAB) {
        const sab = new SharedArrayBuffer(SAB_TOTAL_BYTES);

        // 種子初值寫入 (在交給 SemanticBridge 前用直接 view 預填)
        // TELEMETRY 區段：worklet 還沒寫入前的安全預設值 (Atomics int32)
        const i32 = new Int32Array(sab);
        i32[TELEMETRY_INDEX_RATIO_SCALED] = Math.round(1.0 * TELEMETRY_RATIO_SCALE) | 0;
        i32[TELEMETRY_INDEX_BUFFER_FILL] = 0;

        // PARAMETER 區段：用 DataView 寫入 unity gain (避免 bit-cast 路徑)
        const dv = new DataView(sab);
        dv.setFloat32(PARAM_GAIN_OFFSET, 1.0, true);
        // (其餘 PARAM 由下方 SemanticBridge.applyPreset("DEFAULT") 填入)

        // CONTROL 區段：OWNER_AI 預設 0 (使用者持有，BSS init 已是 0，無需顯式寫入)

        unifiedBuffer = sab;
        sabViewI32Ref.current = i32;  // telemetry polling 用
        semanticBridgeRef.current = new SemanticBridge(sab);

        // 預先寫入 DEFAULT vibe 至 Track 0（因 OWNER_AI=0，commitParamUser 也會通過）
        semanticBridgeRef.current.applyPreset("DEFAULT");

        // Phase 5.2 — 為所有 4 軌個別種子化 FREQ/VELOCITY，確保 DAW 多軌啟動即可發聲
        for (let t = 0; t < 4; t++) {
          semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.FREQ, 440);
          semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.VELOCITY, 1);
          // Tracks 1-3 預設音色與 Track 0 相同（DEFAULT vibe），DAW 啟動時會由
          // playTestSequence → compileTrackVibe 覆寫
          if (t > 0) {
            semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.GAIN,        1.0);
            semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.CUTOFF,      1.0);
            semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.FILTER_MODE, 0.0);
            semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.RELEASE_MS,  50.0);
            semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.NOISE_MIX,   0.0);
            semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.DRIVE,       1.0);
            semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.IS_DRUM,     0.0);
            semanticBridgeRef.current.commitTrackParam(t, PARAM_ENUM.DRUM_TYPE,   0.0);
          }
        }

        // QWERTY KB controller（不自動 bind，等使用者點「啟用鍵盤」）
        kbControllerRef.current?.unbind();
        kbControllerRef.current = new KbController(semanticBridgeRef.current, {
          onOctaveChange: setKbOctave,
          onNotesChange: setKbActiveNotes,
        });

        mode = "sab";
        console.log(
          "[WASM-CORE] 統一 SAB 已建立 (Phase 4.5 MEMORY_MAP 佈局)",
          "| bytes:", SAB_TOTAL_BYTES,
          "| TELEMETRY[0-31] + CONTROL[32-63] + PARAMETER[64-127]"
        );
        console.log(
          "[WASM-CORE] SemanticBridge 已就緒 — DataView/Atomics dual-view, OWNER_AI mutex enabled"
        );
      } else {
        unifiedBuffer = new ArrayBuffer(SAB_TOTAL_BYTES);
        const dv = new DataView(unifiedBuffer);
        dv.setFloat32(PARAM_GAIN_OFFSET, 1.0, true);
        sabViewI32Ref.current = null;
        semanticBridgeRef.current = null;
        mode = "postmessage";
        console.warn(
          "[WASM-CORE] ⚠️ COI 未啟用，降級為 postMessage 模式 — Phase 3+ SemanticBridge / OWNER_AI mutex 皆不可用"
        );
      }

      sabBufferRef.current = unifiedBuffer;
      modeRef.current = mode;

      // ── 建立 AudioWorkletNode ───────────────────────────────────────────
      // processorOptions 走 Structured Clone：
      //   • WebAssembly.Module ✓ 可結構化克隆
      //   • SharedArrayBuffer  ✓ 可共享記憶體
      //   • ArrayBuffer        ✓ 可結構化克隆 (複製)
      //   • Function           ✗ 不可克隆 → WASI stub 必須在 worklet 端定義
      const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: {
          wasmModule,
          // Phase 3 統一 SAB（取代 paramBuffer + telemetryBuffer 雙塊設計）
          unifiedBuffer,
          smoothMs: 5.0,
          mode,
        },
      });

      // 監聽 worklet 上行訊息（PROCESSOR_READY / PROCESSOR_ERROR）
      node.port.onmessage = (event: MessageEvent<unknown>): void => {
        const data = event.data as { type?: string; reason?: string } | null;
        if (data === null || typeof data !== "object") return;

        if (data.type === "PROCESSOR_READY") {
          console.log("[WASM-CORE] 實例化成功（worklet 已 ready）", data);
          setStatus({ phase: "audio_playing", mode });
        } else if (data.type === "PROCESSOR_ERROR") {
          const reason = String(data.reason ?? "unknown");
          console.error("[WASM-CORE] 處理器錯誤:", reason);
          setStatus({ phase: "audio_error", reason });
        }
      };

      node.onprocessorerror = (event: Event): void => {
        console.error("[AUDIO-WORKLET] processor error event:", event);
        setStatus({ phase: "audio_error", reason: "AudioWorklet processor crashed" });
      };

      // ── 連接到 destination + resume ────────────────────────────────────
      node.connect(ctx.destination);
      console.log("[AUDIO-WORKLET] 節點連接完成 (node → destination)");

      await ctx.resume();
      console.log("[AUDIO-WORKLET] AudioContext.resume() 完成 | state:", ctx.state);
      logMainAudioRunning(ctx);

      audioContextRef.current = ctx;
      audioNodeRef.current = node;

      // ── Phase 2.3：啟動 Telemetry 輪詢迴圈 ────────────────────────────
      // 從統一 SAB 的 TELEMETRY 區段 (index 0-7) 讀取
      // setInterval 100ms 由主 thread 驅動 (10Hz UI 更新率，人眼感知充分)
      // Atomics.load 保證跨 thread 讀取一致性 (無 torn-read)
      if (sabViewI32Ref.current !== null) {
        if (telemetryIntervalRef.current !== null) {
          clearInterval(telemetryIntervalRef.current);
        }
        telemetryIntervalRef.current = setInterval(() => {
          const view = sabViewI32Ref.current;
          if (view === null) return;
          // Telemetry 區段（worklet 寫入）
          const ratioScaled = Atomics.load(view, TELEMETRY_INDEX_RATIO_SCALED);
          const fill = Atomics.load(view, TELEMETRY_INDEX_BUFFER_FILL);
          setTelemetry({
            resampleRatio: ratioScaled / TELEMETRY_RATIO_SCALE,
            bufferFillLevel: fill,
            available: true,
          });
          // Phase 4.5：同 100ms 輪詢 OWNER_AI mutex 狀態 → reactive React state
          // 同一輪詢點批次讀取兩種 region，攤平 setInterval overhead
          const ownerVal = Atomics.load(view, CONTROL_INT32_INDEX_OWNER_AI);
          setIsAiOwned(ownerVal === OWNER_AI);
        }, TELEMETRY_POLL_MS);
        console.log(
          "[WASM-CORE] Telemetry+OWNER_AI 輪詢已啟動 | poll =",
          TELEMETRY_POLL_MS,
          "ms"
        );
      }

      // 注意：status 設為 audio_playing 由 worklet 的 PROCESSOR_READY 訊息觸發
      // 這裡不主動設置，避免「audio_starting → audio_playing」競態
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error("[AUDIO-WORKLET] 啟動失敗", err);
      setStatus({ phase: "audio_error", reason });

      // 失敗時回滾資源
      if (ctx !== null) {
        try { await ctx.close(); } catch { /* ignore */ }
      }
    }
  }, []);

  const resumeAudioEngine = useCallback(async (): Promise<void> => {
    let ctx = audioContextRef.current;
    if (ctx === null) {
      console.log(
        "[AUDIO-WORKLET] resumeAudioEngine: AudioContext 尚未建立 → Lazy startAudioEngine()"
      );
      await startAudioEngine();
      ctx = audioContextRef.current;
      if (ctx === null) {
        console.warn(
          "[AUDIO-WORKLET] resumeAudioEngine: startAudioEngine 完成後仍無 AudioContext"
        );
        return;
      }
    }

    if (ctx.state === "suspended") {
      await ctx.resume();
      console.log(
        "[AUDIO-WORKLET] AudioContext.resume() 完成 | state:",
        ctx.state
      );
    }

    logMainAudioRunning(ctx);
  }, [startAudioEngine]);

  // ─────────────────────────────────────────────────────────────────────────
  //  setTargetGain — Phase 4.5 mutex-aware (UI 觸發路徑)
  //
  //  受 OWNER_AI mutex 仲裁：AI 持有 lock 時靜默拒絕，回傳 false。
  //  UI 應根據 audio.isAiOwned 顯示 lock 提示，並提供 Release Lock 按鈕。
  //
  //  @returns true = 寫入成功；false = 被 mutex 阻擋 (或引擎未就緒)
  // ─────────────────────────────────────────────────────────────────────────
  const setTargetGain = useCallback((value: number): boolean => {
    if (!Number.isFinite(value)) {
      console.warn("[WASM-CORE] setTargetGain 拒絕非 finite 值:", value);
      return false;
    }

    if (modeRef.current === "sab") {
      const bridge = semanticBridgeRef.current;
      if (bridge === null) return false;
      try {
        // commitParamUser 受 mutex 仲裁
        return bridge.commitParamUser(PARAM_GAIN_OFFSET, value);
      } catch (err) {
        console.error("[SemanticBridge] commitParamUser 失敗:", err);
        return false;
      }
    }

    if (modeRef.current === "postmessage") {
      const node = audioNodeRef.current;
      if (node === null) return false;
      // postMessage 模式無 mutex；軟邊界 clamp 一致
      const clamped = Math.max(0, Math.min(4.0, value));
      node.port.postMessage({ type: "SET_TARGET_GAIN", value: clamped });
      return true;
    }

    return false;
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  //  Phase 3 — Semantic Bridge API
  //
  //  applyVibe / setPreset 僅在 SAB 模式下可用 (postMessage 模式為 no-op)。
  //  寫入是瞬時原子性的；物理平滑由 C++ IIR 內核處理 (.cursorrules 紅線 #2)。
  // ─────────────────────────────────────────────────────────────────────────
  const applyVibe = useCallback(
    (a: VibeName, b: VibeName, intensity: number): boolean => {
      const bridge = semanticBridgeRef.current;
      if (bridge === null) {
        console.warn("[SemanticBridge] applyVibe 略過 — bridge 未就緒（可能在 postMessage 模式）");
        return false;
      }
      try {
        return bridge.applyVibe(a, b, intensity);  // 受 mutex 仲裁
      } catch (err) {
        console.error("[SemanticBridge] applyVibe 失敗:", err);
        return false;
      }
    },
    []
  );

  const setPreset = useCallback((vibe: VibeName): boolean => {
    const bridge = semanticBridgeRef.current;
    if (bridge === null) {
      console.warn("[SemanticBridge] setPreset 略過 — bridge 未就緒");
      return false;
    }
    try {
      const ok = bridge.applyPreset(vibe);  // 受 mutex 仲裁
      if (ok) {
        const v = VIBE_PRESETS[vibe];
        console.log(
          "[SemanticBridge] preset =", vibe,
          "| GAIN:", v.GAIN,
          "| CUTOFF:", v.CUTOFF
        );
      } else {
        console.log("[SemanticBridge] preset", vibe, "被 OWNER_AI mutex 阻擋");
      }
      return ok;
    } catch (err) {
      console.error("[SemanticBridge] setPreset 失敗:", err);
      return false;
    }
  }, []);

  const semanticReady = status.phase === "audio_playing" && status.mode === "sab";

  // ─────────────────────────────────────────────────────────────────────────
  //  Phase 3.6 — Gate 控制 (envelope 觸發)
  //
  //  獨立於 vibe 系統 — Gate 是「按鍵」訊號，不該被 vibe lerp 干擾。
  //  UI 層的 PLAY NOTE 按鈕：
  //    onMouseDown / onTouchStart  → setGate(1.0)  → C++ envelope attack
  //    onMouseUp / onMouseLeave    → setGate(0.0)  → C++ envelope release
  //    onTouchEnd / onTouchCancel  → setGate(0.0)  → 同上
  // ─────────────────────────────────────────────────────────────────────────
  const setGate = useCallback((value: number): void => {
    const bridge = semanticBridgeRef.current;
    if (bridge === null) return;
    // value 應為 0 或 1，但允許任何 [0, 1] 浮點 (C++ 用 > 0.5 閾值)
    // GATE 走 commitParamSystem 不受 mutex 限制：
    //   演奏觸發應始終可用，即使在 AI 鎖期間，使用者仍能用 PLAY NOTE 試聽 vibe
    try {
      bridge.commitParamSystem(PARAM_GATE_OFFSET, value);
    } catch (err) {
      console.error("[SemanticBridge] setGate 失敗:", err);
    }
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  //  Phase 4.5 — releaseAiLock (OWNER_AI mutex 釋放)
  //
  //  AI compile 完成後 OWNER_AI 不會自動釋放，UI 須提供按鈕讓使用者主動取回。
  //  釋放後 setTargetGain / applyVibe / setPreset 等手動操作恢復可用。
  // ─────────────────────────────────────────────────────────────────────────
  const releaseAiLock = useCallback((): void => {
    const bridge = semanticBridgeRef.current;
    if (bridge === null) return;
    try {
      bridge.releaseAiLock();
      console.log("[SemanticBridge] AI lock 已釋放，使用者重新獲得控制權");
      // 立即更新 reactive state (不必等下次 polling)
      setIsAiOwned(false);
    } catch (err) {
      console.error("[SemanticBridge] releaseAiLock 失敗:", err);
    }
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  //  Phase 4 — compileGenerativeVibe
  //
  //  接收「矽基造物主」AI 編譯器產出的 5 維連續座標，瞬時寫入 SAB。
  //  C++ MACRO_GAIN_ALPHA (1.5s tau) 會以潮汐感平滑 gain 過渡。
  //
  //  注意：rationale 不在此處理，由 UI 層 fetch handler 直接顯示為 log。
  // ─────────────────────────────────────────────────────────────────────────
  const compileGenerativeVibe = useCallback((vibe: GenerativeVibe): void => {
    const bridge = semanticBridgeRef.current;
    if (bridge === null) {
      console.warn("[SemanticBridge] compileGenerativeVibe 略過 — bridge 未就緒");
      return;
    }
    try {
      bridge.compileGenerativeVibe(vibe);  // 內部會 acquireAiLock()
      // 立即同步 reactive state (不必等下次 100ms polling)
      setIsAiOwned(true);
      console.log(
        "[SemanticBridge] compiled generative vibe | OWNER_AI=1 (lock 已取得)",
        "\n  gain:", vibe.targetGain.toFixed(3),
        "| cutoff:", vibe.targetCutoff.toFixed(3),
        "| mode:", vibe.filterMode > 0.5 ? "HPF" : "LPF",
        "| release:", vibe.releaseMs.toFixed(0) + "ms",
        "| noise:", vibe.noiseMix.toFixed(3)
      );
    } catch (err) {
      console.error("[SemanticBridge] compileGenerativeVibe 失敗:", err);
    }
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  //  測試訊號源 (Phase 3.6): 440Hz 方波 + 安全 GainNode → WASM → destination
  //
  //  ─── 為何 Phase 3.6 改用 square ───
  //   square wave 諧波譜：fundamental + 所有【奇數】倍諧波 (1/n 衰減)
  //     440, 1320, 2200, 3080, 3960, ... (僅 1, 3, 5, 7, 9... 倍頻)
  //   • 比 sawtooth (含全諧波) 更乾淨、更接近電子合成器經典 lead 音色
  //   • 與 LPF/HPF 切換時對比更鮮明 (HPF 模式下 fundamental 被切除，
  //     僅剩高奇數諧波 → 「玻璃感」金屬聲)
  //   • 配合 envelope ADSR 與 noise mix → 完整 8-bit 風格合成器
  //
  //  ─── Phase 3.6 訊號鏈 (Web Audio + WASM) ───
  //   osc (square 440Hz, ±1 peak)
  //     → safetyGainNode (×0.15, -16dBFS)        ← 燒揚聲器防禦
  //       → AudioWorkletNode (semantic-wasm-processor)
  //         → ring buffer + Hermite 重採樣
  //           → noise mix (LCG × NOISE_MIX param)
  //             → DF1 Biquad (LPF/HPF 由 FILTER_MODE 切換)
  //               → envelope (Attack 10ms / Release PARAM_RELEASE_MS)
  //                 → IIR-smoothed gain × AGC soft saturate
  //                   → AudioContext.destination → DAC
  //
  //  ─── 重要：Gate 預設為 0 (envelope = 0) → 啟動測試音不會立即出聲 ───
  //   必須按下「🎹 PLAY NOTE」按鈕才會觸發 envelope attack ramp。
  //   這是合成器樂器的標準行為，符合「按鍵→出聲，放鍵→衰減」直覺。
  // ─────────────────────────────────────────────────────────────────────────
  const playTestTone = useCallback((): void => {
    const ctx = audioContextRef.current;
    const wasmNode = audioNodeRef.current;
    if (ctx === null || wasmNode === null) {
      console.warn("[AUDIO-WORKLET] 引擎尚未啟動，無法播放測試音");
      return;
    }
    if (oscillatorRef.current !== null) return;

    // 1. 建立 oscillator (方波)
    const osc = ctx.createOscillator();
    osc.frequency.value = 440;
    osc.type = "square";

    // 2. 建立 安全 GainNode — 必須在 osc.connect 之前設定 gain.value
    const safetyGain = ctx.createGain();
    safetyGain.gain.value = 0.15;

    // 3. 訊號鏈：osc → safetyGain (-16dBFS) → wasmNode → destination
    osc.connect(safetyGain);
    safetyGain.connect(wasmNode);
    osc.start();

    oscillatorRef.current = osc;
    safetyGainRef.current = safetyGain;
    setTestToneActive(true);
    console.log(
      "[AUDIO-WORKLET] 測試音啟動: 440Hz square → safetyGain(0.15) → WASM → destination | 按 🎹 PLAY NOTE 觸發 envelope"
    );
  }, []);

  const stopTestTone = useCallback((): void => {
    const osc = oscillatorRef.current;
    const safetyGain = safetyGainRef.current;
    if (osc === null) return;

    // 嚴格依序：osc.stop → osc.disconnect → safetyGain.disconnect
    try { osc.stop(); } catch { /* already stopped */ }
    try { osc.disconnect(); } catch { /* already disconnected */ }
    if (safetyGain !== null) {
      try { safetyGain.disconnect(); } catch { /* already disconnected */ }
    }

    oscillatorRef.current = null;
    safetyGainRef.current = null;
    setTestToneActive(false);
    console.log("[AUDIO-WORKLET] 測試音已停止");
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  //  stopAudioEngine — 顯式停止（cleanup 也會呼叫）
  // ─────────────────────────────────────────────────────────────────────────
  const stopAudioEngine = useCallback(async (): Promise<void> => {
    // ── 嚴格依序：telemetry interval → osc → node → ctx ───────────────────
    if (telemetryIntervalRef.current !== null) {
      clearInterval(telemetryIntervalRef.current);
      telemetryIntervalRef.current = null;
    }

    const osc = oscillatorRef.current;
    if (osc !== null) {
      try { osc.stop(); } catch { /* ignore */ }
      try { osc.disconnect(); } catch { /* ignore */ }
      oscillatorRef.current = null;
    }
    // Phase 3.5: 安全 GainNode 必須在 osc 之後、node 之前釋放
    const safetyGain = safetyGainRef.current;
    if (safetyGain !== null) {
      try { safetyGain.disconnect(); } catch { /* ignore */ }
      safetyGainRef.current = null;
    }
    setTestToneActive(false);

    const node = audioNodeRef.current;
    if (node !== null) {
      try { node.disconnect(); } catch { /* ignore */ }
      try { node.port.close(); } catch { /* ignore */ }
      audioNodeRef.current = null;
      console.log("[AUDIO-WORKLET] node.disconnect() 完成");
    }

    const ctx = audioContextRef.current;
    if (ctx !== null) {
      try { await ctx.close(); } catch { /* ignore */ }
      audioContextRef.current = null;
      console.log("[AUDIO-WORKLET] AudioContext.close() 完成");
    }

    midiControllerRef.current?.dispose();
    midiControllerRef.current = null;
    setMidiAccessState("off");

    kbControllerRef.current?.unbind();
    kbControllerRef.current = null;
    setKbEnabled(false);
    setKbActiveNotes(new Set());

    sabBufferRef.current = null;
    sabViewI32Ref.current = null;
    semanticBridgeRef.current = null;
    modeRef.current = null;

    setTelemetry({ resampleRatio: 1.0, bufferFillLevel: 0, available: false });
    setIsAiOwned(false);

    setStatus({ phase: "wasm_ready" });
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  //  Cleanup — Strict Mode / unmount 時嚴格依序釋放
  // ─────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    return (): void => {
      // 注意：cleanup 是同步的，但 ctx.close() 是 async；
      // 我們不 await（cleanup 不可為 async），由瀏覽器回收 task。

      // 1. Telemetry interval 必須最先清除（防止 setInterval 在 DOM 卸載後仍 setState）
      if (telemetryIntervalRef.current !== null) {
        clearInterval(telemetryIntervalRef.current);
        telemetryIntervalRef.current = null;
      }

      const osc = oscillatorRef.current;
      if (osc !== null) {
        try { osc.stop(); } catch { /* ignore */ }
        try { osc.disconnect(); } catch { /* ignore */ }
        oscillatorRef.current = null;
      }
      // Phase 3.5: 安全 GainNode 釋放
      const safetyGain = safetyGainRef.current;
      if (safetyGain !== null) {
        try { safetyGain.disconnect(); } catch { /* ignore */ }
        safetyGainRef.current = null;
      }

      const node = audioNodeRef.current;
      if (node !== null) {
        try { node.disconnect(); } catch { /* ignore */ }
        try { node.port.close(); } catch { /* ignore */ }
        audioNodeRef.current = null;
      }

      const ctx = audioContextRef.current;
      if (ctx !== null) {
        ctx.close().catch(() => { /* ignore */ });
        audioContextRef.current = null;
      }

      midiControllerRef.current?.dispose();
      midiControllerRef.current = null;

      kbControllerRef.current?.unbind();
      kbControllerRef.current = null;

      sabBufferRef.current = null;
      sabViewI32Ref.current = null;
      semanticBridgeRef.current = null;
      modeRef.current = null;
    };
  }, []);

  const requestWebMidi = useCallback(async (): Promise<void> => {
    const bridge = semanticBridgeRef.current;
    if (bridge === null) {
      console.warn("[MIDI] SemanticBridge 未就緒（需 SAB 模式 Engage）");
      return;
    }
    if (typeof navigator === "undefined" || !navigator.requestMIDIAccess) {
      setMidiAccessState("denied");
      return;
    }
    midiControllerRef.current?.dispose();
    midiControllerRef.current = null;
    setMidiAccessState("pending");
    try {
      const mc = new MidiController(bridge, {
        onAccessState: setMidiAccessState,
      });
      await mc.requestAccess();
      midiControllerRef.current = mc;
    } catch {
      setMidiAccessState("denied");
    }
  }, []);

  const midiPanic = useCallback((): void => {
    midiControllerRef.current?.panic();
    kbControllerRef.current?.panic();
    // Phase 5.2 — 同步釋放所有 4 軌 GATE，防 DAW playback 進行中遺留發聲
    semanticBridgeRef.current?.panicAllTracks();
  }, []);

  const enableKb = useCallback((): void => {
    kbControllerRef.current?.bind();
    setKbEnabled(true);
  }, []);

  const disableKb = useCallback((): void => {
    kbControllerRef.current?.unbind();
    setKbEnabled(false);
    setKbActiveNotes(new Set());
  }, []);

  const triggerNote = useCallback(
    (freqHz: number, velocity: number, trackIndex: number = 0): void => {
      // 零延遲演奏路徑：直接同步寫 SAB，不經任何 React 排程
      semanticBridgeRef.current?.triggerNote(freqHz, velocity, trackIndex);
    },
    []
  );

  const releaseNote = useCallback((trackIndex: number = 0): void => {
    semanticBridgeRef.current?.releaseNote(trackIndex);
  }, []);

  // Phase 5.2 — DAW track 音色寫入（每軌獨立 synthParams）
  const compileTrackVibe = useCallback(
    (trackIndex: number, params: TrackSynthParams): void => {
      semanticBridgeRef.current?.compileTrackVibe(trackIndex, params);
    },
    []
  );

  // Phase 5.2 — 全部軌道 panic（停止所有發聲）
  const panicAllTracks = useCallback((): void => {
    semanticBridgeRef.current?.panicAllTracks();
  }, []);

  const signalResetAndPlay = useCallback((): void => {
    semanticBridgeRef.current?.signalResetAndPlay();
  }, []);

  const getAudioContextTime = useCallback((): number | null => {
    const ctx = audioContextRef.current;
    if (ctx === null || ctx.state !== "running") return null;
    return ctx.currentTime;
  }, []);

  return {
    status,
    telemetry,
    startAudioEngine,
    stopAudioEngine,
    resumeAudioEngine,
    setTargetGain,
    playTestTone,
    stopTestTone,
    testToneActive,
    // Phase 3 Semantic Bridge API
    applyVibe,
    setPreset,
    semanticReady,
    // Phase 3.6 Gate API
    setGate,
    // Phase 4 Generative Compiler API
    compileGenerativeVibe,
    // Phase 4.5 OWNER_AI Mutex API
    isAiOwned,
    releaseAiLock,
    midiAccessState,
    requestWebMidi,
    midiPanic,
    kbOctave,
    kbActiveNotes,
    kbEnabled,
    enableKb,
    disableKb,
    triggerNote,
    releaseNote,
    compileTrackVibe,
    panicAllTracks,
    signalResetAndPlay,
    getAudioContextTime,
  };
}
