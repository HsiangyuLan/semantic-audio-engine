import type { NextConfig } from "next";

/**
 * Engine 次網域的安全標頭策略
 *
 * 目標：解鎖 SharedArrayBuffer + 限定誰可以 iframe-embed 此引擎。
 *
 * 必要標頭（缺一不可，否則 self.crossOriginIsolated === false）：
 *   - COOP: same-origin       → 隔離瀏覽器 context group
 *   - COEP: credentialless    → 載入跨域資源時不帶 credentials；比 require-corp 更寬鬆，
 *                                適用於需要載入第三方 CDN 的場景
 *
 * 額外防禦：
 *   - CORP: cross-origin      → 允許主站 origin 將此頁面當資源載入 (iframe embed)
 *   - CSP frame-ancestors     → 限定僅指定的父 origin 可以 embed 此頁面，
 *                                取代已過時的 X-Frame-Options
 *
 * 安全考量：若 NEXT_PUBLIC_PARENT_ORIGIN 未設定，採 Fail-Fast 退回 'none'，
 * 保證未配置情境下沒有任何 origin 能 embed 此引擎。
 */

const PARENT_ORIGIN = process.env["NEXT_PUBLIC_PARENT_ORIGIN"];

if (!PARENT_ORIGIN) {
  // 嚴格模式：build / dev 啟動時若缺值，立即明確報錯。
  // 不允許 silent fallback，因為錯誤的 origin 會導致 production 出現靜默漏洞。
  throw new Error(
    "[next.config] NEXT_PUBLIC_PARENT_ORIGIN is required. " +
      "Set it in apps/engine/.env.local (e.g. http://localhost:3000)."
  );
}

const FRAME_ANCESTORS = PARENT_ORIGIN;

const ISOLATION_HEADERS = [
  {
    key: "Cross-Origin-Opener-Policy",
    value: "same-origin",
  },
  {
    key: "Cross-Origin-Embedder-Policy",
    value: "credentialless",
  },
];

const SECURITY_HEADERS = [
  ...ISOLATION_HEADERS,
  {
    key: "Cross-Origin-Resource-Policy",
    value: "cross-origin",
  },
  {
    key: "Content-Security-Policy",
    value: `frame-ancestors ${FRAME_ANCESTORS};`,
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: ISOLATION_HEADERS,
      },
      {
        source: "/daw/:path*",
        headers: SECURITY_HEADERS,
      },
      {
        // Worker 檔案本身也必須是 isolated context 可載入的；
        // 同樣套用 COEP/COOP，否則 new Worker(...) 會被瀏覽器拒絕。
        source: "/workers/:path*",
        headers: SECURITY_HEADERS,
      },
    ];
  },
};

export default nextConfig;
