/**
 * floatAtomicCodec.ts — IEEE-754 浮點與 Int32 之間的 bit-cast 編解碼器
 *
 * 為何需要：
 *   Atomics.store / Atomics.load 僅支援整數型 TypedArray (Int8/16/32, BigInt64)。
 *   但音訊參數 (target_gain, pan, dry/wet) 是 Float32。
 *   解法：使用 ArrayBuffer 共享記憶體，把同一塊 4 bytes 同時 view 為
 *   Float32Array 與 Int32Array，用 bit-cast 把 float 的 IEEE-754 二進位
 *   表示轉成 int32，再用 Atomics 操作該 int32。
 *
 * 為何 Atomic：
 *   x86_64 對齊 4-byte 寫入是天然 atomic，但 WASM / V8 在 ARM、SAB 跨 thread
 *   情境下無此保證 (torn read/write 風險)。Atomics.store/load 是規範保證的
 *   memory order 屏障，是跨 realm 共享 SAB 的唯一安全寫法。
 *
 * 設計：codec 為「值物件」(stateful, 1-element scratch)，不是純函式，
 *      避免每次呼叫 new Float32Array(1) 觸發 GC。
 */

export class FloatAtomicCodec {
  private readonly scratchF32: Float32Array;
  private readonly scratchI32: Int32Array;

  constructor() {
    this.scratchF32 = new Float32Array(1);
    this.scratchI32 = new Int32Array(this.scratchF32.buffer);
  }

  /** 將 float 編碼為其 IEEE-754 bit pattern（int32），用於 Atomics.store。 */
  encode(value: number): number {
    this.scratchF32[0] = value;
    // 1-element TypedArray 的索引存取在執行期保證有值；
    // TS noUncheckedIndexedAccess 不知道這個事實，需顯式 ?? 0 安撫編譯器
    // (運行期不可能命中 fallback，scratchI32[0] 寫入剛剛的 bit pattern)
    return this.scratchI32[0] ?? 0;
  }

  /** 將 IEEE-754 bit pattern（int32）解碼回 float，用於 Atomics.load 後。 */
  decode(intBits: number): number {
    this.scratchI32[0] = intBits;
    return this.scratchF32[0] ?? 0;
  }
}
