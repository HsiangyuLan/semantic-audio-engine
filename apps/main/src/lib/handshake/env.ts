/**
 * 環境變數安全讀取
 *
 * 本地開發期間若 Turborepo env cache 暫時讀不到值，自動回到 engine dev server。
 */

export const DEFAULT_ENGINE_ORIGIN = "http://localhost:3001";

export function readEngineOrigin(): string {
  const raw = process.env["NEXT_PUBLIC_ENGINE_ORIGIN"];
  // .trim() 防禦 .env.local 行尾隱形空白或 CRLF；.replace 防禦尾斜線
  return (raw ?? DEFAULT_ENGINE_ORIGIN).trim().replace(/\/$/, "");
}

export function buildEngineUrl(origin: string): string {
  return `${origin.replace(/\/$/, "")}/daw/engine`;
}
