"use client";

import { forwardRef, useCallback, useEffect, useRef } from "react";

/** iframe Permissions-Policy 委派 — autoplay 為跨域 WASM 輸出必備 */
export const ENGINE_IFRAME_ALLOW =
  "autoplay; encrypted-media; microphone; cross-origin-isolated; midi *";

export interface EngineIframeProps {
  readonly src: string;
  readonly onLoad: () => void;
  readonly onError?: (() => void) | undefined;
  readonly allow?: string;
}

/**
 * EngineIframe — 純展示層 iframe wrapper
 *
 * 唯一職責：以正確的安全屬性掛載 iframe，把 load 事件冒泡給 hook。
 *
 * 對 cross-origin-isolated 而言，iframe **必須**滿足以下三條才會被瀏覽器
 * 視為 isolated context：
 *
 *   1) iframe 的 HTTP 響應有 COOP=same-origin + COEP=credentialless
 *      （由 apps/engine/next.config.ts 注入）
 *
 *   2) 頂層頁面有 `Permissions-Policy: cross-origin-isolated=(self "<engine origin>")`
 *      （由 apps/main/next.config.ts 注入；預設只有 self，cross-origin iframe 拿不到）
 *
 *   3) iframe 元素有 `allow="cross-origin-isolated; autoplay; ..."` 把 Permissions Policy 委派下去
 *      與 `credentialless` 屬性聲明它願意以 anonymous credential 載入跨域資源
 *      （這支元件負責）
 *
 * **不使用 sandbox**：sandbox 會建立 opaque origin / 干擾 origin 比對，
 * 導致 cross-origin isolation 推導失敗。我們以 CSP frame-ancestors + COOP/COEP
 * 取代 sandbox 提供的隔離保證。
 *
 * `credentialless` 是 boolean attribute，部分 React 18.x 型別未涵蓋；
 * 我們用 ref + setAttribute 確保跨版本相容、不依賴型別宣告。
 */
export const EngineIframe = forwardRef<HTMLIFrameElement, EngineIframeProps>(
  function EngineIframe(props, forwardedRef) {
    const internalRef = useRef<HTMLIFrameElement | null>(null);

    const setRef = useCallback(
      (node: HTMLIFrameElement | null): void => {
        internalRef.current = node;
        if (typeof forwardedRef === "function") {
          forwardedRef(node);
        } else if (forwardedRef !== null) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    useEffect(() => {
      const node = internalRef.current;
      if (node === null) return;
      node.setAttribute("credentialless", "");
    }, []);

    return (
      <iframe
        ref={setRef}
        src={props.src}
        onLoad={props.onLoad}
        {...(props.onError ? { onError: props.onError } : {})}
        title="Semantic Audio Engine"
        allow={props.allow ?? ENGINE_IFRAME_ALLOW}
        referrerPolicy="no-referrer"
        style={{
          width: "100%",
          height: "320px",
          border: "1px solid #333",
          borderRadius: 6,
          background: "#111",
        }}
      />
    );
  },
);
