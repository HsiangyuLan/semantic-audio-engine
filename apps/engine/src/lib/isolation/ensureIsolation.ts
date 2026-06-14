/**
 * Cross-Origin Isolation Fail-Fast 檢查
 *
 * 進入 /daw/* 路由的第一件事就是執行此函式。
 * 若任一硬性前提不滿足，立即拋錯阻止後續流程，避免「看起來在跑卻偷偷跑錯」。
 *
 * 為什麼必須 fail-fast？
 *   - SharedArrayBuffer 在非 crossOriginIsolated 環境下會被瀏覽器拒絕建構
 *   - Atomics.wait 在非 isolated context 下行為不一致
 *   - 若靜默繼續，Worker 啟動後才會在 SAB 操作時崩潰，難以除錯
 */

export interface IsolationDiagnostics {
  readonly crossOriginIsolated: boolean;
  readonly hasSharedArrayBuffer: boolean;
  readonly hasAtomicsWait: boolean;
}

export function getIsolationDiagnostics(): IsolationDiagnostics {
  return {
    crossOriginIsolated:
      typeof self !== "undefined" && self.crossOriginIsolated === true,
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
    hasAtomicsWait:
      typeof Atomics !== "undefined" && typeof Atomics.wait === "function",
  };
}

export class IsolationError extends Error {
  public readonly diagnostics: IsolationDiagnostics;

  constructor(message: string, diagnostics: IsolationDiagnostics) {
    super(message);
    this.name = "IsolationError";
    this.diagnostics = diagnostics;
  }
}

/**
 * 驗證當前 context 是否具備 SAB + Atomics 能力。
 * 失敗時拋出 IsolationError；成功時無回傳。
 *
 * 在 SSR 階段 (typeof window === 'undefined') 直接放行，
 * 因為 isolation 只在瀏覽器執行時有意義。
 */
export function ensureIsolation(): void {
  if (typeof window === "undefined") return;

  const diagnostics = getIsolationDiagnostics();

  if (!diagnostics.crossOriginIsolated) {
    throw new IsolationError(
      "[isolation] self.crossOriginIsolated is false. " +
        "Required headers missing: COOP=same-origin & COEP=credentialless. " +
        "Verify next.config.ts headers() and that the page is served over HTTPS or localhost.",
      diagnostics
    );
  }

  if (!diagnostics.hasSharedArrayBuffer) {
    throw new IsolationError(
      "[isolation] SharedArrayBuffer is unavailable in this context.",
      diagnostics
    );
  }

  if (!diagnostics.hasAtomicsWait) {
    throw new IsolationError(
      "[isolation] Atomics.wait is unavailable. Browser too old or running in a non-isolated worker.",
      diagnostics
    );
  }
}
