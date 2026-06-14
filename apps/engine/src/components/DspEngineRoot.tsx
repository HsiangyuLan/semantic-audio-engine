"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import {
  SAB_BYTE_LENGTH,
  VIBE_PRESETS,
  clampDAWSession,
  isParentToEngineCommandMessage,
  type VibeName,
  type DAWSession,
} from "@sae/dsp-protocol";
import {
  ensureIsolation,
  IsolationError,
  type IsolationDiagnostics,
  getIsolationDiagnostics,
} from "@/lib/isolation/ensureIsolation";
import { receiveHandshake } from "@/lib/handshake/receiveHandshake";
import { spawnThermalSafeWorker } from "@/lib/worker/spawnWorker";
import { useAudioEngine } from "@/lib/audio/useAudioEngine";
import {
  ingestAndPlayDawSession,
  logReceivedSession,
  scheduleSessionPlayback,
} from "@/lib/audio/applyDawSession";
import PianoRollCanvas from "@/components/PianoRollCanvas";

// =============================================================================
//  VirtualKeyboard — TE (Teenage Engineering) Flat Brutalism 工業風鋼琴
//
//  ─── 美學規範 ───
//   • 無 3D 陰影 / 無漸層 / 無過度圓角 (border-radius: 0)
//   • 白鍵 #EEEEEE、黑鍵 #111111、邊界 1px solid #333
//   • 按下：直接反轉為 TE 螢光橘 #FF4500（Semantic Inversion）
//
//  ─── 指標事件路徑 ───
//   onPointerDown → setPointerCapture + 直接呼叫 onTrigger(freq, vel)
//                                        ↑ 同步寫 SAB，零 React 排程 Jitter
//   onPointerUp / onPointerCancel → 直接呼叫 onRelease()
// =============================================================================

const TE_ORANGE = "#FF4500";
const WHITE_W = 42;
const WHITE_H = 130;
const BLACK_W = 26;
const BLACK_H = 80;

// 白鍵半音偏移 (0=C, 2=D, 4=E, 5=F, 7=G, 9=A, 11=B, 12=C+1oct)
const WHITE_OFFSETS = [0, 2, 4, 5, 7, 9, 11, 12] as const;
const WHITE_NAMES = ["C", "D", "E", "F", "G", "A", "B", "C"] as const;
const WHITE_LABELS = ["a", "s", "d", "f", "g", "h", "j", "k"] as const;

// 黑鍵半音偏移
const BLACK_OFFSETS = [1, 3, 6, 8, 10] as const;
const BLACK_NAMES = ["C#", "D#", "F#", "G#", "A#"] as const;
const BLACK_LABELS = ["w", "e", "t", "y", "u"] as const;
// 黑鍵在第 N 個白鍵「右側」
const BLACK_AFTER_WHITE = [0, 1, 3, 4, 5] as const;

interface VirtualKeyboardProps {
  baseNote: number;                  // 鍵盤最低 C 的 MIDI 號 (如 60 = C4)
  activeNotes: ReadonlySet<number>;  // 已按下的音符（來自 QWERTY/MIDI）
  onTrigger: (freqHz: number, velocity: number) => void;
  onRelease: () => void;
}

