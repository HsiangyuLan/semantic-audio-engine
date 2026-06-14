/**
 * Lock-free / Thermal-safe 同步常數
 *
 * 這些值直接決定行動裝置 CPU 的耗能與熱降頻行為。修改前必須在真機驗證。
 */

/**
 * Atomics.wait 的最大阻塞時間 (毫秒)。
 * 1000ms = 1 秒。設計目的：
 *   - 讓 Worker 在無 UI 事件時進入 OS 級休眠，CPU 接近 0%
 *   - 每秒至少返回一次以執行心跳檢查，避免無限期靜默
 *   - 太短 → CPU 浪費；太長 → Shutdown / 異常偵測延遲
 */
export const TIMEOUT_MS = 1000;

/**
 * 連續 timeout 達此次數即視為「主站靜默」並上報心跳警示。
 * 5 次 × 1000ms = 5 秒無 UI 控制訊號 → 進入低活躍狀態。
 */
export const MAX_TIMEOUTS_BEFORE_ALERT = 5;

/**
 * 主站等待 Iframe 完成 ENGINE_READY 握手的逾時 (毫秒)。
 * 超過則判定 iframe 載入失敗，UI 顯示錯誤狀態。
 */
export const HANDSHAKE_TIMEOUT_MS = 5000;
