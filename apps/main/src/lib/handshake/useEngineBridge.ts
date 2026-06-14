"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  HANDSHAKE_TIMEOUT_MS,
  isEngineAudioStatusMessage,
  isEngineMountedMessage,
  type EngineTelemetrySnapshot,
  type EngineToParentMessage,
  type ParentToEngineCommandMessage,
} from "@sae/dsp-protocol";
import { resumeParentAudioContext } from "@/lib/audio/parentAudioUnlock";

/**
 * useEngineBridge — 三向握手狀態機 (主站側)
 *
 * 【IoC 架構：主站降級為 Channel Broker】
 * 舊架構（死路）：Main 3000 → new SAB() → postMessage SAB → Engine 3001
 *   ❌ Chrome Spectre 安全機制：跨 origin SAB postMessage 被底層靜默阻斷
 * 新架構（IoC）：Main 3000 → postMessage port2 → Engine 3001 → new SAB()
 *   ✅ 主站只負責建立 MessageChannel，SAB 在引擎端同域建立
 *
 * 握手時序：
 *   1. iframe 載入 → 更新狀態為 iframe_loading
 *   2. 引擎 React 掛載完成 → 引擎發送 ENGINE_MOUNTED (心跳, 500ms)
 *   3. 本 hook 收到 ENGINE_MOUNTED → 建立 MessageChannel →
 *      透過 postMessage 將 port2 以 Transferable 移交（無 SAB）→ handshake_sent
 *   4. Worker 就緒後透過 port2→port1 回傳 ENGINE_READY → engine_ready
 *
 * 主站的 sendSignal 改為透過 port1.postMessage({ type: "WAKEUP" })：
 *   Worker 收到 WAKEUP 後在自身執行 Atomics.store/notify 驅動 thermal-safe 迴圈。
 *   （Phase 1 IoC：外部訊號 → 內部 Atomics，而非主站直接 Atomics.notify）
 *
 * React Strict Mode 防禦：
 *   - useEffect cleanup 同步清除 window listener + channelRef
 *   - Strict Mode mount2 重新掛上 window listener
 *   - channelRef guard 確保心跳多次 ENGINE_MOUNTED 只建立一個 channel
 */

export type BridgeStatus =
  | { phase: "idle" }
  | { phase: "iframe_loading" }
  | { phase: "engine_mounted" }
  | { phase: "handshake_sent" }
  | { phase: "engine_ready"; readyTimestamp: number }
  | { phase: "engine_error"; reason: string }
  | { phase: "handshake_timeout" };

export interface RemoteAudioSnapshot {
  readonly phase:
    | "idle"
    | "wasm_compiling"
    | "wasm_ready"
    | "audio_starting"
    | "audio_playing"
    | "audio_error";
  readonly testToneActive: boolean;
  readonly errorReason?: string;
  readonly telemetry: EngineTelemetrySnapshot;
  readonly audioContextTime: number | null;
  readonly sequencePlaying: boolean;
  readonly playbackOriginAudioTime: number | null;
  readonly playbackBpm: number;
}

const IDLE_TELEMETRY: EngineTelemetrySnapshot = {
  resampleRatio: 1.0,
  bufferFillLevel: 0,
  available: false,
};

export interface BridgeApi {
  readonly status: BridgeStatus;
  readonly lastHeartbeat: number | null;
  readonly audioStatus: AudioEngineStatusFromBridge;
  readonly testToneActive: boolean;
  readonly telemetry: EngineTelemetrySnapshot;
  readonly audioContextTime: number | null;
  readonly sequencePlaying: boolean;
  readonly playbackOriginAudioTime: number | null;
  readonly playbackBpm: number;
  readonly handleIframeLoad: () => void;
  readonly sendSignal: () => boolean;
  readonly sendToEngine: (message: ParentToEngineCommandMessage) => boolean;
  /** User Gesture 內同步解鎖主站 AudioContext（Autoplay 雙重保險） */
  readonly unlockParentAudioContext: () => void;
}

export type AudioEngineStatusFromBridge =
  | { phase: "idle" }
  | { phase: "wasm_compiling" }
  | { phase: "wasm_ready" }
  | { phase: "audio_starting" }
  | { phase: "audio_playing"; mode: "sab" | "postmessage" }
  | { phase: "audio_error"; reason: string };

