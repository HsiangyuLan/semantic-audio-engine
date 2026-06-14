import type { NextConfig } from "next";

/**
 * 主站亦需 cross-origin isolation
 *
 * 修正：原本以為「主站只 transfer 不持有 SAB 故不需要 isolation」是錯的。
 * `new SharedArrayBuffer(N)` 的 constructor 會檢查呼叫端的 globalThis 必須是
 * crossOriginIsolated === true，否則直接 ReferenceError / TypeError。
 *
 * 因此主站必須在 SAB 建構發生的路徑注入 COOP/COEP。
 * 目前對所有路徑 `/(.*)` 套用 COOP/COEP，確保 crossOriginIsolated === true。
 *
 * `/workspace/*` 額外注入 Permissions-Policy，允許 engine iframe 繼承 isolation。
 */

const DEFAULT_ENGINE_ORIGIN = "http://localhost:3001";
const ENGINE_ORIGIN = (
  process.env["NEXT_PUBLIC_ENGINE_ORIGIN"] ?? DEFAULT_ENGINE_ORIGIN
)
  .trim()
  .replace(/\/$/, "");

/**
 * Permissions-Policy: cross-origin-isolated 預設值是 self，
 * 即「只有與頂層同 origin 的 frame 才能繼承 isolation」。
 *
 * 我們的 engine 是不同 origin，因此必須**顯式**將 engine origin 加入允許列表，
 * 否則就算 iframe 自己回 COOP/COEP，瀏覽器也會把它的 self.crossOriginIsolated 設為 false。
 *
 * Permissions-Policy 的 origin 必須加引號（spec 要求 quoted-string）。
 */
const PERMISSIONS_POLICY = `cross-origin-isolated=(self "${ENGINE_ORIGIN}"), midi=(self "${ENGINE_ORIGIN}")`;

const ISOLATION_HEADERS = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
];

const WORKSPACE_EXTRA_HEADERS = [
  { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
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
        source: "/workspace/:path*",
        headers: WORKSPACE_EXTRA_HEADERS,
      },
    ];
  },
};

export default nextConfig;
