/**
 * SAB (SharedArrayBuffer) Memory Layout — Phase 1 Skeleton
 *
 * 此檔案是 UI、Iframe、Audio Worker 三方對共享記憶體的唯一真實來源 (Single Source of Truth)。
 * 任何一方若以不同 offset / 不同型別存取此 SAB，將直接導致 lock-free 協定崩潰。
 *
 * Phase 1 僅啟用 SIGNAL；READ_INDEX / WRITE_INDEX 為 Phase 2 Lock-free Ring Buffer 預留位置，
 * 在此階段保持為 0，但已預先佔用 byte offset，避免 Phase 2 變更佈局時破壞向後相容。
 *
 * 紅線：所有 SAB 存取必須透過 Atomics.* 進行；嚴禁直接 `arr[i] = x` 賦值，
 * 否則在多執行緒場景下會引發 data race。
 */

export const STATES = {
  /** 主站 → Worker 的喚醒信號。0 = 沉睡，1 = 待處理。 */
  SIGNAL: 0,
  /** [Phase 2] Lock-free Ring Buffer 讀指標。 */
  READ_INDEX: 1,
  /** [Phase 2] Lock-free Ring Buffer 寫指標。 */
  WRITE_INDEX: 2,
} as const;

export type StateKey = keyof typeof STATES;

/** SAB 控制區的 Int32 槽位數量。 */
export const SAB_INT32_LENGTH = 3;

/** SAB 控制區的總 byte 長度（用於 byteLength 驗證）。 */
export const SAB_BYTE_LENGTH = SAB_INT32_LENGTH * Int32Array.BYTES_PER_ELEMENT;

/** SIGNAL 槽位的合法值。 */
export const SIGNAL_VALUE = {
  IDLE: 0,
  PENDING: 1,
} as const;