function remoteSnapshotToStatus(
  snap: RemoteAudioSnapshot
): AudioEngineStatusFromBridge {
  switch (snap.phase) {
    case "wasm_compiling":
      return { phase: "wasm_compiling" };
    case "wasm_ready":
      return { phase: "wasm_ready" };
    case "audio_starting":
      return { phase: "audio_starting" };
    case "audio_playing":
      return { phase: "audio_playing", mode: "sab" };
    case "audio_error":
      return {
        phase: "audio_error",
        reason: snap.errorReason ?? "engine audio error",
      };
    default:
      return { phase: "idle" };
  }
}

export function useEngineBridge(args: {
  readonly iframeRef: React.RefObject<HTMLIFrameElement | null>;
  readonly engineOrigin: string;
}): BridgeApi {
  const [status, setStatus] = useState<BridgeStatus>({ phase: "idle" });
  const [lastHeartbeat, setLastHeartbeat] = useState<number | null>(null);
  const [remoteAudio, setRemoteAudio] = useState<RemoteAudioSnapshot>({
    phase: "idle",
    testToneActive: false,
    telemetry: IDLE_TELEMETRY,
    audioContextTime: null,
    sequencePlaying: false,
    playbackOriginAudioTime: null,
    playbackBpm: 128,
  });

  const audioStatus = remoteSnapshotToStatus(remoteAudio);
  const testToneActive = remoteAudio.testToneActive;
  const telemetry = remoteAudio.telemetry;
  const audioContextTime = remoteAudio.audioContextTime;
  const sequencePlaying = remoteAudio.sequencePlaying;
  const playbackOriginAudioTime = remoteAudio.playbackOriginAudioTime;
  const playbackBpm = remoteAudio.playbackBpm;

  const channelRef = useRef<MessageChannel | null>(null);
  const handshakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iframeRefRef = useRef(args.iframeRef);
  const engineOriginRef = useRef(args.engineOrigin);

  useEffect(() => {
    iframeRefRef.current = args.iframeRef;
    engineOriginRef.current = args.engineOrigin;
  }, [args.engineOrigin, args.iframeRef]);

  // ── 建立 channel 並發送 INIT_CHANNEL（由 ENGINE_MOUNTED handler 呼叫）──────
  const createAndSendChannel = useCallback(
    (iframe: HTMLIFrameElement): void => {
      // channelRef guard：防止心跳多次 ENGINE_MOUNTED 各建一個 channel（冪等保護）
      if (channelRef.current !== null) {
        console.log("[Main] ENGINE_MOUNTED 再次收到，channel 已存在 → 冪等略過");
        return;
      }

      const channel = new MessageChannel();

      channel.port1.onmessage = (event: MessageEvent<unknown>): void => {
        const msg = event.data as EngineToParentMessage;
        if (msg === null || typeof msg !== "object") return;

        switch (msg.type) {
          case "ENGINE_READY":
            if (handshakeTimerRef.current !== null) {
              clearTimeout(handshakeTimerRef.current);
              handshakeTimerRef.current = null;
            }
            console.log("[Main] ✅ ENGINE_READY 收到 → 握手完成 | timestamp:", msg.timestamp);
            setStatus({ phase: "engine_ready", readyTimestamp: msg.timestamp });
            break;
          case "ENGINE_ERROR":
            setStatus({ phase: "engine_error", reason: msg.reason });
            break;
          case "ENGINE_HEARTBEAT":
            setLastHeartbeat(msg.timestamp);
            break;
          default: {
            const _exhaustive: never = msg;
            void _exhaustive;
          }
        }
      };

      channel.port1.onmessageerror = (): void => {
        console.error("[useEngineBridge] port1 message deserialisation failed");
      };

      channelRef.current = channel;

      const contentWindow = iframe.contentWindow;
      if (contentWindow === null) {
        const reason = "iframe.contentWindow became null before postMessage";
        console.error("[Main] 🚨", reason);
        setStatus({ phase: "engine_error", reason });
        channel.port1.close();
        channelRef.current = null;
        return;
      }

      // ── IoC postMessage 規則 ───────────────────────────────────────────────
      // 1. 只送 { type: "INIT_CHANNEL" }，無任何 sab 欄位。
      //    SAB 由引擎端自行 new SharedArrayBuffer() 建立（同域，無跨域問題）。
      // 2. port2 只放進第三個參數（Transferable 陣列），不放進 data 物件。
      //    引擎端從 event.ports[0] 取得 port2。
      // ──────────────────────────────────────────────────────────────────────
      const initMsg = { type: "INIT_CHANNEL" as const };

      console.log(
        "[Main] 準備發送 INIT_CHANNEL... | targetOrigin:", engineOriginRef.current,
        "| crossOriginIsolated:", self.crossOriginIsolated,
        "| transfer: [port2 only, NO sab — IoC 架構]"
      );

      try {
        // port2 只在 Transferable 陣列，不在 data 物件。引擎端用 event.ports[0] 接收。
        contentWindow.postMessage(initMsg, engineOriginRef.current, [channel.port2]);
        console.log("[Main] INIT_CHANNEL 已發送 → engine iframe | origin:", engineOriginRef.current);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.error("[Main] postMessage INIT_CHANNEL 失敗", err);
        setStatus({ phase: "engine_error", reason: `postMessage: ${reason}` });
        channel.port1.close();
        channelRef.current = null;
        return;
      }

      setStatus({ phase: "handshake_sent" });

      handshakeTimerRef.current = setTimeout(() => {
        handshakeTimerRef.current = null;
        setStatus((prev) =>
          prev.phase === "handshake_sent" ? { phase: "handshake_timeout" } : prev
        );
      }, HANDSHAKE_TIMEOUT_MS);
    },
    []
  );

  // ── 主 Effect：掛上 window listener，等待 ENGINE_MOUNTED ────────────────
  useEffect(() => {
    // ── 防衛性啟動檢查 ──────────────────────────────────────────────────────
    // 正常情況下 effect 啟動時 channelRef 必須為 null（cleanup 已清除）。
    // 若非 null，代表 React Fast Refresh / HMR 或 Strict Mode 異常序列
    // 導致舊 channel 殘留（幽靈 channel）。強制清除，防止冪等守衛誤觸。
    if (channelRef.current !== null) {
      console.warn("[Main] ⚠️ effect 啟動時偵測到殘留 channel，強制清除（幽靈 channel 淨化）");
      const ghostCh = channelRef.current;
      ghostCh.port1.onmessage = null;
      ghostCh.port1.onmessageerror = null;
      try { ghostCh.port1.close(); } catch { /* ok */ }
      channelRef.current = null;
    }
    if (handshakeTimerRef.current !== null) {
      clearTimeout(handshakeTimerRef.current);
      handshakeTimerRef.current = null;
    }

    // 正規化自身：統一移除尾斜線 + 隱形空白，確保嚴格字串比對不受 env 格式影響
    const expectedEngineOrigin = engineOriginRef.current.trim().replace(/\/$/, "");

    const handleWindowMessage = (event: MessageEvent<unknown>): void => {
      console.log(
        "[Main] 收到 window message | origin:", event.origin,
        "| type:", (event.data as { type?: unknown } | null)?.type,
        "| data:", event.data
      );

      const receivedOrigin = event.origin.trim().replace(/\/$/, "");
      if (receivedOrigin !== expectedEngineOrigin) {
        console.warn(
          "[Main] 🚨 Origin 防火牆阻斷!",
          "\n  收到的 origin:", event.origin,
          "\n  預期的 origin:", expectedEngineOrigin,
          "\n  NEXT_PUBLIC_ENGINE_ORIGIN (raw):", process.env["NEXT_PUBLIC_ENGINE_ORIGIN"]
        );
        return;
      }

      if (isEngineMountedMessage(event.data)) {
        const iframe = iframeRefRef.current.current;
        if (iframe === null || iframe.contentWindow === null) {
          console.warn("[Main] ENGINE_MOUNTED 收到，但 iframe ref 為 null");
          return;
        }

        // 【冪等守衛】必須在 setStatus 之前檢查：
        // 心跳每 500ms 觸發一次 ENGINE_MOUNTED，若我們已建立 channel，
        // 直接 return，絕對不覆蓋 handshake_sent / engine_ready 等後續狀態。
        if (channelRef.current !== null) {
          console.log("[Main] ENGINE_MOUNTED (心跳) ← channel 已存在，冪等略過（不覆蓋現有狀態）");
          return;
        }

        console.log("[Main] ENGINE_MOUNTED 確認 ← 首次收到，開始建立 channel... | origin:", event.origin);
        setStatus({ phase: "engine_mounted" });
        createAndSendChannel(iframe);
        return;
      }

      if (isEngineAudioStatusMessage(event.data)) {
        const data = event.data;
        setRemoteAudio((prev) => {
          const next: RemoteAudioSnapshot = {
            phase: data.phase,
            testToneActive: data.testToneActive,
            ...(data.errorReason !== undefined
              ? { errorReason: data.errorReason }
              : {}),
            telemetry: data.telemetry ?? IDLE_TELEMETRY,
            audioContextTime: data.audioContextTime ?? null,
            sequencePlaying: data.sequencePlaying ?? false,
            playbackOriginAudioTime: data.playbackOriginAudioTime ?? null,
            playbackBpm: data.playbackBpm ?? 128,
          };

          if (
            prev.phase === next.phase &&
            prev.testToneActive === next.testToneActive &&
            prev.errorReason === next.errorReason &&
            prev.audioContextTime === next.audioContextTime &&
            prev.sequencePlaying === next.sequencePlaying &&
            prev.playbackOriginAudioTime === next.playbackOriginAudioTime &&
            prev.playbackBpm === next.playbackBpm &&
            prev.telemetry.available === next.telemetry.available &&
            prev.telemetry.bufferFillLevel === next.telemetry.bufferFillLevel &&
            prev.telemetry.resampleRatio === next.telemetry.resampleRatio
          ) {
            return prev;
          }

          return next;
        });
      }
    };

    window.addEventListener("message", handleWindowMessage);

    return (): void => {
      // ── 完全內聯的 Cleanup ────────────────────────────────────────────────

      // 1. 移除 window message 監聽器
      window.removeEventListener("message", handleWindowMessage);

      // 2. 清除 handshake timeout timer
      if (handshakeTimerRef.current !== null) {
        clearTimeout(handshakeTimerRef.current);
        handshakeTimerRef.current = null;
      }

      // 3. 關閉 MessageChannel port1
      const ch = channelRef.current;
      if (ch !== null) {
        ch.port1.onmessage = null;
        ch.port1.onmessageerror = null;
        try { ch.port1.close(); } catch { /* already closed */ }
      }

      // 4. 明確歸零 channelRef（絕對防止幽靈 channel 污染下一次 remount）
      channelRef.current = null;

      // Demo-safe: cleanup 不 setState，避免 listener 重掛時造成閃爍或 update depth loop。
    };
  }, [createAndSendChannel]);

  // ── iframe.onload 回調：僅更新 UI 狀態，不觸發任何握手邏輯 ─────────────
  const handleIframeLoad = useCallback((): void => {
    setStatus({ phase: "iframe_loading" });
    console.log("[Main] iframe 已載入，等待引擎發送 ENGINE_MOUNTED...");
  }, []);

  // ── UI 喚醒 Worker：透過 port1 發送 WAKEUP（IoC 架構下的唯一合法路徑）────
  // Phase 1 IoC：主站已不持有 SAB，無法直接 Atomics.notify。
  // 改以 port1.postMessage({ type: "WAKEUP" }) 通知 Worker，
  // Worker 收到後在自身執行 Atomics.store(1) + Atomics.notify 驅動 thermal-safe 迴圈。
  // Phase 2 升級路徑：若需零延遲 lock-free 訊號，可由引擎透過 ENGINE_READY 回傳 SAB 引用。
  const sendSignal = useCallback((): boolean => {
    const ch = channelRef.current;
    if (ch === null) return false;
    try {
      ch.port1.postMessage({ type: "WAKEUP" });
      return true;
    } catch {
      return false;
    }
  }, []);

  const unlockParentAudioContext = useCallback((): void => {
    void resumeParentAudioContext();
  }, []);

  const sendToEngine = useCallback(
    (message: ParentToEngineCommandMessage): boolean => {
      const iframe = args.iframeRef.current;
      const contentWindow = iframe?.contentWindow ?? null;
      if (contentWindow === null) {
        console.warn("[Main] sendToEngine 失敗：iframe 未就緒");
        return false;
      }
      try {
        contentWindow.postMessage(message, args.engineOrigin);
        return true;
      } catch (err) {
        console.error("[Main] sendToEngine postMessage 失敗", err);
        return false;
      }
    },
    [args.engineOrigin, args.iframeRef]
  );

  return {
    status,
    lastHeartbeat,
    audioStatus,
    testToneActive,
    telemetry,
    audioContextTime,
    sequencePlaying,
    playbackOriginAudioTime,
    playbackBpm,
    handleIframeLoad,
    sendSignal,
    sendToEngine,
    unlockParentAudioContext,
  };
}
