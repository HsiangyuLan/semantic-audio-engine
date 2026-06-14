/**
 * =============================================================================
 *  Semantic Audio Engine — Phase 5.2 語意核心控制器（4-Track Polyphony）
 *  SemanticBridge.ts
 *
 *  將高階語意意圖（vibe 座標、AI 潛在向量、DAW 樂譜）透過 byte-offset 記憶體
 *  映射寫入 SAB，並透過 OWNER_AI mutex 仲裁「使用者 vs AI」的並發寫入權限。
 *
 *  ─── Phase 5.2 重構：多軌定址（Stride-based）───
 *
 *   Phase 4.5：commitParam(byteOffset, value) — 單軌絕對定址
 *   Phase 5.2：commitTrackParam(trackIndex, paramEnum, value)
 *               — 透過 getTrackOffset(track, paramEnum) 計算軌內位址
 *
 *   Phase 4.5 既有 API（commitParamUser/commitParamSystem 接受絕對 byte
 *   offset）保持完整向後相容 — 隱含寫入 Track 0 alias。
 *
 *  ─── 雙路徑寫入策略 ───
 *
 *   ┌─────────────────────────────────────────────────────────────────┐
 *   │ 監聽軌（Track 0）│ commitParamUser/System(byteOffset)          │
 *   │ KB / MIDI / 滑桿 │ triggerNote/releaseNote (預設 trackIndex=0) │
 *   │ vibe 內插        │ applyVibe / applyPreset 寫入 Track 0         │
 *   │ 單一 AI 編譯     │ compileGenerativeVibe 寫入 Track 0           │
 *   ├─────────────────────────────────────────────────────────────────┤
 *   │ DAW 多軌排程     │ commitTrackParam(t, paramEnum, value)        │
 *   │ Phase 5.1+       │ triggerNote(freq, vel, t) / releaseNote(t)   │
 *   │                  │ compileTrackVibe(t, synthParams)             │
 *   │                  │ panicAllTracks() — 全部 GATE → 0             │
 *   └─────────────────────────────────────────────────────────────────┘
 *
 *  ─── DataView atomicity 註記（Phase 4.5 沿用） ───
 *   單一 4-byte aligned float 寫入在 x86 / ARM64 硬體層級為原子操作。
 *   GATE 仍走 Atomics.store（Int32Array）以保證跨 thread happens-before。
 * =============================================================================
 */

import {
  MAX_TRACKS,
  PARAM_ENUM,
  getTrackOffset,
  isValidTrackIndex,
  MEMORY_MAP,
  CONTROL_INT32_INDEX_SIGNAL_FLAG,
  SIGNAL_RESET_AND_PLAY,
  CONTROL_INT32_INDEX_OWNER_AI,
  PARAMETER_REGION_START_BYTE,
  PARAMETER_REGION_END_BYTE,
  TRACK_STRIDE_BYTES,
  OWNER_USER,
  OWNER_AI,
  VIBE_PRESETS,
  type VibeName,
  type GenerativeVibe,
  type TrackSynthParams,
} from "@sae/dsp-protocol";
import { FloatAtomicCodec } from "./floatAtomicCodec";

const VALUE_CLAMP_MIN = 0.0;
const VALUE_CLAMP_MAX = 10000.0;

// =============================================================================
//  Anti-NaN：將任意輸入淨化為可寫入 DataView 的有限 float
// =============================================================================
function sanitizeCommitValue(value: unknown): number {
  if (typeof value === "string") {
    const t = value.trim();
    if (t.length === 0) return 0.0;
    const u = t.toUpperCase();
    if (u === "LPF") return 0.0;
    if (u === "HPF") return 1.0;
    const parsed = parseFloat(t);
    return Number.isFinite(parsed) ? parsed : 0.0;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0.0;
  }
  if (typeof value === "boolean") return value ? 1.0 : 0.0;
  if (value === null || value === undefined) return 0.0;
  if (typeof value === "bigint") {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0.0;
  }
  const coerced = Number(value);
  return Number.isFinite(coerced) ? coerced : 0.0;
}

