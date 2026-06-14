import { isInitChannelMessage } from "@sae/dsp-protocol";

/**
 * 接收主站握手的純函式（無副作用、可單元測試）
 *
 * IoC 架構說明：
 *   SAB 不再從主站傳入。主站只送 { type: "INIT_CHANNEL" } + port2（Transferable）。
 *   引擎端自行建立 SAB（同 origin，無跨域序列化問題），再與 port2 一起傳給 Worker。
 *
 * 兩道驗證關卡：
 *   1. event.origin 必須完全等於預期父 origin（防 origin spoofing）
 *   2. 訊息結構必須通過 type guard（type === "INIT_CHANNEL"）
 *   3. event.ports[0] 必須存在且為有效 MessagePort
 *
 * 任何一關失敗都回傳 { ok: false, reason }，由呼叫端決定丟棄或上報。
 *
 * 為何 port 從 event.ports[0] 取？
 *   event.ports[] 是 HTML spec 定義的 MessageChannel 官方 API。
 *   若 MessagePort 出現在 data 物件中且又在 transfer 陣列，
 *   部分 Chromium 的 Structured Clone Algorithm 會靜默丟棄整條訊息。
 */

export type HandshakePayload = {
  readonly port: MessagePort;
  // SAB 由引擎端建立，不在 payload 中。
};

export type HandshakeResult =
  | { readonly ok: true; readonly payload: HandshakePayload }
  | { readonly ok: false; readonly reason: string };

export interface HandshakeContext {
  readonly expectedOrigin: string;
}

export function receiveHandshake(
  event: MessageEvent<unknown>,
  ctx: HandshakeContext
): HandshakeResult {
  // ── 關卡 1: Origin 驗證 ────────────────────────────────────────────────
  // 正規化收到的 origin（trim + 尾斜線），防禦 env 格式差異與隱形字符
  const receivedOrigin = event.origin.trim().replace(/\/$/, "");
  const expectedOrigin = ctx.expectedOrigin.trim().replace(/\/$/, "");

  if (receivedOrigin !== expectedOrigin) {
    return {
      ok: false,
      reason: `[origin-mismatch] got="${event.origin}" expected="${ctx.expectedOrigin}"`,
    };
  }

  // ── 關卡 2: Schema 驗證 ───────────────────────────────────────────────
  // IoC 架構：不驗證 SAB（引擎端自建），只驗證 type === "INIT_CHANNEL"
  if (!isInitChannelMessage(event.data)) {
    const d = event.data as Record<string, unknown> | null;
    return {
      ok: false,
      reason: `[schema-mismatch] type=${String(d?.["type"])} (expected "INIT_CHANNEL")`,
    };
  }

  // ── 關卡 3: event.ports[0] 驗證 ──────────────────────────────────────
  // MessagePort 透過 postMessage 第三個參數（Transferable list）傳入，
  // 接收端從 event.ports[] 取得，不在 event.data 中。
  const port = event.ports[0];
  if (port === undefined || !(port instanceof MessagePort)) {
    return {
      ok: false,
      reason: `[missing-port] event.ports[0] is ${String(port)}; ensure port2 is in the Transferable array`,
    };
  }

  return { ok: true, payload: { port } };
}
