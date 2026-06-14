/**
 * 跨域 / 跨 Worker 訊息協定 (Discriminated Union)
 *
 * 四條訊息通道（依握手時序排列）：
 *   0. Engine iframe window.postMessage → Parent window  : EngineMountedMessage
 *      （Phase 0 of 3-way handshake — sent BEFORE MessagePort exists）
 *   1. Parent window.postMessage → Engine iframe         : ParentToEngineMessage
 *      （Phase 1 of 3-way handshake — INIT_SAB, triggered by ENGINE_MOUNTED）
 *   2. Engine MessagePort → Parent MessagePort           : EngineToParentMessage
 *      （Phase 2 — ENGINE_READY / ENGINE_HEARTBEAT / ENGINE_ERROR）
 *   3. Engine iframe postMessage → Audio Worker          : EngineToWorkerMessage
 *   4. Audio Worker postMessage → Engine iframe          : WorkerToEngineMessage
 *
 * 所有 type 採大寫底線命名，便於 grep 與 schema 比對。
 * 任何新增訊息必須先加入這裡，再到 receiver 端 narrow type，禁止 any。
 */

import type { DAWSession } from "./ai_schema";

// =====================================================================
// 0) 三向握手 Step 1: Engine → Parent (via window.parent.postMessage)
//    在 MessagePort 建立之前透過 window.postMessage 發送。
//    引擎掛載並註冊 INIT_SAB 監聽器之後才送出，消除 React hydration 競態。
// =====================================================================
export interface EngineMountedMessage {
  readonly type: "ENGINE_MOUNTED";
}

// =====================================================================
// 1) Parent (apps/main) → Engine Iframe (apps/engine)
//    透過 iframe.contentWindow.postMessage 傳送，需指定 targetOrigin。
//
//    架構說明（IoC — Inversion of Control）：
//    SharedArrayBuffer 由引擎端（apps/engine，localhost:3001）自行建立，
//    而非由主站（localhost:3000）建立後跨域傳送。
//
//    原因：Chrome 的 Spectre 安全緩解機制禁止在 window.postMessage 中
//    跨不同 origin 傳送 SharedArrayBuffer，即使雙方都有 COOP/COEP，
//    瀏覽器底層仍會靜默丟棄含 SAB 的訊息。
//
//    因此：
//      • INIT_CHANNEL 只傳送 MessagePort（不含任何 SAB）。
//      • port2 只放進 postMessage 第三個 Transferable 陣列，引擎用 event.ports[0] 接收。
//      • 引擎收到 port2 後，在自身 origin 建立 SAB，再與 port2 一起傳給 Worker。
// =====================================================================
export interface InitChannelMessage {
  readonly type: "INIT_CHANNEL";
  // 無 sab 欄位：SAB 由引擎端同域建立，完全繞開跨域序列化限制。
  // port2 透過 postMessage 第三個 Transferable 陣列傳入，從 event.ports[0] 取得。
}

export type ParentToEngineMessage = InitChannelMessage;

// =====================================================================
// 1b) Parent → Engine 控制指令 (via window.postMessage → iframe)
//     主站 TransportBar / AI Prompt 使用；不經 MessageChannel（port 在 Worker 內）。
// =====================================================================

export interface TransportEngageMessage {
  readonly type: "TRANSPORT_ENGAGE";
}

export interface TransportPlayMessage {
  readonly type: "TRANSPORT_PLAY";
}

export interface TransportPauseMessage {
  readonly type: "TRANSPORT_PAUSE";
}

export interface TransportStopMessage {
  readonly type: "TRANSPORT_STOP";
}

/** 解鎖 Autoplay / suspended AudioContext（必須在 User Gesture 內觸發） */
export interface EngineAudioResumeMessage {
  readonly type: "ENGINE_AUDIO_RESUME";
}

export interface ApplyDawSessionMessage {
  readonly type: "APPLY_DAW_SESSION";
  readonly session: DAWSession;
  readonly autoPlay?: boolean;
}

export interface LoadInstrumentMessage {
  readonly type: "LOAD_INSTRUMENT";
  readonly name: string;
  readonly itemType: "vsti" | "sample" | "folder";
}

export type ParentToEngineCommandMessage =
  | TransportEngageMessage
  | TransportPlayMessage
  | TransportPauseMessage
  | TransportStopMessage
  | EngineAudioResumeMessage
  | ApplyDawSessionMessage
  | LoadInstrumentMessage;