// =============================================================================
//  vibe 維度 → 軌內 paramEnum 偏移（SSOT 雙向綁定）
// =============================================================================
const VIBE_DIMENSIONS = [
  "GAIN",
  "CUTOFF",
  "FILTER_MODE",
  "RELEASE_MS",
  "NOISE_MIX",
] as const;
type VibeDimension = (typeof VIBE_DIMENSIONS)[number];

const VIBE_DIM_TO_PARAM_ENUM: Readonly<Record<VibeDimension, number>> = {
  GAIN:        PARAM_ENUM.GAIN,
  CUTOFF:      PARAM_ENUM.CUTOFF,
  FILTER_MODE: PARAM_ENUM.FILTER_MODE,
  RELEASE_MS:  PARAM_ENUM.RELEASE_MS,
  NOISE_MIX:   PARAM_ENUM.NOISE_MIX,
};

// =============================================================================
//  SemanticBridge
// =============================================================================
export class SemanticBridge {
  private readonly dataView: DataView;
  private readonly controlIntView: Int32Array;
  private readonly gateAtomicCodec = new FloatAtomicCodec();

  /** 預先計算每軌 GATE 的 int32 index（hot path 快取，避免 sample loop 內呼叫 getTrackOffset） */
  private readonly gateIntIndexByTrack: readonly number[];

  constructor(sab: SharedArrayBuffer) {
    if (!(sab instanceof SharedArrayBuffer)) {
      throw new TypeError(
        "[SemanticBridge] constructor: sab 必須為 SharedArrayBuffer"
      );
    }
    if (sab.byteLength < MEMORY_MAP.TOTAL_BYTES) {
      throw new RangeError(
        `[SemanticBridge] constructor: sab byteLength ${sab.byteLength} < MEMORY_MAP.TOTAL_BYTES ${MEMORY_MAP.TOTAL_BYTES}`
      );
    }
    this.dataView = new DataView(sab);
    this.controlIntView = new Int32Array(sab);

    // Phase 5.2 — 預計算 4 軌 GATE 的 Atomics int32 index
    const gateIdx: number[] = [];
    for (let t = 0; t < MAX_TRACKS; t++) {
      gateIdx.push(getTrackOffset(t, PARAM_ENUM.GATE) >> 2);
    }
    this.gateIntIndexByTrack = gateIdx;
  }

  // ───────────────────────────────────────────────────────────────────────────
  //  OWNER_AI Mutex API (Phase 4.5 不變)
  // ───────────────────────────────────────────────────────────────────────────

  // ───────────────────────────────────────────────────────────────────────────
  //  RESET_AND_PLAY — 無鎖跨執行緒全狀態重置信號
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * signalResetAndPlay — 向 C++ DSP 引擎發送 RESET_AND_PLAY 控制信號。
   *
   * 原理：
   *   將 SIGNAL_RESET_AND_PLAY (1) 寫入 CONTROL.SIGNAL_FLAG (int32 index 8)。
   *   AudioWorklet 的 process() 以 Atomics.exchange 攔截此旗標，
   *   呼叫 WASM set_reset_flag(1)，C++ process_audio_block() 開頭
   *   偵測後執行全狀態重置（所有 VoiceState + ring buffer 指標），
   *   確保新 DAWSession 從乾淨時鐘起播。
   *
   * 不受 OWNER_AI mutex 限制 — 重置為系統級操作，與 AI/使用者正交。
   */
  signalResetAndPlay(): void {
    Atomics.store(
      this.controlIntView,
      CONTROL_INT32_INDEX_SIGNAL_FLAG,
      SIGNAL_RESET_AND_PLAY
    );
  }

  acquireAiLock(): void {
    Atomics.store(this.controlIntView, CONTROL_INT32_INDEX_OWNER_AI, OWNER_AI);
  }

  releaseAiLock(): void {
    Atomics.store(this.controlIntView, CONTROL_INT32_INDEX_OWNER_AI, OWNER_USER);
  }

