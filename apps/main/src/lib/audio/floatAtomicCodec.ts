/**
 * floatAtomicCodec.ts — IEEE-754 浮點與 Int32 之間的 bit-cast 編解碼器
 *
 * 主站 AudioEngine 與引擎 SemanticBridge 共用同一套 Atomics GATE 寫入語意。
 */

export class FloatAtomicCodec {
  private readonly scratchF32: Float32Array;
  private readonly scratchI32: Int32Array;

  constructor() {
    this.scratchF32 = new Float32Array(1);
    this.scratchI32 = new Int32Array(this.scratchF32.buffer);
  }

  encode(value: number): number {
    this.scratchF32[0] = value;
    return this.scratchI32[0] ?? 0;
  }

  decode(intBits: number): number {
    this.scratchI32[0] = intBits;
    return this.scratchF32[0] ?? 0;
  }
}