/** Engine iframe → Parent：SAB TELEMETRY 區段快照 */
export interface EngineTelemetrySnapshot {
  readonly resampleRatio: number;
  readonly bufferFillLevel: number;
  readonly available: boolean;
}

/** Engine iframe → Parent：音訊引擎遙測快照（供主站 TransportBar UI 同步） */
export interface EngineAudioStatusMessage {
  readonly type: "ENGINE_AUDIO_STATUS";
  readonly phase:
    | "idle"
    | "wasm_compiling"
    | "wasm_ready"
    | "audio_starting"
    | "audio_playing"
    | "audio_error";
  readonly testToneActive: boolean;
  readonly errorReason?: string;
  readonly timestamp: number;
  readonly telemetry?: EngineTelemetrySnapshot;
  readonly audioContextTime?: number | null;
  readonly sequencePlaying?: boolean;
  readonly playbackOriginAudioTime?: number | null;
  readonly playbackBpm?: number;
}

// =====================================================================
// 2) Engine Iframe → Parent (透過 MessageChannel.port1)
// =====================================================================
export interface EngineReadyMessage {
  readonly type: "ENGINE_READY";
  readonly timestamp: number;
}

export interface EngineErrorMessage {
  readonly type: "ENGINE_ERROR";
  readonly reason: string;
  readonly timestamp: number;
}

export interface EngineHeartbeatMessage {
  readonly type: "ENGINE_HEARTBEAT";
  readonly consecutiveTimeouts: number;
  readonly timestamp: number;
}

export type EngineToParentMessage =
  | EngineReadyMessage
  | EngineErrorMessage
  | EngineHeartbeatMessage;

// =====================================================================
// 3) Engine Iframe → Audio Worker
//    開機時 Iframe 把 SAB 與 controlPort 一起轉移給 Worker。
// =====================================================================
export interface StartDspMessage {
  readonly type: "START_DSP";
  readonly sab: SharedArrayBuffer;
  readonly controlPort: MessagePort;
}

export interface ShutdownMessage {
  readonly type: "SHUTDOWN";
}

export type EngineToWorkerMessage = StartDspMessage | ShutdownMessage;

// =====================================================================
// 4) Audio Worker → Engine Iframe (透過 self.postMessage)
// =====================================================================
export interface WorkerStartedMessage {
  readonly type: "WORKER_STARTED";
}

export interface WorkerErrorMessage {
  readonly type: "WORKER_ERROR";
  readonly reason: string;
}

export type WorkerToEngineMessage = WorkerStartedMessage | WorkerErrorMessage;

// =====================================================================
// Type Guards (執行期窄化，所有 receiver 必須使用這些 guard)
// =====================================================================

export function isEngineMountedMessage(
  value: unknown
): value is EngineMountedMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "ENGINE_MOUNTED"
  );
}

export function isInitChannelMessage(
  value: unknown
): value is InitChannelMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "INIT_CHANNEL"
  );
  // MessagePort 不在 data 物件中，從 event.ports[0] 取得，不在此處驗證。
}

export function isStartDspMessage(value: unknown): value is StartDspMessage {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  return (
    m["type"] === "START_DSP" &&
    m["sab"] instanceof SharedArrayBuffer &&
    m["controlPort"] instanceof MessagePort
  );
}

export function isShutdownMessage(value: unknown): value is ShutdownMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "SHUTDOWN"
  );
}

const PARENT_TO_ENGINE_COMMAND_TYPES = new Set<string>([
  "TRANSPORT_ENGAGE",
  "TRANSPORT_PLAY",
  "TRANSPORT_PAUSE",
  "TRANSPORT_STOP",
  "ENGINE_AUDIO_RESUME",
  "APPLY_DAW_SESSION",
  "LOAD_INSTRUMENT",
]);

export function isParentToEngineCommandMessage(
  value: unknown
): value is ParentToEngineCommandMessage {
  if (typeof value !== "object" || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" && PARENT_TO_ENGINE_COMMAND_TYPES.has(type);
}

export function isEngineAudioStatusMessage(
  value: unknown
): value is EngineAudioStatusMessage {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  return (
    m["type"] === "ENGINE_AUDIO_STATUS" &&
    typeof m["phase"] === "string" &&
    typeof m["testToneActive"] === "boolean" &&
    typeof m["timestamp"] === "number"
  );
}