  isAiOwned(): boolean {
    return (
      Atomics.load(this.controlIntView, CONTROL_INT32_INDEX_OWNER_AI) === OWNER_AI
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  Phase 4.5 既有 API（絕對 byte offset，隱含 Track 0）─ 完整向後相容
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * 使用者觸發的參數寫入（絕對 byte offset） — 受 OWNER_AI mutex 仲裁。
   * @returns true = 寫入成功；false = 被 AI mutex 阻擋
   */
  commitParamUser(byteOffset: number, value: unknown): boolean {
    if (this.isAiOwned()) return false;
    this.commitParamInternal(byteOffset, sanitizeCommitValue(value));
    return true;
  }

  /** 系統 / AI 內部觸發的參數寫入（絕對 byte offset） — 繞過 mutex */
  commitParamSystem(byteOffset: number, value: unknown): void {
    this.commitParamInternal(byteOffset, sanitizeCommitValue(value));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  Phase 5.2 新 API（軌內定址 trackIndex + paramEnum）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * 軌內定址版本：使用者觸發寫入 — 受 OWNER_AI mutex 仲裁。
   *
   * @param trackIndex     [0, MAX_TRACKS)
   * @param paramEnumOffset 軌內偏移（PARAM_ENUM.GAIN 等）
   * @returns true = 寫入成功；false = 被 AI mutex 阻擋
   */
  commitTrackParamUser(
    trackIndex: number,
    paramEnumOffset: number,
    value: unknown
  ): boolean {
    if (this.isAiOwned()) return false;
    const byteOffset = getTrackOffset(trackIndex, paramEnumOffset);
    this.commitParamInternal(byteOffset, sanitizeCommitValue(value));
    return true;
  }

  /** 軌內定址版本：系統 / AI 觸發寫入 — 繞過 mutex */
  commitTrackParam(
    trackIndex: number,
    paramEnumOffset: number,
    value: unknown
  ): void {
    const byteOffset = getTrackOffset(trackIndex, paramEnumOffset);
    this.commitParamInternal(byteOffset, sanitizeCommitValue(value));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  內部統一寫入 — 區段越界檢查 + 寬域 clamp + 路徑特化
  // ═══════════════════════════════════════════════════════════════════════════
  private commitParamInternal(byteOffset: number, value: number): void {
    if (!Number.isInteger(byteOffset)) {
      throw new RangeError(
        `[SemanticBridge] commitParam: byteOffset ${byteOffset} 必須為整數`
      );
    }
    if (byteOffset < PARAMETER_REGION_START_BYTE) {
      throw new RangeError(
        `[SemanticBridge] commitParam: byteOffset ${byteOffset} < PARAMETER_REGION_START_BYTE ${PARAMETER_REGION_START_BYTE}；` +
          `禁止寫入 TELEMETRY/CONTROL 區段以避免跨 thread 數據競爭`
      );
    }
    if (byteOffset >= PARAMETER_REGION_END_BYTE) {
      throw new RangeError(
        `[SemanticBridge] commitParam: byteOffset ${byteOffset} >= PARAMETER_REGION_END_BYTE ${PARAMETER_REGION_END_BYTE}`
      );
    }
    if ((byteOffset & 0x3) !== 0) {
      throw new RangeError(
        `[SemanticBridge] commitParam: byteOffset ${byteOffset} 不是 4-byte aligned`
      );
    }

    const safe = Number.isFinite(value) ? value : 0.0;

    // 軌內 PARAM_ENUM 偏移（用於路徑特化判斷）— byteOffset 模 stride
    const trackRelativeByte =
      (byteOffset - PARAMETER_REGION_START_BYTE) % TRACK_STRIDE_BYTES;
    const paramEnumOffset = trackRelativeByte;

    // ── GATE：強制 Atomics.store（跨 thread happens-before）──────────────
    if (paramEnumOffset === PARAM_ENUM.GATE) {
      const open = safe > 0.5 ? 1.0 : 0.0;
      const intIdx = byteOffset >> 2;
      Atomics.store(
        this.controlIntView,
        intIdx,
        this.gateAtomicCodec.encode(open)
      );
      return;
    }

    // ── FREQ：物理範圍 clamp 20 Hz ~ 20 kHz ───────────────────────────────
    if (paramEnumOffset === PARAM_ENUM.FREQ) {
      const f = Math.max(20.0, Math.min(20000.0, safe));
      this.dataView.setFloat32(byteOffset, f, true);
      return;
    }

    // ── VELOCITY：[0, 1] clamp ────────────────────────────────────────────
    if (paramEnumOffset === PARAM_ENUM.VELOCITY) {
      const v = Math.max(0.0, Math.min(1.0, safe));
      this.dataView.setFloat32(byteOffset, v, true);
      return;
    }

    // ── DRIVE：[1.0, 5.0] soft-clip clamp ─────────────────────────────────
    if (paramEnumOffset === PARAM_ENUM.DRIVE) {
      const d = Math.max(1.0, Math.min(5.0, safe));
      this.dataView.setFloat32(byteOffset, d, true);
      return;
    }

    // ── IS_DRUM：[0, 1] clamp ─────────────────────────────────────────────
    if (paramEnumOffset === PARAM_ENUM.IS_DRUM) {
      const d = safe >= 0.5 ? 1.0 : 0.0;
      this.dataView.setFloat32(byteOffset, d, true);
      return;
    }

    // ── DRUM_TYPE：[0, 2] clamp ───────────────────────────────────────────
    if (paramEnumOffset === PARAM_ENUM.DRUM_TYPE) {
      const d = Math.max(0.0, Math.min(2.0, Math.round(safe)));
      this.dataView.setFloat32(byteOffset, d, true);
      return;
    }

    const clamped = Math.max(VALUE_CLAMP_MIN, Math.min(VALUE_CLAMP_MAX, safe));
    this.dataView.setFloat32(byteOffset, clamped, true);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  演奏 API（與 OWNER_AI mutex 正交）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * triggerNote — 觸發指定軌道的音符（FREQ + VELOCITY + GATE=1）
   *
   * @param freqHz       目標頻率 Hz（C++ 端會做 5ms IIR 平滑 + 6 kHz aliasing guard）
   * @param velocity01   [0, 1] 力度
   * @param trackIndex   [0, MAX_TRACKS)；預設 0（KB/MIDI 監聽軌）
   */
  triggerNote(freqHz: number, velocity01: number, trackIndex: number = 0): void {
    if (!isValidTrackIndex(trackIndex)) {
      console.warn(
        `[SemanticBridge] triggerNote: 無效 trackIndex ${trackIndex}，忽略`
      );
      return;
    }

    let f = Number.isFinite(freqHz) ? freqHz : 440.0;
    f = Math.max(20.0, Math.min(20000.0, f));
    this.dataView.setFloat32(
      getTrackOffset(trackIndex, PARAM_ENUM.FREQ),
      f,
      true
    );

    let v = sanitizeCommitValue(velocity01);
    v = Math.max(0.0, Math.min(1.0, v));
    this.dataView.setFloat32(
      getTrackOffset(trackIndex, PARAM_ENUM.VELOCITY),
      v,
      true
    );

    Atomics.store(
      this.controlIntView,
      this.gateIntIndexByTrack[trackIndex] as number,
      this.gateAtomicCodec.encode(1.0)
    );
  }

  /** releaseNote — 釋放指定軌道的 GATE（envelope 進入 release 段） */
  releaseNote(trackIndex: number = 0): void {
    if (!isValidTrackIndex(trackIndex)) return;
    Atomics.store(
      this.controlIntView,
      this.gateIntIndexByTrack[trackIndex] as number,
      this.gateAtomicCodec.encode(0.0)
    );
  }

  /**
   * panicAllTracks — 所有軌道 GATE → 0（停止所有發聲）
   *
   * 用於 Web MIDI panic / KbController.panic / 引擎 stop 等場景。
   * 不影響音色參數 (GAIN/CUTOFF/...)，只切斷 envelope。
   */
  panicAllTracks(): void {
    for (let t = 0; t < MAX_TRACKS; t++) {
      Atomics.store(
        this.controlIntView,
        this.gateIntIndexByTrack[t] as number,
        this.gateAtomicCodec.encode(0.0)
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  Phase 3 Vibe Preset API — 寫入 Track 0（監聽軌）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * applyVibe — 線性向量內插 5 個維度，寫入 Track 0。
   * @returns true = 寫入成功；false = 被 AI mutex 阻擋
   */
  applyVibe(vibeA: VibeName, vibeB: VibeName, intensity: number): boolean {
    if (!Number.isFinite(intensity)) {
      throw new TypeError(
        `[SemanticBridge] applyVibe: intensity ${String(intensity)} 不是 finite`
      );
    }
    if (this.isAiOwned()) return false;

    const t = Math.max(0, Math.min(1, intensity));
    const a = VIBE_PRESETS[vibeA];
    const b = VIBE_PRESETS[vibeB];

    for (let i = 0; i < VIBE_DIMENSIONS.length; i++) {
      const dim = VIBE_DIMENSIONS[i] as VibeDimension;
      const interpolated = a[dim] * (1 - t) + b[dim] * t;
      // 寫入 Track 0
      this.commitTrackParam(0, VIBE_DIM_TO_PARAM_ENUM[dim], interpolated);
    }
    return true;
  }

  /** applyPreset — applyVibe 單一座標捷徑（intensity = 0） */
  applyPreset(vibe: VibeName): boolean {
    return this.applyVibe(vibe, vibe, 0);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  Phase 4 — Generative Compiler（單一 vibe 寫入 Track 0）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * compileGenerativeVibe — Phase 4 5 維 AI 編譯（隱含 Track 0）。
   *
   * 取得 OWNER_AI lock 後，將 5 維連續座標寫入 Track 0 監聽軌。
   * lock 不自動釋放，使用者需主動 releaseAiLock()。
   */
  compileGenerativeVibe(vibe: GenerativeVibe): void {
    if (vibe === null || typeof vibe !== "object") {
      throw new TypeError(
        "[SemanticBridge] compileGenerativeVibe: vibe 不是 object"
      );
    }
    this.acquireAiLock();
    this.commitTrackParam(0, PARAM_ENUM.GAIN,        vibe.targetGain);
    this.commitTrackParam(0, PARAM_ENUM.CUTOFF,      vibe.targetCutoff);
    this.commitTrackParam(0, PARAM_ENUM.FILTER_MODE, vibe.filterMode);
    this.commitTrackParam(0, PARAM_ENUM.RELEASE_MS,  vibe.releaseMs);
    this.commitTrackParam(0, PARAM_ENUM.NOISE_MIX,   vibe.noiseMix);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  Phase 5.1 — DAW Track Synth Params 寫入（per-track）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * compileTrackVibe — 將 DAWSession track 的 synthParams 寫入指定軌。
   *
   * 與 compileGenerativeVibe 不同：此方法 NOT 取得 AI lock — 因為 DAW playback
   * 是 「使用者動作」，多軌排程時可能跨 4 軌並行寫入，AI lock 不適用。
   * 若 OWNER_AI 持有 lock，呼叫端應先 releaseAiLock()。
   */
  compileTrackVibe(trackIndex: number, params: TrackSynthParams): void {
    if (!isValidTrackIndex(trackIndex)) {
      console.warn(
        `[SemanticBridge] compileTrackVibe: 無效 trackIndex ${trackIndex}`
      );
      return;
    }
    if (params === null || typeof params !== "object") {
      throw new TypeError(
        "[SemanticBridge] compileTrackVibe: params 不是 object"
      );
    }
    this.commitTrackParam(trackIndex, PARAM_ENUM.GAIN,        params.gain);
    this.commitTrackParam(trackIndex, PARAM_ENUM.CUTOFF,      params.cutoff);
    this.commitTrackParam(trackIndex, PARAM_ENUM.FILTER_MODE, params.filterMode);
    this.commitTrackParam(trackIndex, PARAM_ENUM.RELEASE_MS,  params.releaseMs);
    this.commitTrackParam(trackIndex, PARAM_ENUM.NOISE_MIX,   params.noiseMix);
    this.commitTrackParam(trackIndex, PARAM_ENUM.DRIVE,       params.drive);
    this.commitTrackParam(trackIndex, PARAM_ENUM.IS_DRUM,     params.isDrum);
    this.commitTrackParam(trackIndex, PARAM_ENUM.DRUM_TYPE,   params.drumType);
  }
}