function VirtualKeyboard({
  baseNote,
  activeNotes,
  onTrigger,
  onRelease,
}: VirtualKeyboardProps): React.ReactElement {
  // 本地 pointer 按下的音符（僅供視覺；音訊路徑已在 event handler 完成）
  const [pointerNote, setPointerNote] = useState<number | null>(null);

  const totalWidth = WHITE_W * WHITE_OFFSETS.length;

  // 合併 QWERTY active + pointer active 作為視覺高亮
  const highlighted = pointerNote !== null
    ? new Set([...activeNotes, pointerNote])
    : activeNotes;

  const handlePointerDownKey = (
    e: React.PointerEvent<HTMLDivElement>,
    midiNote: number
  ): void => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const freq = 440 * Math.pow(2, (midiNote - 69) / 12);
    onTrigger(freq, 0.8); // 直接同步寫 SAB（非 setState）
    setPointerNote(midiNote); // 視覺回饋（deferred render，不影響音訊）
  };

  const handlePointerUp = (): void => {
    onRelease(); // 直接同步釋放
    setPointerNote(null);
  };

  return (
    <div
      style={{
        position: "relative",
        width: totalWidth,
        height: WHITE_H,
        userSelect: "none",
        touchAction: "none",
        flexShrink: 0,
      }}
    >
      {/* ── 白鍵 ────────────────────────────────────────────────────────── */}
      {WHITE_OFFSETS.map((offset, i) => {
        const note = baseNote + offset;
        const on = highlighted.has(note);
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: i * WHITE_W,
              top: 0,
              width: WHITE_W - 1,
              height: WHITE_H,
              background: on ? TE_ORANGE : "#EEEEEE",
              border: `1px solid ${on ? TE_ORANGE : "#333"}`,
              borderRadius: 0,
              boxSizing: "border-box",
              cursor: "pointer",
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-end",
              alignItems: "center",
              paddingBottom: 7,
              zIndex: 1,
            }}
            onPointerDown={(e) => handlePointerDownKey(e, note)}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            <span style={{
              fontSize: 9,
              fontWeight: 700,
              fontFamily: "monospace",
              color: on ? "#000" : "#777",
              lineHeight: 1,
            }}>
              {WHITE_NAMES[i]}
            </span>
            <span style={{
              fontSize: 8,
              fontFamily: "monospace",
              color: on ? "#000" : "#aaa",
              marginTop: 2,
            }}>
              {WHITE_LABELS[i]}
            </span>
          </div>
        );
      })}

      {/* ── 黑鍵 ────────────────────────────────────────────────────────── */}
      {BLACK_OFFSETS.map((offset, i) => {
        const note = baseNote + offset;
        const on = highlighted.has(note);
        const afterWhite = BLACK_AFTER_WHITE[i] ?? 0;
        const left = (afterWhite + 1) * WHITE_W - BLACK_W / 2;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left,
              top: 0,
              width: BLACK_W,
              height: BLACK_H,
              background: on ? TE_ORANGE : "#111111",
              border: `1px solid ${on ? TE_ORANGE : "#555"}`,
              borderRadius: 0,
              boxSizing: "border-box",
              cursor: "pointer",
              zIndex: 3,
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-end",
              alignItems: "center",
              paddingBottom: 5,
            }}
            onPointerDown={(e) => handlePointerDownKey(e, note)}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            <span style={{
              fontSize: 7,
              fontWeight: 700,
              fontFamily: "monospace",
              color: on ? "#000" : "#666",
              lineHeight: 1,
            }}>
              {BLACK_NAMES[i]}
            </span>
            <span style={{
              fontSize: 7,
              fontFamily: "monospace",
              color: on ? "#000" : "#444",
              marginTop: 1,
            }}>
              {BLACK_LABELS[i]}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// =============================================================================

type EngineStatus =
  | { phase: "booting" }
  | { phase: "isolation_failed"; error: string; diagnostics: IsolationDiagnostics }
  | { phase: "missing_env"; error: string }
  | { phase: "awaiting_handshake" }
  | { phase: "running" }
  | { phase: "error"; error: string };

/**
 * DspEngineRoot — Engine Iframe 的 React 根元件
 *
 * ─── IoC 架構 + 持續心跳式三向握手 (Heartbeat 3-Way Handshake) ─────────────
 *
 *   【架構轉變：控制權反轉 (Inversion of Control)】
 *   舊架構（死路）：Main 3000 → new SAB() → postMessage SAB → Engine 3001
 *     ❌ Chrome Spectre 安全限制：跨 origin 的 SAB 傳遞被底層靜默阻斷
 *   新架構（IoC）：Main 3000 → postMessage port2 → Engine 3001 → new SAB()
 *     ✅ SAB 在引擎端同域建立，完全繞開跨域序列化限制
 *
 *   Step 1 — ENGINE_MOUNTED (本元件持續發出，每 500ms 一次)
 *     mount 後：1) 先註冊 window message listener，2) 立即發一次 ENGINE_MOUNTED，
 *     3) setInterval 每 500ms 持續補發，直到收到 INIT_CHANNEL 為止。
 *
 *   Step 2 — INIT_CHANNEL (由主站於收到第一個 ENGINE_MOUNTED 後回應)
 *     接收 INIT_CHANNEL → clearInterval 停止心跳 → 驗證 origin + event.ports[0]
 *     → 引擎自行 new SharedArrayBuffer(SAB_BYTE_LENGTH)（同域，無跨域問題）
 *     → spawn Worker（傳入 SAB + port2）。
 *
 *   Step 3 — ENGINE_READY (Worker 透過 controlPort 發出)
 *     Worker 收到 START_DSP 後透過 controlPort 回傳 ENGINE_READY，
 *     main 接收後進入最終 engine_ready 狀態。
 *
 * ─── React Strict Mode 防禦 ────────────────────────────────────────────────
 *
 *   sabInitRef：防止同一 mount 週期內 INIT_CHANNEL 被處理超過一次。
 *   heartbeatRef：持有 setInterval ID，cleanup/INIT_CHANNEL 時 clearInterval。
 */
export default function DspEngineRoot(): React.ReactElement {
  const [status, setStatus] = useState<EngineStatus>({ phase: "booting" });
  const [gainSlider, setGainSlider] = useState<number>(1.0);

  // Phase 3 — Semantic Space 操作面板狀態
  const [vibeIntensity, setVibeIntensity] = useState<number>(0);
  const [activePreset, setActivePreset] = useState<VibeName | null>(null);

  // Phase 4 / 5.1 — Generative Compiler 狀態
  type CompileLog = {
    timestamp: number;
    prompt: string;
    session: DAWSession;
    engine: "gemini" | "gpt-4o" | "mock";
    fallbackReason?: string;
  };
  type CompileStatus =
    | { phase: "idle" }
    | { phase: "compiling" }
    | { phase: "error"; message: string };
  type SequenceStatus =
    | { phase: "idle" }
    | { phase: "playing"; trackName: string; totalNotes: number }
    | { phase: "done" };

  type CloudRenderStatus =
    | { phase: "idle" }
    | { phase: "rendering" }
    | { phase: "done" }
    | { phase: "error"; message: string };

  const [compilerPrompt, setCompilerPrompt] = useState<string>("");
  const [compileStatus, setCompileStatus] = useState<CompileStatus>({ phase: "idle" });
  const [sequenceStatus, setSequenceStatus] = useState<SequenceStatus>({ phase: "idle" });
  const [cloudRenderStatus, setCloudRenderStatus] = useState<CloudRenderStatus>({ phase: "idle" });
  // 編譯日誌歷史（最近 N 筆，UI 用 monospace 顯示）
  const COMPILE_LOG_LIMIT = 6;
  const [compileLog, setCompileLog] = useState<CompileLog[]>([]);
  // 最新 DAWSession（播放按鈕使用）
  const [latestSession, setLatestSession] = useState<DAWSession | null>(null);
  // 排程 timeout ID（停止/重新播放時取消）
  const seqTimerIdsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const playbackClockRef = useRef<{
    originAudioTime: number | null;
    bpm: number;
    active: boolean;
  }>({ originAudioTime: null, bpm: 128, active: false });
  const [pendingPlaySession, setPendingPlaySession] = useState<DAWSession | null>(
    null
  );
  const parentOriginRef = useRef<string | null>(null);

  const sabInitRef = useRef<boolean>(false);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const controlPortRef = useRef<MessagePort | null>(null);

  // ── Phase 2.1：音訊引擎（與 Phase 1 handshake 解耦並行）──────────────────
  const audio = useAudioEngine();

  const handleStartAudio = useCallback((): void => {
    void audio.startAudioEngine();
  }, [audio]);

  const handleStopAudio = useCallback((): void => {
    void audio.stopAudioEngine();
  }, [audio]);

  const handleGainChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>): void => {
      const v = parseFloat(e.target.value);
      setGainSlider(v);
      audio.setTargetGain(v);
    },
    [audio]
  );

  // Phase 3 — Semantic Space 互動
  const handleSetPreset = useCallback(
    (vibe: VibeName): void => {
      audio.setPreset(vibe);
      setActivePreset(vibe);
      // 同步 UI gain slider 顯示（vibe 也會寫 PARAM_GAIN，視覺保持一致）
      setGainSlider(VIBE_PRESETS[vibe].GAIN);
      setVibeIntensity(0);
    },
    [audio]
  );

  const handleVibeIntensityChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>): void => {
      const t = parseFloat(e.target.value);
      setVibeIntensity(t);
      audio.applyVibe("CHILL", "AGGRESSIVE", t);
      // 內插過程中顯示「BLEND」狀態，避免 preset 標籤誤導
      setActivePreset(null);
      // 同步 UI gain slider：依 lerp 計算當前 gain
      const blendedGain =
        VIBE_PRESETS.CHILL.GAIN * (1 - t) + VIBE_PRESETS.AGGRESSIVE.GAIN * t;
      setGainSlider(blendedGain);
    },
    [audio]
  );

  // ─── Phase 5.2 — playTestSequence (4-Track Polyphony) ──────────────────
  // 多軌並行播放：每條 DAW track 寫入對應引擎 voice (track 0..3)，獨立 GATE/FREQ。
  // ⚠ 仍使用 setTimeout 序列化；Phase 5.3+ 將升級為 Web Audio ClockNode Lookahead。
  const setPlaybackClock = useCallback(
    (clock: {
      originAudioTime: number | null;
      bpm: number;
      active: boolean;
    }): void => {
      playbackClockRef.current = clock;
    },
    []
  );

  const playTestSequence = useCallback(
    (session: DAWSession): void => {
      scheduleSessionPlayback(
        audio,
        session,
        seqTimerIdsRef,
        setSequenceStatus,
        setPlaybackClock
      );
    },
    [audio, setPlaybackClock]
  );

  // ─── 主站 TransportBar → postMessage 音訊狀態回報 ─────────────────────
  const postAudioStatusToParent = useCallback((): void => {
    const parentOrigin = parentOriginRef.current;
    if (parentOrigin === null) return;

    const st = audio.status;
    const phase =
      st.phase === "audio_error"
        ? ("audio_error" as const)
        : st.phase;
    const clock = playbackClockRef.current;

    try {
      window.parent.postMessage(
        {
          type: "ENGINE_AUDIO_STATUS",
          phase,
          testToneActive: audio.testToneActive,
          ...(st.phase === "audio_error" ? { errorReason: st.reason } : {}),
          timestamp: Date.now(),
          telemetry: {
            resampleRatio: audio.telemetry.resampleRatio,
            bufferFillLevel: audio.telemetry.bufferFillLevel,
            available: audio.telemetry.available,
          },
          audioContextTime: audio.getAudioContextTime(),
          sequencePlaying: sequenceStatus.phase === "playing",
          playbackOriginAudioTime: clock.originAudioTime,
          playbackBpm: clock.bpm,
        },
        parentOrigin
      );
    } catch (err) {
      console.warn("[Engine] ENGINE_AUDIO_STATUS 發送失敗", err);
    }
  }, [audio.status, audio.testToneActive, audio.telemetry, audio.getAudioContextTime, sequenceStatus.phase]);

  useEffect(() => {
    postAudioStatusToParent();
  }, [postAudioStatusToParent]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      postAudioStatusToParent();
    }, 100);
    return () => window.clearInterval(interval);
  }, [postAudioStatusToParent]);

  // ─── 主站 AI Prompt / Transport 控制指令 ───────────────────────────────
  useEffect(() => {
    const rawParentOrigin = process.env["NEXT_PUBLIC_PARENT_ORIGIN"];
    if (!rawParentOrigin) return;
    const expectedOrigin = rawParentOrigin.trim().replace(/\/$/, "");
    parentOriginRef.current = expectedOrigin;

    const handleParentCommand = (event: MessageEvent<unknown>): void => {
      const receivedOrigin = event.origin.trim().replace(/\/$/, "");
      if (receivedOrigin !== expectedOrigin) return;
      if (!isParentToEngineCommandMessage(event.data)) return;

      switch (event.data.type) {
        case "ENGINE_AUDIO_RESUME":
          void audio.resumeAudioEngine();
          break;
        case "TRANSPORT_ENGAGE":
          void (async (): Promise<void> => {
            await audio.resumeAudioEngine();
            await audio.startAudioEngine();
          })();
          break;
        case "TRANSPORT_PLAY":
          void audio.resumeAudioEngine().then(() => {
            if (latestSession !== null) {
              playTestSequence(latestSession);
            } else {
              audio.playTestTone();
            }
          });
          break;
        case "TRANSPORT_PAUSE":
          for (const id of seqTimerIdsRef.current) clearTimeout(id);
          seqTimerIdsRef.current = [];
          audio.panicAllTracks();
          audio.stopTestTone();
          setSequenceStatus({ phase: "idle" });
          setPlaybackClock({
            originAudioTime: null,
            bpm: playbackClockRef.current.bpm,
            active: false,
          });
          break;
        case "TRANSPORT_STOP":
          audio.stopTestTone();
          void audio.stopAudioEngine();
          break;
        case "APPLY_DAW_SESSION": {
          const safe = clampDAWSession(event.data.session);
          logReceivedSession(safe);
          void ingestAndPlayDawSession({
            audio,
            session: safe,
            autoPlay: event.data.autoPlay !== false,
            seqTimerIdsRef,
            setSequenceStatus,
            setLatestSession,
            setPendingPlaySession,
            setPlaybackClock,
          });
          break;
        }
        case "LOAD_INSTRUMENT": {
          console.log(
            "[WASM-CORE] LOAD_INSTRUMENT",
            "| type:",
            event.data.itemType,
            "| name:",
            event.data.name
          );
          break;
        }
        default: {
          const _exhaustive: never = event.data;
          void _exhaustive;
        }
      }
    };

    window.addEventListener("message", handleParentCommand);
    return (): void => {
      window.removeEventListener("message", handleParentCommand);
    };
  }, [audio, playTestSequence, latestSession, setPlaybackClock]);

  useEffect(() => {
    if (pendingPlaySession === null || !audio.semanticReady) return;
    void (async (): Promise<void> => {
      await audio.resumeAudioEngine();
      scheduleSessionPlayback(
        audio,
        pendingPlaySession,
        seqTimerIdsRef,
        setSequenceStatus,
        setPlaybackClock
      );
      setPendingPlaySession(null);
    })();
  }, [pendingPlaySession, audio.semanticReady, audio]);

  // ─── Phase 4 / 5.1 — Compile handler ──────────────────────────────────
  // 跨 origin POST → DAWSession；收到後渲染日誌，不立即寫 SAB。
  // 使用者按下「PLAY SEQUENCE」才觸發 playTestSequence。
  const handleCompile = useCallback(async (): Promise<void> => {
    const prompt = compilerPrompt.trim();
    if (prompt.length === 0) {
      setCompileStatus({ phase: "error", message: "Prompt 為空" });
      return;
    }
    if (!audio.semanticReady) {
      setCompileStatus({ phase: "error", message: "音訊引擎未就緒（需先 Engage）" });
      return;
    }

    setCompileStatus({ phase: "compiling" });

    const parentOrigin = process.env["NEXT_PUBLIC_PARENT_ORIGIN"];
    if (!parentOrigin || parentOrigin.length === 0) {
      setCompileStatus({ phase: "error", message: "NEXT_PUBLIC_PARENT_ORIGIN 未設定" });
      return;
    }
    const apiUrl = `${parentOrigin.replace(/\/$/, "")}/api/compiler`;

    try {
      const response = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        body: JSON.stringify({ userPrompt: prompt }),
      });

      if (!response.ok) {
        const errBody = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error ?? `HTTP ${response.status} ${response.statusText}`);
      }

      const data = (await response.json()) as {
        success?: boolean;
        data?: DAWSession;
        meta?: {
          engine?: "gemini" | "gpt-4o" | "mock";
          fallbackReason?: string;
        };
        error?: string;
      };

      if (data.success !== true || data.data === undefined) {
        throw new Error(data.error ?? "API 回應缺少 data 欄位");
      }

      const session = data.data;
      const engine = data.meta?.engine ?? "gemini";
      const fallbackReason = data.meta?.fallbackReason;

      // 儲存最新 session 供「PLAY SEQUENCE」使用
      setLatestSession(session);

      // 追加日誌（不寫 SAB；由使用者主動播放）
      setCompileLog((prev) => {
        const next: CompileLog = {
          timestamp: Date.now(),
          prompt,
          session,
          engine,
          ...(fallbackReason !== undefined && fallbackReason.length > 0
            ? { fallbackReason }
            : {}),
        };
        return [next, ...prev].slice(0, COMPILE_LOG_LIMIT);
      });

      setCompileStatus({ phase: "idle" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[Compiler] 編譯失敗:", err);
      setCompileStatus({ phase: "error", message });
    }
  }, [audio, compilerPrompt]);

  // ─── Phase 6 — 雲端高清渲染 (WAV 導出) ───────────────────────────────────
  // POST latestSession → http://localhost:8000/api/render → Blob → 觸發下載
  const handleCloudRender = useCallback(async (): Promise<void> => {
    if (latestSession === null) return;

    setCloudRenderStatus({ phase: "rendering" });

    try {
      const response = await fetch("http://localhost:8000/api/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // COEP credentialless 環境下 credentials 須 omit
        credentials: "omit",
        body: JSON.stringify(latestSession),
      });

      if (!response.ok) {
        let errMsg = `HTTP ${response.status} ${response.statusText}`;
        try {
          const errJson = (await response.json()) as { error?: string };
          if (errJson.error) errMsg = errJson.error;
        } catch {
          // ignore JSON parse error
        }
        throw new Error(errMsg);
      }

      // 接收音訊 Blob
      const blob = await response.blob();

      // 觸發瀏覽器自動下載（不開新分頁）
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "semantic_master.wav";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      // 釋放 Object URL（已觸發 download，可立即 revoke）
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      setCloudRenderStatus({ phase: "done" });
      setTimeout(() => setCloudRenderStatus({ phase: "idle" }), 3000);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[CloudRender] 渲染失敗:", err);
      setCloudRenderStatus({ phase: "error", message });
    }
  }, [latestSession]);

  useEffect(() => {
    // ── 防衛性啟動檢查 ──────────────────────────────────────────────────────
    // 正常情況下 effect 啟動時 heartbeatRef 必須為 null，sabInitRef 必須為 false。
    // 若非如此，代表 Fast Refresh / HMR 下 cleanup 未完整執行，強制修正。
    if (heartbeatRef.current !== null) {
      console.warn("[Engine] ⚠️ effect 啟動時偵測到殘留心跳計時器，強制清除");
      clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
    if (sabInitRef.current) {
      console.warn("[Engine] ⚠️ sabInitRef 殘留 true，強制重置");
      sabInitRef.current = false;
    }

    // ── 前置隔離驗證 ──────────────────────────────────────────────────────
    try {
      ensureIsolation();
    } catch (err) {
      const diagnostics =
        err instanceof IsolationError ? err.diagnostics : getIsolationDiagnostics();
      const message = err instanceof Error ? err.message : String(err);
      console.error("[Engine] isolation failed", err);
      setStatus({ phase: "isolation_failed", error: message, diagnostics });
      return;
    }

    const rawParentOrigin = process.env["NEXT_PUBLIC_PARENT_ORIGIN"];
    if (!rawParentOrigin) {
      const msg = "NEXT_PUBLIC_PARENT_ORIGIN is not set; refusing to accept any handshake.";
      console.error("[Engine]", msg);
      setStatus({ phase: "missing_env", error: msg });
      return;
    }
    // .trim() 防禦 .env.local 行尾隱形空白或 CRLF；.replace 防禦尾斜線
    const expectedOrigin = rawParentOrigin.trim().replace(/\/$/, "");

    // ── Step 2: 先掛 INIT_CHANNEL 監聽器，才啟動心跳 ───────────────────
    // 絕對不能反過來：若先發 ENGINE_MOUNTED，主站可能在監聽器就緒前就回 INIT_CHANNEL。
    const handleMessage = (event: MessageEvent<unknown>): void => {
      // 診斷：印出所有收到的訊息（含 origin + data + ports 數量）
      // event.ports.length 是確認 MessagePort 是否成功透過 Transferable 傳入的關鍵指標
      console.log(
        "[Engine] 收到 window message | origin:", event.origin,
        "| type:", (event.data as { type?: unknown } | null)?.type,
        "| event.ports.length:", event.ports.length,
        "| data:", event.data
      );

      const result = receiveHandshake(event, { expectedOrigin });
      if (!result.ok) {
        console.warn(
          "[Engine] INIT_CHANNEL 驗證失敗 →", result.reason,
          "\n  event.origin:", event.origin,
          "\n  expectedOrigin:", expectedOrigin,
          "\n  crossOriginIsolated:", self.crossOriginIsolated
        );
        return;
      }

      // sabInitRef 防止 INIT_CHANNEL 被重複處理（例如主站心跳重傳）
      if (sabInitRef.current) {
        console.warn("[Engine] 重複收到 INIT_CHANNEL，略過（sabInitRef 已鎖）");
        return;
      }
      sabInitRef.current = true;

      // 收到 INIT_CHANNEL → 立刻停止心跳
      if (heartbeatRef.current !== null) {
        clearInterval(heartbeatRef.current);
        heartbeatRef.current = null;
        console.log("[Engine] INIT_CHANNEL 接收成功 → 心跳已停止");
      }

      try {
        const { port } = result.payload;
        controlPortRef.current = port;

        // ── IoC 核心：引擎端自行建立 SharedArrayBuffer ──────────────────
        // SAB 在此（localhost:3001）同源環境建立，無任何跨域傳遞。
        // 這是繞過 Chrome Spectre 安全限制的唯一合法路徑：
        //   同域建立 → Worker 使用 Atomics.wait → 主站用 port1 發 WAKEUP
        //   Worker 收 WAKEUP → 內部 Atomics.notify 驅動 thermal-safe 迴圈
        let sab: SharedArrayBuffer;
        try {
          sab = new SharedArrayBuffer(SAB_BYTE_LENGTH);
          console.log(
            "[Engine] ✅ SAB 建立成功（同域 IoC）",
            "| byteLength:", sab.byteLength,
            "| crossOriginIsolated:", self.crossOriginIsolated
          );
        } catch (sabErr) {
          const msg = sabErr instanceof Error ? sabErr.message : String(sabErr);
          console.error("[Engine] ❌ SAB 建立失敗（crossOriginIsolated 可能為 false）", sabErr);
          setStatus({ phase: "error", error: `SAB creation failed: ${msg}` });
          return;
        }

        const worker = spawnThermalSafeWorker({ sab, controlPort: port });

        worker.onerror = (errEvent: ErrorEvent): void => {
          console.error("[Engine] worker error", errEvent);
          setStatus({ phase: "error", error: `worker error: ${errEvent.message}` });
        };

        worker.onmessageerror = (): void => {
          console.error("[Engine] worker message deserialisation failed");
        };

        workerRef.current = worker;
        setStatus({ phase: "running" });

        // INIT_CHANNEL 只有一個；成功後移除監聽器節省開銷
        window.removeEventListener("message", handleMessage);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[Engine] failed to start worker", err);
        setStatus({ phase: "error", error: msg });
      }
    };

    console.log(
      "[Engine] 監聽器已註冊 | expectedOrigin:", expectedOrigin,
      "| crossOriginIsolated:", self.crossOriginIsolated
    );
    window.addEventListener("message", handleMessage);
    setStatus({ phase: "awaiting_handshake" });

    // ── Step 1: 心跳式 ENGINE_MOUNTED ────────────────────────────────────
    // 先立即發一次（最快路徑），再每 500ms 補發（容錯路徑）。
    // 主站的 channelRef guard 確保即使收到多次也只建立一個 channel。
    const sendHeartbeat = (): void => {
      console.log("[Engine] 發送 ENGINE_MOUNTED →", expectedOrigin);
      try {
        window.parent.postMessage({ type: "ENGINE_MOUNTED" }, expectedOrigin);
      } catch (err) {
        console.error("[Engine] ENGINE_MOUNTED 發送失敗", err);
      }
    };

    sendHeartbeat(); // 立即投遞第一次
    heartbeatRef.current = setInterval(sendHeartbeat, 500);

    // ── Cleanup（unmount 或 Strict Mode 重執行時觸發）────────────────────
    return (): void => {
      window.removeEventListener("message", handleMessage);

      if (heartbeatRef.current !== null) {
        clearInterval(heartbeatRef.current);
        heartbeatRef.current = null;
      }

      // 重置邏輯鎖，讓 Strict Mode 的 mount2 能完整走一遍握手流程
      sabInitRef.current = false;

      const worker = workerRef.current;
      if (worker !== null) {
        try {
          worker.postMessage({ type: "SHUTDOWN" });
        } catch {
          /* ignore */
        }
        worker.terminate();
        workerRef.current = null;
      }

      const port = controlPortRef.current;
      if (port !== null) {
        port.onmessage = null;
        try {
          port.close();
        } catch {
          /* port may already be closed */
        }
        controlPortRef.current = null;
      }
    };
  }, []);

  // ── Phase 2.1 UI 派生狀態 ────────────────────────────────────────────────
  const audioPhase = audio.status.phase;
  // Phase 4.5：手動控件 disabled 狀態 = bridge 未就緒 OR AI 持有 mutex
  // 例外：GATE 按鈕 (PLAY NOTE) 不受 mutex 限制，僅檢查 semanticReady
  const manualDisabled = !audio.semanticReady || audio.isAiOwned;
  const audioPlaying = audioPhase === "audio_playing";
  const audioReady = audioPhase === "wasm_ready";
  const audioStarting = audioPhase === "audio_starting";

  return (
    <main
      style={{
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        padding: "1.5rem",
        lineHeight: 1.5,
      }}
    >
      <h1 style={{ fontSize: "1rem", margin: 0 }}>Semantic Audio Engine — Iframe</h1>
      <p style={{ fontSize: "0.85rem", opacity: 0.7, marginTop: "0.25rem" }}>
        cross-origin isolated DSP boundary · IoC SAB · Phase 2.1 WASM
      </p>

      {/* ── Phase 1 Handshake 狀態 ───────────────────────────────────── */}
      <section style={{ marginTop: "1rem" }}>
        <h2 style={{ fontSize: "0.85rem", margin: "0 0 0.25rem 0", opacity: 0.7 }}>
          Phase 1 · Handshake
        </h2>
        <pre
          style={{
            margin: 0,
            padding: "0.75rem",
            background: "#0b0b0b",
            color: "#7CFC00",
            borderRadius: 4,
            fontSize: "0.8rem",
            whiteSpace: "pre-wrap",
          }}
        >
          {JSON.stringify(status, null, 2)}
        </pre>
      </section>

      {/* ── Phase 2.1 Audio Engine 狀態 ──────────────────────────────── */}
      <section style={{ marginTop: "1rem" }}>
        <h2 style={{ fontSize: "0.85rem", margin: "0 0 0.25rem 0", opacity: 0.7 }}>
          Phase 2.1 · Audio Engine
        </h2>
        <pre
          style={{
            margin: 0,
            padding: "0.75rem",
            background: "#0b0b0b",
            color: "#80D0FF",
            borderRadius: 4,
            fontSize: "0.8rem",
            whiteSpace: "pre-wrap",
          }}
        >
          {JSON.stringify(audio.status, null, 2)}
        </pre>

        <div style={{ marginTop: "0.75rem", display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {/* 互動閘門：audio_context 建立必須由 User Gesture 觸發 */}
          {!audioPlaying && (
            <button
              type="button"
              onClick={handleStartAudio}
              disabled={!audioReady && !audioStarting}
              style={{
                padding: "0.5rem 1rem",
                background: audioReady ? "#7CFC00" : "#333",
                color: "#000",
                border: "none",
                borderRadius: 4,
                fontFamily: "inherit",
                fontSize: "0.85rem",
                cursor: audioReady ? "pointer" : "not-allowed",
              }}
            >
              {audioStarting ? "啟動中..." : "▶ Engage Audio Engine"}
            </button>
          )}

          {audioPlaying && (
            <>
              <button
                type="button"
                onClick={handleStopAudio}
                style={{
                  padding: "0.5rem 1rem",
                  background: "#FF6060",
                  color: "#000",
                  border: "none",
                  borderRadius: 4,
                  fontFamily: "inherit",
                  fontSize: "0.85rem",
                  cursor: "pointer",
                }}
              >
                ■ Stop
              </button>
              {!audio.testToneActive ? (
                <button
                  type="button"
                  onClick={audio.playTestTone}
                  style={{
                    padding: "0.5rem 1rem",
                    background: "#80D0FF",
                    color: "#000",
                    border: "none",
                    borderRadius: 4,
                    fontFamily: "inherit",
                    fontSize: "0.85rem",
                    cursor: "pointer",
                  }}
                >
                  ♪ Test Tone (440Hz)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={audio.stopTestTone}
                  style={{
                    padding: "0.5rem 1rem",
                    background: "#FFB060",
                    color: "#000",
                    border: "none",
                    borderRadius: 4,
                    fontFamily: "inherit",
                    fontSize: "0.85rem",
                    cursor: "pointer",
                  }}
                >
                  ♪ Mute Test Tone
                </button>
              )}
            </>
          )}
        </div>

        {audioPlaying && audio.semanticReady && (
          <div
            style={{
              marginTop: "0.75rem",
              display: "flex",
              alignItems: "center",
              gap: "0.65rem",
              flexWrap: "wrap",
            }}
          >
            <style>
              {`@keyframes saeMidiDeniedPulse {
                0%, 100% { opacity: 1; box-shadow: 0 0 12px #d4a000; }
                50% { opacity: 0.35; box-shadow: none; }
              }`}
            </style>
            <span style={{ fontSize: "0.8rem", opacity: 0.8 }}>Phase 4.5 · Web MIDI</span>
            <div
              title={`MIDI 狀態：${audio.midiAccessState}`}
              style={{
                width: 14,
                height: 14,
                borderRadius: "50%",
                border: "1px solid #333",
                background:
                  audio.midiAccessState === "granted"
                    ? "#2ecc40"
                    : audio.midiAccessState === "denied"
                      ? "#d4a000"
                      : "#555",
                animation:
                  audio.midiAccessState === "denied"
                    ? "saeMidiDeniedPulse 0.85s ease-in-out infinite"
                    : undefined,
              }}
            />
            <button
              type="button"
              onClick={(): void => {
                void audio.requestWebMidi();
              }}
              style={{
                padding: "0.35rem 0.75rem",
                background: "#2c3e50",
                color: "#ecf0f1",
                border: "1px solid #34495e",
                borderRadius: 4,
                fontFamily: "inherit",
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              啟用 MIDI（需權限）
            </button>
            <button
              type="button"
              onClick={audio.midiPanic}
              style={{
                padding: "0.35rem 0.75rem",
                background: "#7f1d1d",
                color: "#fecaca",
                border: "1px solid #991b1b",
                borderRadius: 4,
                fontFamily: "inherit",
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              MIDI Panic / Reset Gate
            </button>
            <span style={{ fontSize: "0.65rem", opacity: 0.45 }}>
              灰=未連線或等待 · 綠=已授權且裝置 connected · 黃閃=拒絕/不安全情境
            </span>
          </div>
        )}

        {audioPlaying && (
          <div style={{ marginTop: "0.75rem" }}>
            <label style={{ fontSize: "0.8rem", opacity: 0.8 }}>
              Target Gain: <strong>{gainSlider.toFixed(3)}</strong>
              <span style={{ opacity: 0.5, marginLeft: "0.5rem" }}>
                ({gainSlider === 0 ? "−∞" : (20 * Math.log10(gainSlider)).toFixed(2)} dB)
              </span>
            </label>
            <input
              type="range"
              min={0}
              max={2.0}
              step={0.001}
              value={gainSlider}
              onChange={handleGainChange}
              disabled={manualDisabled}
              style={{
                width: "100%",
                marginTop: "0.25rem",
                cursor: manualDisabled ? "not-allowed" : "pointer",
                opacity: manualDisabled ? 0.4 : 1,
              }}
            />
            <p style={{ fontSize: "0.7rem", opacity: 0.5, margin: "0.25rem 0 0 0" }}>
              ※ 即使滑桿超過 1.0，WASM 內 soft-saturate + hard-ceiling 會強制鎖在 ±0.999（紅線 #2 強制 AGC）
              {audio.isAiOwned && (
                <span style={{ color: "#FFB060", marginLeft: "0.4rem" }}>
                  · 🔒 OWNER_AI 鎖定中，滑桿暫時失效
                </span>
              )}
            </p>
          </div>
        )}
      </section>

      {/* ─────────────────────────────────────────────────────────────────── */}
      {/* ── Phase 4 · Silicon Demiurge Generative Compiler ───────────────── */}
      {/* ─────────────────────────────────────────────────────────────────── */}
      {audioPlaying && (
        <section style={{ marginTop: "1.5rem" }}>
          <h2 style={{ fontSize: "0.9rem", margin: "0 0 0.5rem 0", color: "#FFD080" }}>
            Phase 4 · Generative Compiler
            <span style={{ opacity: 0.55, marginLeft: "0.5rem", fontSize: "0.7rem", fontWeight: "normal" }}>
              （矽基造物主 · Silicon Demiurge · 5-D Latent Space）
            </span>
          </h2>

          {/* ── 文字 prompt + Compile 按鈕 ─────────────────────────────── */}
          <div
            style={{
              padding: "0.75rem",
              background: "#0b0b0b",
              border: "1px solid #2a2a2a",
              borderRadius: 4,
            }}
          >
            <textarea
              value={compilerPrompt}
              onChange={(e) => setCompilerPrompt(e.target.value)}
              placeholder='describe a sound — e.g. "underwater muffled 1980s synth", "aggressive metal lead", "dreamy floating pad"'
              disabled={compileStatus.phase === "compiling"}
              rows={2}
              maxLength={500}
              style={{
                width: "100%",
                padding: "0.5rem",
                background: "#000",
                color: "#FFD080",
                border: "1px solid #333",
                borderRadius: 3,
                fontFamily:
                  'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
                fontSize: "0.85rem",
                resize: "vertical",
                outline: "none",
              }}
              onKeyDown={(e) => {
                // Cmd/Ctrl+Enter 快捷鍵編譯
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleCompile();
                }
              }}
            />
            <div
              style={{
                marginTop: "0.5rem",
                display: "flex",
                gap: "0.5rem",
                alignItems: "center",
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                onClick={() => void handleCompile()}
                disabled={
                  compileStatus.phase === "compiling" ||
                  compilerPrompt.trim().length === 0 ||
                  !audio.semanticReady
                }
                style={{
                  padding: "0.5rem 1.2rem",
                  background:
                    compileStatus.phase === "compiling"
                      ? "#444"
                      : audio.semanticReady && compilerPrompt.trim().length > 0
                      ? "#FFD080"
                      : "#222",
                  color:
                    audio.semanticReady && compilerPrompt.trim().length > 0
                      ? "#000"
                      : "#666",
                  border: "1px solid #FFD080",
                  borderRadius: 4,
                  fontFamily: "inherit",
                  fontSize: "0.85rem",
                  fontWeight: 600,
                  cursor:
                    compileStatus.phase === "compiling"
                      ? "wait"
                      : audio.semanticReady && compilerPrompt.trim().length > 0
                      ? "pointer"
                      : "not-allowed",
                }}
              >
                {compileStatus.phase === "compiling" ? "▶ COMPILING..." : "▶ COMPILE AUDIO"}
              </button>
              <span style={{ fontSize: "0.7rem", opacity: 0.5 }}>
                ⌘/Ctrl+Enter 快捷
              </span>
              {compileStatus.phase === "error" && (
                <span
                  style={{
                    fontSize: "0.75rem",
                    color: "#FF6060",
                    fontFamily: "ui-monospace, monospace",
                  }}
                >
                  ✗ {compileStatus.message}
                </span>
              )}
            </div>
          </div>

          {/* ── PLAY SEQUENCE 按鈕 ─────────────────────────────────────── */}
          {latestSession !== null && (
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginTop: "0.5rem", flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => playTestSequence(latestSession)}
                disabled={sequenceStatus.phase === "playing" || !audio.semanticReady}
                style={{
                  padding: "0.45rem 1.1rem",
                  background:
                    sequenceStatus.phase === "playing"
                      ? "#333"
                      : sequenceStatus.phase === "done"
                      ? "#1a3a1a"
                      : "#FF4500",
                  color:
                    sequenceStatus.phase === "playing" ? "#666" : "#fff",
                  border: `1px solid ${sequenceStatus.phase === "playing" ? "#444" : "#FF4500"}`,
                  borderRadius: 0,
                  fontFamily: "monospace",
                  fontSize: "0.82rem",
                  fontWeight: 700,
                  cursor: sequenceStatus.phase === "playing" ? "wait" : "pointer",
                  letterSpacing: "0.05em",
                }}
              >
                {sequenceStatus.phase === "playing"
                  ? `▶▶ PLAYING (${(sequenceStatus as { phase: "playing"; trackName: string; totalNotes: number }).trackName})...`
                  : sequenceStatus.phase === "done"
                  ? "✓ SEQUENCE DONE"
                  : "▶ PLAY SEQUENCE"}
              </button>
              <span style={{ fontSize: "0.68rem", opacity: 0.45, fontFamily: "monospace" }}>
                BPM {latestSession.bpm} · {latestSession.tracks.length} track(s) · playing track[0]
              </span>
              <button
                type="button"
                onClick={() => {
                  for (const id of seqTimerIdsRef.current) clearTimeout(id);
                  seqTimerIdsRef.current = [];
                  audio.panicAllTracks();
                  setSequenceStatus({ phase: "idle" });
                }}
                style={{
                  padding: "0.3rem 0.6rem",
                  background: "#111",
                  color: "#ff6060",
                  border: "1px solid #440000",
                  borderRadius: 0,
                  fontFamily: "monospace",
                  fontSize: "0.72rem",
                  cursor: "pointer",
                }}
              >
                ■ STOP
              </button>
            </div>
          )}

          {/* ── 編譯日誌（terminal style，monospace 灰字）──────────────── */}
          {compileLog.length > 0 && (
            <pre
              style={{
                margin: "0.5rem 0 0 0",
                padding: "0.75rem",
                background: "#080808",
                border: "1px solid #1a1a1a",
                borderRadius: 0,
                fontSize: "0.72rem",
                fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
                color: "#888",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                maxHeight: "280px",
                overflowY: "auto",
                lineHeight: 1.6,
              }}
            >
              {compileLog
                .map((entry) => {
                  const ts = new Date(entry.timestamp)
                    .toISOString()
                    .replace("T", " ")
                    .replace(/\..+$/, "");
                  const s = entry.session;
                  const engineTag = entry.engine.toUpperCase();
                  const degraded =
                    entry.fallbackReason !== undefined &&
                    entry.fallbackReason.length > 0
                      ? ` DEGRADED(${entry.fallbackReason})`
                      : "";
                  const trackSummary = s.tracks
                    .map((t, i) =>
                      `    [${i}] ${t.name.padEnd(20)} notes=${String(t.notes.length).padStart(2)} gain=${t.synthParams.gain.toFixed(2)} cutoff=${t.synthParams.cutoff.toFixed(2)} rel=${t.synthParams.releaseMs.toFixed(0)}ms`
                    )
                    .join("\n");
                  return [
                    `[${ts}] [${engineTag}]${degraded} $ compile "${entry.prompt}"`,
                    `  bpm=${s.bpm.toFixed(0)} | tracks=${s.tracks.length}`,
                    trackSummary,
                    `  rationale: ${s.rationale}`,
                    "",
                  ].join("\n");
                })
                .join("")}
            </pre>
          )}

          <p style={{ fontSize: "0.7rem", opacity: 0.35, margin: "0.4rem 0 0 0", fontFamily: "ui-monospace, monospace" }}>
            // POST {process.env["NEXT_PUBLIC_PARENT_ORIGIN"] ?? "<NEXT_PUBLIC_PARENT_ORIGIN>"}/api/compiler
            <br />
            // 無 GEMINI_API_KEY → deterministic mock DAWSession（2 軌 × 16 拍 × BPM 75）
            <br />
            // playTestSequence：setTimeout 序列化 — Phase 5.2 升級為 Lookahead Scheduling
          </p>
        </section>
      )}

      {/* ── Phase 6 — 音樂人直覺網格 + 雲端高清渲染 ──────────────────────── */}
      {latestSession !== null && (
        <section style={{ marginTop: "1.25rem" }}>
          <h2 style={{
            fontSize: "0.85rem",
            margin: "0 0 0.75rem 0",
            opacity: 0.7,
            letterSpacing: "0.1em",
            fontFamily: "monospace",
          }}>
            PIANO ROLL · {latestSession.tracks.length} TRACK(S) · {latestSession.bpm.toFixed(0)} BPM
          </h2>

          {/* ── ☁️ 雲端高清渲染按鈕 ────────────────────────────────────── */}
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.85rem", flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={cloudRenderStatus.phase === "rendering"}
              onClick={() => void handleCloudRender()}
              style={{
                padding: "0.5rem 1.2rem",
                background: cloudRenderStatus.phase === "rendering"
                  ? "#222"
                  : cloudRenderStatus.phase === "done"
                  ? "#0a2a0a"
                  : cloudRenderStatus.phase === "error"
                  ? "#2a0a0a"
                  : "#1a1a2a",
                color: cloudRenderStatus.phase === "rendering"
                  ? "#555"
                  : cloudRenderStatus.phase === "done"
                  ? "#5dfc5d"
                  : cloudRenderStatus.phase === "error"
                  ? "#fc5d5d"
                  : "#99ccff",
                border: `1px solid ${
                  cloudRenderStatus.phase === "rendering" ? "#333"
                  : cloudRenderStatus.phase === "done" ? "#1a5a1a"
                  : cloudRenderStatus.phase === "error" ? "#5a1a1a"
                  : "#334466"
                }`,
                borderRadius: 0,
                fontFamily: "monospace",
                fontSize: "0.85rem",
                fontWeight: 700,
                cursor: cloudRenderStatus.phase === "rendering" ? "wait" : "pointer",
                letterSpacing: "0.05em",
              }}
            >
              {cloudRenderStatus.phase === "rendering"
                ? "⏳ 雲端渲染中..."
                : cloudRenderStatus.phase === "done"
                ? "✓ WAV 已下載"
                : cloudRenderStatus.phase === "error"
                ? "✗ 渲染失敗"
                : "☁️ 雲端高清渲染 (導出 WAV)"}
            </button>

            <span style={{ fontSize: "0.68rem", opacity: 0.4, fontFamily: "monospace" }}>
              → localhost:8000/api/render · DawDreamer + VST3
            </span>

            {cloudRenderStatus.phase === "error" && (
              <span style={{
                fontSize: "0.72rem",
                color: "#fc5d5d",
                fontFamily: "monospace",
                flexBasis: "100%",
                marginTop: "0.2rem",
              }}>
                ✗ {(cloudRenderStatus as { phase: "error"; message: string }).message}
                <span style={{ opacity: 0.5, marginLeft: "0.75rem" }}>
                  （請確認 uvicorn main:app --port 8000 已啟動）
                </span>
              </span>
            )}
          </div>

          {/* ── Per-Track Piano Roll Canvas ──────────────────────────────── */}
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            {latestSession.tracks.map((track, idx) => {
              // 總拍數：取所有音符結尾的最大值，再無條件進位到最近的 4 拍邊界
              const maxEndBeat = track.notes.reduce(
                (acc, n) => Math.max(acc, n.startBeat + n.durationBeats),
                0
              );
              const totalBeats = Math.max(16, Math.ceil(maxEndBeat / 4) * 4);

              return (
                <div key={idx}>
                  {/* 軌道標籤列 */}
                  <div style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    marginBottom: "0.2rem",
                  }}>
                    <span style={{
                      display: "inline-block",
                      width: 8,
                      height: 8,
                      background: "#FF4500",
                      flexShrink: 0,
                    }} />
                    <span style={{ fontSize: "0.72rem", fontFamily: "monospace", opacity: 0.75 }}>
                      [{idx}] {track.name}
                    </span>
                    <span style={{ fontSize: "0.65rem", opacity: 0.4, fontFamily: "monospace" }}>
                      {track.notes.length} notes ·
                      gain={track.synthParams.gain.toFixed(2)} ·
                      cutoff={track.synthParams.cutoff.toFixed(2)} ·
                      {track.synthParams.filterMode > 0.5 ? " HPF" : " LPF"} ·
                      rel={track.synthParams.releaseMs.toFixed(0)}ms
                    </span>
                  </div>

                  {/* Canvas 本體（橫向可捲動容器） */}
                  <div style={{ overflowX: "auto" }}>
                    <PianoRollCanvas
                      track={track}
                      totalBeats={totalBeats}
                      pixelsPerBeat={28}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <p style={{ fontSize: "0.65rem", opacity: 0.3, margin: "0.5rem 0 0 0", fontFamily: "monospace" }}>
            // Y 軸：高音在上（C2=36 底部 → C6=84 頂部） · 橘色矩形 = NoteEvent · 標籤 = 音名/MIDI 號
            <br />
            // 雲端渲染：需先 cd services/render-backend && uvicorn main:app --port 8000
          </p>
        </section>
      )}

      {/* ── Phase 4.5 — OWNER_AI Mutex 指示燈 + Release Lock 按鈕 ───────── */}
      {audioPlaying && audio.isAiOwned && (
        <section style={{ marginTop: "1rem" }}>
          <div
            style={{
              padding: "0.75rem",
              background: "linear-gradient(90deg, #2a1a08 0%, #1a1a08 100%)",
              border: "1px solid #FFB060",
              borderRadius: 4,
              display: "flex",
              alignItems: "center",
              gap: "0.75rem",
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                fontSize: "1.2rem",
                color: "#FFB060",
                animation: "pulse 1.5s ease-in-out infinite",
              }}
              aria-label="AI lock indicator"
            >
              🔒
            </span>
            <div style={{ flex: 1, minWidth: "200px" }}>
              <div style={{ fontSize: "0.85rem", color: "#FFD080", fontWeight: 600 }}>
                OWNER_AI MUTEX 鎖定中
              </div>
              <div
                style={{
                  fontSize: "0.7rem",
                  color: "#888",
                  fontFamily: "ui-monospace, monospace",
                  marginTop: "0.2rem",
                }}
              >
                // 矽基造物主持有 SAB PARAMETER 寫入權；所有手動控件已停用
                <br />
                // 僅 PLAY NOTE (Gate) 不受限制 — 演奏訊號獨立於音色控制
                <br />
                // SAB[CONTROL.OWNER_AI] = 1 (byte 36, Atomics int32)
              </div>
            </div>
            <button
              type="button"
              onClick={audio.releaseAiLock}
              style={{
                padding: "0.5rem 1rem",
                background: "#FFD080",
                color: "#000",
                border: "1px solid #FFB060",
                borderRadius: 4,
                fontFamily: "inherit",
                fontSize: "0.8rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              🔓 Release AI Lock
            </button>
          </div>
        </section>
      )}

      {/* ── Phase 2.3 PI Controller Telemetry 面板 ─────────────────────── */}
      {audioPlaying && (
        <section style={{ marginTop: "1rem" }}>
          <h2 style={{ fontSize: "0.85rem", margin: "0 0 0.25rem 0", opacity: 0.7 }}>
            Phase 2.3 · PI Controller Telemetry
          </h2>
          {!audio.telemetry.available ? (
            <pre
              style={{
                margin: 0,
                padding: "0.75rem",
                background: "#0b0b0b",
                color: "#888",
                borderRadius: 4,
                fontSize: "0.8rem",
              }}
            >
              等待 worklet 首次寫入 telemetry SAB...
            </pre>
          ) : (
            <div
              style={{
                padding: "0.75rem",
                background: "#0b0b0b",
                borderRadius: 4,
                fontSize: "0.8rem",
                display: "grid",
                gridTemplateColumns: "auto 1fr",
                rowGap: "0.4rem",
                columnGap: "0.75rem",
                color: "#FFD080",
              }}
            >
              <span style={{ opacity: 0.7 }}>Buffer Fill</span>
              <span>
                <strong>{audio.telemetry.bufferFillLevel}</strong>
                <span style={{ opacity: 0.5, marginLeft: "0.5rem" }}>
                  / 16384 (target = 8192,{" "}
                  {(audio.telemetry.bufferFillLevel - 8192).toString()} from mid)
                </span>
              </span>

              <span style={{ opacity: 0.7 }}>Resample Ratio</span>
              <span>
                <strong>{audio.telemetry.resampleRatio.toFixed(6)}</strong>
                <span style={{ opacity: 0.5, marginLeft: "0.5rem" }}>
                  ({((audio.telemetry.resampleRatio - 1.0) * 1e6).toFixed(2)} ppm
                  {audio.telemetry.resampleRatio === 1.001
                    ? " · clamped MAX"
                    : audio.telemetry.resampleRatio === 0.999
                    ? " · clamped MIN"
                    : ""}
                  )
                </span>
              </span>

              <span style={{ opacity: 0.7 }}>Health</span>
              <span>
                {Math.abs(audio.telemetry.bufferFillLevel - 8192) < 4096 ? (
                  <span style={{ color: "#7CFC00" }}>● Stable</span>
                ) : (
                  <span style={{ color: "#FF6060" }}>
                    ● Drift / Hard-Reset Imminent
                  </span>
                )}
              </span>
            </div>
          )}
          <p style={{ fontSize: "0.7rem", opacity: 0.5, margin: "0.25rem 0 0 0" }}>
            ※ Worklet 每 ~2.67ms (block) 經 Atomics.store 寫入 SAB；主 thread 每 100ms 輪詢
          </p>
        </section>
      )}

      {/* ── Phase 3 Semantic Space 面板 ─────────────────────────────────── */}
      {audioPlaying && (
        <section style={{ marginTop: "1rem" }}>
          <h2 style={{ fontSize: "0.85rem", margin: "0 0 0.25rem 0", opacity: 0.7 }}>
            Phase 3 · Semantic Space
            {!audio.semanticReady && (
              <span style={{ color: "#FFB060", marginLeft: "0.5rem", fontSize: "0.7rem" }}>
                ⚠ SAB 未啟用，bridge 不可用
              </span>
            )}
          </h2>

          <div
            style={{
              padding: "0.75rem",
              background: "#0b0b0b",
              borderRadius: 4,
              fontSize: "0.8rem",
              color: "#C0A0FF",
              opacity: audio.semanticReady ? 1 : 0.4,
            }}
          >
            {/* ── Vibe Preset 按鈕列 ──────────────────────────────────── */}
            <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
              <button
                type="button"
                onClick={() => handleSetPreset("CHILL")}
                disabled={manualDisabled}
                style={{
                  padding: "0.4rem 0.85rem",
                  background:
                    activePreset === "CHILL" ? "#80D0FF" : "#1a1a1a",
                  color: activePreset === "CHILL" ? "#000" : "#80D0FF",
                  border: "1px solid #80D0FF",
                  borderRadius: 4,
                  fontFamily: "inherit",
                  fontSize: "0.8rem",
                  cursor: manualDisabled ? "not-allowed" : "pointer",
                  opacity: manualDisabled ? 0.4 : 1,
                }}
              >
                Set Vibe: Chill
              </button>
              <button
                type="button"
                onClick={() => handleSetPreset("AGGRESSIVE")}
                disabled={manualDisabled}
                style={{
                  padding: "0.4rem 0.85rem",
                  background:
                    activePreset === "AGGRESSIVE" ? "#FF6060" : "#1a1a1a",
                  color: activePreset === "AGGRESSIVE" ? "#000" : "#FF6060",
                  border: "1px solid #FF6060",
                  borderRadius: 4,
                  fontFamily: "inherit",
                  fontSize: "0.8rem",
                  cursor: manualDisabled ? "not-allowed" : "pointer",
                  opacity: manualDisabled ? 0.4 : 1,
                }}
              >
                Set Vibe: Aggressive
              </button>
              {/* Phase 3.6: DREAMY 預設 (HPF + 長 release + 高 noise) */}
              <button
                type="button"
                onClick={() => handleSetPreset("DREAMY")}
                disabled={manualDisabled}
                style={{
                  padding: "0.4rem 0.85rem",
                  background:
                    activePreset === "DREAMY" ? "#C0A0FF" : "#1a1a1a",
                  color: activePreset === "DREAMY" ? "#000" : "#C0A0FF",
                  border: "1px solid #C0A0FF",
                  borderRadius: 4,
                  fontFamily: "inherit",
                  fontSize: "0.8rem",
                  cursor: manualDisabled ? "not-allowed" : "pointer",
                  opacity: manualDisabled ? 0.4 : 1,
                }}
              >
                Set Vibe: Dreamy ✨
              </button>
              <button
                type="button"
                onClick={() => handleSetPreset("DEFAULT")}
                disabled={manualDisabled}
                style={{
                  padding: "0.4rem 0.85rem",
                  background:
                    activePreset === "DEFAULT" ? "#7CFC00" : "#1a1a1a",
                  color: activePreset === "DEFAULT" ? "#000" : "#7CFC00",
                  border: "1px solid #7CFC00",
                  borderRadius: 4,
                  fontFamily: "inherit",
                  fontSize: "0.8rem",
                  cursor: manualDisabled ? "not-allowed" : "pointer",
                  opacity: manualDisabled ? 0.4 : 1,
                }}
              >
                Reset (DEFAULT)
              </button>
            </div>

            {/* ── 當前 vibe 座標 ──────────────────────────────────────── */}
            <div
              style={{
                fontSize: "0.75rem",
                opacity: 0.85,
                marginBottom: "0.75rem",
                display: "grid",
                gridTemplateColumns: "auto 1fr auto 1fr",
                rowGap: "0.25rem",
                columnGap: "0.5rem",
              }}
            >
              <span style={{ opacity: 0.6 }}>Active</span>
              <span>
                <strong>
                  {activePreset !== null
                    ? activePreset
                    : `BLEND (CHILL → AGGRESSIVE @ t=${vibeIntensity.toFixed(2)})`}
                </strong>
              </span>
              <span style={{ opacity: 0.6 }}>GAIN</span>
              <span>
                {(activePreset !== null
                  ? VIBE_PRESETS[activePreset].GAIN
                  : VIBE_PRESETS.CHILL.GAIN * (1 - vibeIntensity) +
                    VIBE_PRESETS.AGGRESSIVE.GAIN * vibeIntensity
                ).toFixed(3)}
              </span>
              <span style={{ opacity: 0.6 }}>CUTOFF</span>
              <span style={{ opacity: 0.5 }}>
                {(activePreset !== null
                  ? VIBE_PRESETS[activePreset].CUTOFF
                  : VIBE_PRESETS.CHILL.CUTOFF * (1 - vibeIntensity) +
                    VIBE_PRESETS.AGGRESSIVE.CUTOFF * vibeIntensity
                ).toFixed(3)}
                <span style={{ marginLeft: "0.4rem", fontSize: "0.7rem" }}>
                  (Phase 3.5 啟用)
                </span>
              </span>
            </div>

            {/* ── 內插滑桿：CHILL ↔ AGGRESSIVE ─────────────────────────── */}
            <label style={{ fontSize: "0.75rem", opacity: 0.85 }}>
              Intensity: <strong>{vibeIntensity.toFixed(3)}</strong>
              <span style={{ opacity: 0.5, marginLeft: "0.5rem" }}>
                (lerp: CHILL ⟷ AGGRESSIVE)
              </span>
            </label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={vibeIntensity}
              onChange={handleVibeIntensityChange}
              disabled={manualDisabled}
              style={{
                width: "100%",
                marginTop: "0.25rem",
                cursor: manualDisabled ? "not-allowed" : "pointer",
                opacity: manualDisabled ? 0.4 : 1,
              }}
            />
          </div>

          <p style={{ fontSize: "0.7rem", opacity: 0.5, margin: "0.4rem 0 0 0" }}>
            ※ 操作此面板會即時寫入 PARAM_GAIN (SAB index 16)。觀察上方 Buffer Fill 應保持穩定 ~8192，證明 SemanticBridge 不干擾 ASRC PI 控制器。
            <br />
            ※ 寫入是瞬時值，物理平滑由 C++ 一階 IIR 處理（無 Click / Zipper Noise）。
          </p>
        </section>
      )}

      {/* ── Phase 4.5 · QWERTY SIL + Virtual Keyboard ──────────────────── */}
      {audioPlaying && audio.semanticReady && (
        <section style={{ marginTop: "1.25rem" }}>
          <h2 style={{ fontSize: "0.85rem", margin: "0 0 0.75rem 0", opacity: 0.7, letterSpacing: "0.1em" }}>
            KEYBOARD · QWERTY SIL
          </h2>

          {/* ── 控制列 ──────────────────────────────────────────────────── */}
          <div style={{
            display: "flex",
            alignItems: "center",
            gap: "0.6rem",
            flexWrap: "wrap",
            marginBottom: "0.75rem",
          }}>
            {/* 八度顯示 */}
            <div style={{
              display: "flex",
              alignItems: "center",
              gap: "0.4rem",
              background: "#0e0e0e",
              border: "1px solid #333",
              padding: "0.3rem 0.6rem",
            }}>
              <span style={{ fontSize: "0.7rem", opacity: 0.5, fontFamily: "monospace" }}>OCT</span>
              <span style={{
                fontSize: "1.1rem",
                fontWeight: 700,
                fontFamily: "monospace",
                color: "#FF4500",
                minWidth: "1.2ch",
                textAlign: "center",
              }}>
                {audio.kbOctave}
              </span>
            </div>

            {/* Z / X 八度按鈕 */}
            {(["z", "x"] as const).map((k) => (
              <button
                key={k}
                type="button"
                style={{
                  padding: "0.3rem 0.65rem",
                  background: "#111",
                  color: "#EEEEEE",
                  border: "1px solid #444",
                  borderRadius: 0,
                  fontFamily: "monospace",
                  fontSize: "0.8rem",
                  cursor: "pointer",
                }}
                onClick={() => {
                  const e = new KeyboardEvent("keydown", { key: k, bubbles: true });
                  window.dispatchEvent(e);
                  const eu = new KeyboardEvent("keyup", { key: k, bubbles: true });
                  window.dispatchEvent(eu);
                }}
              >
                {k === "z" ? "Z ▼ Oct–" : "X ▲ Oct+"}
              </button>
            ))}

            {/* 鍵盤啟用切換 */}
            <button
              type="button"
              onClick={(): void => {
                if (audio.kbEnabled) { audio.disableKb(); }
                else { audio.enableKb(); }
              }}
              style={{
                padding: "0.3rem 0.75rem",
                background: audio.kbEnabled ? "#FF4500" : "#111",
                color: audio.kbEnabled ? "#000" : "#EEEEEE",
                border: `1px solid ${audio.kbEnabled ? "#FF4500" : "#555"}`,
                borderRadius: 0,
                fontFamily: "monospace",
                fontSize: "0.8rem",
                fontWeight: audio.kbEnabled ? 700 : 400,
                cursor: "pointer",
              }}
            >
              {audio.kbEnabled ? "⬛ KB ON" : "▷ 啟用鍵盤"}
            </button>

            {/* Panic */}
            <button
              type="button"
              onClick={audio.midiPanic}
              style={{
                padding: "0.3rem 0.65rem",
                background: "#1a0000",
                color: "#ff6060",
                border: "1px solid #550000",
                borderRadius: 0,
                fontFamily: "monospace",
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              PANIC
            </button>
          </div>

          {/* ── 虛擬鍵盤 ────────────────────────────────────────────────── */}
          <div style={{ overflowX: "auto", paddingBottom: "0.5rem" }}>
            <VirtualKeyboard
              baseNote={12 * (audio.kbOctave + 1)}
              activeNotes={audio.kbActiveNotes}
              onTrigger={audio.triggerNote}
              onRelease={audio.releaseNote}
            />
          </div>

          {/* ── 提示 ────────────────────────────────────────────────────── */}
          <p style={{ fontSize: "0.68rem", opacity: 0.4, margin: "0.5rem 0 0 0", fontFamily: "monospace" }}>
            A→C · W→C# · S→D · E→D# · D→E · F→F · T→F# · G→G · Y→G# · H→A · U→A# · J→B · K→C+1
            <br />
            Z＝八度下移 · X＝八度上移 · 離開視窗自動 Panic（防長音）
          </p>
        </section>
      )}
    </main>
  );
}
