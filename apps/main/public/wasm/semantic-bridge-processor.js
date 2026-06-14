/* eslint-disable */
/**
 * =============================================================================
 *  Semantic Audio Engine — Phase 2.1 WASM 旁路處理器
 *  semantic-bridge-processor.js
 *
 *  主站 (:3000) 單體 WASM AudioWorklet 橋接器。
 *  WASM 二進位 SSOT：/wasm/dsp_core.wasm（主執行緒 compileStreaming 後傳入 wasmModule）
 *
 *  AudioWorkletProcessor 在此架構中的【唯一職責】：
 *    1. 將 inputs[0][0] 以 native bulk memcpy 寫入 WASM 線性記憶體 (wasmInputView)
 *    2. 從 paramBuffer 讀取最新 target_gain (SAB → Atomics.load；ArrayBuffer → 一般讀取)
 *    3. 將 target_gain 寫入 WASM param 視圖 (wasmParamView)
 *    4. 觸發 wasm.exports.process_audio_block(N) — C++ 內部完成所有迴圈
 *    5. 將 WASM 輸出視圖 (wasmOutputView) 以 native bulk memcpy 寫回 outputs[0][0]
 *
 *  ─── 絕對紅線 (.cursorrules) ───
 *   1. process() 內絕對禁止 for/while/forEach/map 對音訊樣本陣列迭代。
 *      所有 sample-level 運算必須發生在 WASM (dsp_core.wasm)。
 *      唯一允許的「集合操作」是 TypedArray.set() 與 .subarray()，
 *      它們在 V8 / SpiderMonkey 內部以 SIMD memcpy 實作，無 GC 壓力。
 *
 *   2. process() 內絕對禁止 new 任何物件。所有 view / scratch buffer
 *      必須在 constructor 中預分配並儲存於 this.* (Zero-Alloc Hot Path)。
 *
 *   3. UI/DSP 嚴格解耦：本檔案不直接接收 React state，
 *      所有控制訊號透過 paramBuffer (SAB/ArrayBuffer) 與 port 進入。
 *
 *   4. AI 大腦輸出的「相對 offset」與「Anti-goal 約束」必須在 JS 上層
 *      （Phase 3 加入 SemanticBridge）轉換為「絕對 target_gain」後，
 *      再透過 SET_TARGET_GAIN 訊息餵入此處理器。本檔案不負責語意層。
 *
 *  ─── Phase 2.1 雙模記憶體 ───
 *   • SAB 模式 (COI 啟用)：paramBuffer 為 SharedArrayBuffer。
 *     主執行緒以 Atomics.store 寫入；本處理器以 Atomics.load 讀取。
 *     IEEE-754 浮點透過 bit-cast 與 Int32Array 配合，保證跨 thread 無 torn-read。
 *   • postMessage 模式 (COI 未啟用)：paramBuffer 為 ArrayBuffer。
 *     主執行緒透過 port 派送；本處理器於 onmessage 寫入 paramView。
 *
 *  ─── 動態指標映射 ───
 *   嚴禁在 JS 側寫死任何記憶體偏移量。
 *   實例化 WASM 後立即呼叫 get_input_ptr / get_output_ptr / get_param_ptr，
 *   以 Float32Array(memory.buffer, byteOffset, length) 建立永久 view。
 *   ALLOW_MEMORY_GROWTH=0 + MAXIMUM_MEMORY=INITIAL_MEMORY 確保 buffer 永不重新配置。
 * =============================================================================
 */

"use strict";

const WASM_URL = "/wasm/dsp_core.wasm";
const PROCESSOR_NAME = "semantic-bridge-processor";

// ─────────────────────────────────────────────────────────────────────────────
//  Phase 4.5 SAB 佈局常數（必須與 packages/dsp-protocol/dsp_parameters.ts 同步）
//
//  ⚠️ MEMORY_MAP 是「主 SSOT」位於 dsp_parameters.ts。AudioWorkletGlobalScope
//      不支援 ES module import，因此本檔以 byte offset 等價值硬編碼。
//
//  ⚠️ 維護紀律：任何修改必須同步在三處：
//      1. packages/dsp-protocol/src/dsp_parameters.ts (MEMORY_MAP，主 SSOT)
//      2. apps/engine/public/workers/wasm-bypass-processor.js (此處)
//      3. apps/engine/src/dsp/dsp_core.cpp (g_param_buffer 順序)
// ─────────────────────────────────────────────────────────────────────────────

// ─── TELEMETRY 區段 (worklet 寫入；對應 MEMORY_MAP.TELEMETRY) ──────────────
//   byte 0  → int32 index 0 : RATIO_SCALED  (MEMORY_MAP.TELEMETRY.RATIO_SCALED)
//   byte 4  → int32 index 1 : BUFFER_FILL   (MEMORY_MAP.TELEMETRY.BUFFER_FILL)
const TELEMETRY_INDEX_RATIO_SCALED = 0;
const TELEMETRY_INDEX_BUFFER_FILL = 1;
const TELEMETRY_RATIO_SCALE = 1e9;

// ─── PARAMETER 區段 (worklet 讀取；對應 MEMORY_MAP.PARAMETER) ─────────────
//
// Phase 5.2+ 4-Track Polyphony（Phase 6.4 擴充 isDrum/drumType → 11 floats/軌）：
//   PARAMETER 區段從 byte 64 起，4 軌 × 44 bytes/軌 = 176 bytes 連續。
//   軌間以 stride 排列，軌內 11 floats（GAIN…DRIVE, IS_DRUM, DRUM_TYPE）。
//
//   WASM g_param_buffer[44] 接收完整連續 4 軌 × 11 floats，
//   C++ 端以 g_param_buffer[track*11 + paramEnum] 訪問。
//
// 鐵律：worklet 在 process Step A 用單次 TypedArray.set(subarray)：
//       SAB[16 .. 16+44) → WASM[0..44)
const PARAM_REGION_INT32_START = 16;  // = byte 64 / 4 (PARAMETER_REGION_START_BYTE)

// 連續轉發 44 floats = 4 軌 × 11 params/軌（同步 dsp_parameters.ts PARAMETER_FORWARD_COUNT）
const PARAM_FORWARD_COUNT = 44;

// Track 0 GAIN（legacy SET_TARGET_GAIN postMessage fallback 用）
const TRACK0_GAIN_INT32_INDEX = 16;

// ─── CONTROL 區段 (byte 32-63, int32 index 8-15) ──────────────────────────
//   • OWNER_AI (index 9)：純粹仲裁主 thread 內 AI vs 使用者寫入，worklet 不存取
//   • SIGNAL_FLAG (index 8)：RESET_AND_PLAY 信號 — worklet 在 process() Step A 後
//     以 Atomics.exchange 攔截（原子讀取並清零），若為 1 則呼叫 WASM set_reset_flag(1)
const CONTROL_SIGNAL_FLAG_INT32_INDEX = 8; // = MEMORY_MAP.CONTROL.SIGNAL_FLAG >> 2
const SIGNAL_RESET_AND_PLAY = 1;

// ─────────────────────────────────────────────────────────────────────────────
//  最小 WASI Shim — STANDALONE_WASM 編譯產物的系統呼叫攔截
//
//  說明：functions 不可結構化克隆，因此無法透過 processorOptions 傳入。
//  WASI stub 必須在 worklet 端硬編碼。被呼叫到代表 DSP 邏輯有 bug。
// ─────────────────────────────────────────────────────────────────────────────
function buildMinimalImports() {
  const noop0 = function () { return 0; };
  return {
    wasi_snapshot_preview1: {
      proc_exit: function (code) {
        console.warn("[WASM-CORE] WASI Exit:", code);
      },
      fd_write: function () {
        console.warn("[WASM-CORE] WASI fd_write");
        return 0;
      },
      fd_close: noop0,
      fd_seek: noop0,
      fd_read: noop0,
      fd_fdstat_get: noop0,
      args_get: noop0,
      args_sizes_get: noop0,
      environ_get: noop0,
      environ_sizes_get: noop0,
      clock_time_get: noop0,
      random_get: noop0,
    },
    env: {
      // 防禦性：即使 ALLOW_MEMORY_GROWTH=0，部分 emcc 版本仍會生成此 import
      emscripten_notify_memory_growth: function () {},
      // abort 被呼叫代表 DSP 內部嚴重錯誤，靜默抑制以免打斷 AudioWorklet 排程
      abort: function () {},
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  主處理器類別
// ─────────────────────────────────────────────────────────────────────────────
class SemanticBridgeProcessor extends AudioWorkletProcessor {
  /**
   * @param {AudioWorkletNodeOptions} options
   *   options.processorOptions.wasmModule       — WebAssembly.Module（必需）
   *   options.processorOptions.sab               — SharedArrayBuffer（必需，256-byte 遙測 + 佈局）
   *   options.processorOptions.unifiedBuffer    — 與 sab 同一 buffer（WASM param 轉發）
   *   options.processorOptions.smoothMs         — IIR 平滑時間常數，預設 5ms
   *   options.processorOptions.mode             — "sab" | "postmessage"
   */
  constructor(options) {
    super();

    // ── 預先宣告所有 this.* 欄位（避免 V8 hidden class 後續突變）─────────
    this.broken = false;
    this.exports = null;
    this.heap = null;

    // WASM 線性記憶體 views
    this.wasmInputView = null;
    this.wasmOutputView = null;
    this.wasmParamView = null;

    // Phase 3 統一 SAB views
    this.sabView = null;        // processorOptions.sab — UI 遙測 slot 0 (UPDATE_NOTE)
    this.sabViewI32 = null;     // SAB 模式才有 (Atomics 跨 thread 一致性)
    this.sabViewF32 = null;     // 兩模式都有 (worklet 內寫入唯讀路徑)

    this.blockSize = 128;
    this.mode = "postmessage";

    // 合成器模式：無外部 input 時餵入靜音 block（零分配）
    this.silenceInputView = new Float32Array(this.blockSize);

    // bit-cast scratch（constructor 中預分配，process 內絕對不再 new）
    this.scratchF32 = new Float32Array(1);
    this.scratchI32 = new Int32Array(this.scratchF32.buffer);

    const opts = (options && options.processorOptions) || {};

    // ── 1. 驗證 WASM Module ───────────────────────────────────────────────
    if (!opts.wasmModule || !(opts.wasmModule instanceof WebAssembly.Module)) {
      this._fatal(
        "processorOptions.wasmModule 必須為已編譯的 WebAssembly.Module；" +
          "請在主 thread 用 WebAssembly.compileStreaming(...) 後傳入"
      );
      return;
    }

    // ── 2. 驗證 processorOptions.sab ──────────────────────────────────────
    const sabBuffer = opts.sab;
    if (
      typeof SharedArrayBuffer === "undefined" ||
      !(sabBuffer instanceof SharedArrayBuffer)
    ) {
      this._fatal("processorOptions.sab 必須為 SharedArrayBuffer");
      return;
    }
    if (sabBuffer.byteLength < 256) {
      this._fatal(
        "processorOptions.sab 至少需要 256 bytes，實際: " + sabBuffer.byteLength
      );
      return;
    }
    this.sabView = new Int32Array(sabBuffer);

    // ── 3. 驗證 Phase 3 unifiedBuffer（與 sab 同一 buffer）────────────────
    const unifiedBuffer = opts.unifiedBuffer;
    const isSAB =
      typeof SharedArrayBuffer !== "undefined" &&
      unifiedBuffer instanceof SharedArrayBuffer;
    const isAB = unifiedBuffer instanceof ArrayBuffer;
    if (!isSAB && !isAB) {
      this._fatal(
        "processorOptions.unifiedBuffer 必須為 SharedArrayBuffer 或 ArrayBuffer"
      );
      return;
    }
    if (unifiedBuffer.byteLength < 256) {
      this._fatal(
        "unifiedBuffer 至少需要 256 bytes (Phase 5.2 4-Track SAB 佈局)，實際: " +
          unifiedBuffer.byteLength
      );
      return;
    }
    this.mode = isSAB ? "sab" : "postmessage";

    // 建立 view（SAB 模式同時建 i32 用於 Atomics）
    this.sabViewF32 = new Float32Array(unifiedBuffer);
    if (isSAB) {
      this.sabViewI32 = new Int32Array(unifiedBuffer);
    }

    // ── 4. 同步實例化 WASM（AudioWorklet 啟動期允許同步呼叫）──────────────
    let instance;
    try {
      instance = new WebAssembly.Instance(opts.wasmModule, buildMinimalImports());
    } catch (err) {
      this._fatal(
        "WebAssembly 實例化失敗: " +
          (err && err.message ? err.message : String(err))
      );
      return;
    }

    this.exports = instance.exports;

    // ── 4. 驗證必要 exports（snake_case，與 dsp_core.cpp 一致）────────────
    const REQUIRED = [
      "init",
      "process_audio_block",
      "get_input_ptr",
      "get_output_ptr",
      "get_param_ptr",
      "get_block_size",
      "get_param_count",
      // Phase 2.3 telemetry exports
      "get_resample_ratio",
      "get_buffer_fill_level",
      "set_start_beat_scaled",
      "set_gate_open",
    ];
    for (let i = 0; i < REQUIRED.length; i++) {
      const name = REQUIRED[i];
      if (typeof this.exports[name] !== "function") {
        this._fatal("WASM export 缺失: " + name);
        return;
      }
    }
    if (
      !this.exports.memory ||
      !(this.exports.memory instanceof WebAssembly.Memory)
    ) {
      this._fatal("WASM export memory 不是 WebAssembly.Memory 實例");
      return;
    }

    // ── 5. 取得 linear memory（永久有效；MAXIMUM_MEMORY=INITIAL_MEMORY 鎖死位址）
    this.heap = this.exports.memory.buffer;

    // ── 6. 初始化 DSP（採用 AudioWorkletGlobalScope 的 sampleRate）─────────
    const smoothMs =
      typeof opts.smoothMs === "number" && isFinite(opts.smoothMs)
        ? opts.smoothMs
        : 5.0;
    try {
      this.exports.init(sampleRate, smoothMs);
    } catch (err) {
      this._fatal(
        "WASM init() 失敗: " +
          (err && err.message ? err.message : String(err))
      );
      return;
    }

    // ── 7. 動態指標映射（嚴禁 hardcoded offset）──────────────────────────
    this.blockSize = this.exports.get_block_size() | 0;
    const paramCount = this.exports.get_param_count() | 0;

    const inByteOffset = this.exports.get_input_ptr() | 0;
    const outByteOffset = this.exports.get_output_ptr() | 0;
    const paramByteOffset = this.exports.get_param_ptr() | 0;

    // 邊界保護：byte offset 必須 4-byte 對齊（Float32 要求），且不可越界
    const heapLen = this.heap.byteLength;
    if (
      (inByteOffset & 3) !== 0 ||
      (outByteOffset & 3) !== 0 ||
      (paramByteOffset & 3) !== 0 ||
      inByteOffset < 0 ||
      outByteOffset < 0 ||
      paramByteOffset < 0 ||
      inByteOffset + this.blockSize * 4 > heapLen ||
      outByteOffset + this.blockSize * 4 > heapLen ||
      paramByteOffset + paramCount * 4 > heapLen
    ) {
      this._fatal(
        "WASM buffer offset 對齊或越界異常 | in=" + inByteOffset +
          " out=" + outByteOffset +
          " param=" + paramByteOffset +
          " heap=" + heapLen
      );
      return;
    }

    // 永久 view — 整個 worklet 生命週期僅在此處 new 一次
    this.wasmInputView = new Float32Array(this.heap, inByteOffset, this.blockSize);
    this.wasmOutputView = new Float32Array(this.heap, outByteOffset, this.blockSize);
    this.wasmParamView = new Float32Array(this.heap, paramByteOffset, paramCount);

    // ── 8. Phase 5.2+ — 把 SAB PARAMETER 區段 36 個 float（4 軌 × 9）整塊 memcpy 進 WASM
    //    與 process() Step A 同路徑；主執行緒 SemanticBridge 以 DataView.setFloat32
    //    寫入；worklet 以 Float32Array 讀取（單一 4-byte 對齊讀取在硬體上原子）。
    this.wasmParamView.set(
      this.sabViewF32.subarray(
        PARAM_REGION_INT32_START,
        PARAM_REGION_INT32_START + PARAM_FORWARD_COUNT
      ),
      0
    );

    // ── 9. 接收主 thread 的控制訊號（fallback / 額外指令）───────────────
    this.port.onmessage = this._onPortMessage.bind(this);

    // ── 10. 通知主 thread：processor 已準備就緒 ────────────────────────────
    this.port.postMessage({
      type: "PROCESSOR_READY",
      processor: PROCESSOR_NAME,
      wasmUrl: WASM_URL,
      blockSize: this.blockSize,
      sampleRate: sampleRate,
      smoothMs: smoothMs,
      mode: this.mode,
      paramCount: paramCount,
    });
  }

  /**
   * 控制訊號入口（postMessage 模式或非即時指令）
   *
   *   { type: "UPDATE_NOTE", trackId, noteId, startBeat }  PianoRoll 音符時間更新
   *   { type: "SET_TARGET_GAIN", value: number }   寫入 paramView (fallback 路徑)
   *   { type: "RESET" }                            重置 IIR state
   */
  _onPortMessage(event) {
    const data = event.data;
    if (data === null || typeof data !== "object") return;

    if (data.type === "UPDATE_NOTE") {
      const trackId = data.trackId;
      const noteId = data.noteId;
      const startBeat = data.startBeat;
      console.log(
        "[WASM-CORE][AudioThread] UPDATE_NOTE received",
        JSON.stringify({ trackId, noteId, startBeat })
      );
      if (
        this.sabView !== null &&
        typeof startBeat === "number" &&
        Number.isFinite(startBeat)
      ) {
        Atomics.store(this.sabView, 0, Math.floor(startBeat * 1000));
      }
      this.port.postMessage({
        type: "NOTE_UPDATED",
        trackId,
        noteId,
        startBeat,
        ack: true,
      });
      return;
    }

    if (data.type === "SET_TARGET_GAIN") {
      // Legacy postMessage fallback (pre-SemanticBridge)：直寫 SAB Track 0 GAIN
      // Phase 5.2 後主路徑為 SemanticBridge.commitParam* / commitTrackParam*（主 thread）
      const v = data.value;
      if (typeof v === "number" && Number.isFinite(v)) {
        if (this.sabViewF32 !== null) {
          this.sabViewF32[TRACK0_GAIN_INT32_INDEX] = v;
        }
        if (this.mode === "sab" && this.sabViewI32 !== null) {
          this.scratchF32[0] = v;
          Atomics.store(
            this.sabViewI32,
            TRACK0_GAIN_INT32_INDEX,
            this.scratchI32[0]
          );
        }
      }
      return;
    }

    if (data.type === "RESET") {
      if (this.exports && typeof this.exports.reset === "function") {
        try { this.exports.reset(); } catch (_e) { /* ignore */ }
      }
      return;
    }
  }

  /**
   * 致命錯誤回報：通知主 thread 並標記 broken，停止後續 process()
   */
  _fatal(reason) {
    this.broken = true;
    try {
      this.port.postMessage({ type: "PROCESSOR_ERROR", reason: reason });
    } catch (_e) {
      /* port 可能尚未就緒 */
    }
  }

  /**
   * AudioWorklet 主處理函式 — 真‧零分配熱路徑
   *
   * 約束：
   *   • 禁止 new 任何物件（會觸發 GC）
   *   • 禁止 for/while 對 sample 陣列迭代（紅線 #1）
   *   • 禁止函式呼叫導致 V8 捕獲新 closure
   *
   * 每 ~2.67ms (128 samples @ 48kHz) 由 audio render thread 呼叫。
   * 必須在 1ms 內回傳，否則整個音訊管線 underrun → 爆音。
   */
  process(inputs, outputs) {
    if (this.broken) return false;

    const input = inputs[0];
    const output = outputs[0];

    if (!output || output.length === 0) return true;
    const outCh = output[0];
    if (!outCh) return true;

    // 無輸入連結時（numberOfInputs=0 或 passthrough 未接線），
    // 仍必須驅動 WASM 合成器 — 不可 bypass 靜音 return。
    let inCh = this.silenceInputView;
    if (input && input.length > 0 && input[0] && input[0].length > 0) {
      inCh = input[0];
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Step A: SAB PARAMETER 區（byte 64 起 36×float，4 軌 × 9）→ WASM g_param_buffer
    //
    //  Phase 5.2：4-Track Polyphony stride 排列，連續 32 floats。
    //  單次 TypedArray.set 將 SAB[16 .. 16+32) 整塊 memcpy 至 WASM[0..32)。
    //
    //  主執行緒 SemanticBridge 以 DataView.setFloat32(little-endian) 寫入 PARAM 區；
    //  此處以同一 buffer 的 Float32Array 讀取，硬體層 4-byte 對齊讀取為原子操作。
    // ─────────────────────────────────────────────────────────────────────
    if (this.sabViewF32 !== null) {
      this.wasmParamView.set(
        this.sabViewF32.subarray(
          PARAM_REGION_INT32_START,
          PARAM_REGION_INT32_START + PARAM_FORWARD_COUNT
        ),
        0
      );
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Step A.2: startBeat (SAB int32 index 0) → set_start_beat_scaled
    //  Ignition sine only; Phase 5.2 polyphony ignores this slot.
    // ─────────────────────────────────────────────────────────────────────
    if (
      this.sabViewI32 !== null &&
      typeof this.exports.set_start_beat_scaled === "function"
    ) {
      const beatScaled = Atomics.load(this.sabViewI32, 0);
      this.exports.set_start_beat_scaled(beatScaled);
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Step A.3: Ignition Gate (SAB int32 index 1) → set_gate_open
    //  Phase 5.2 polyphony: no-op on mix bus (AI uses per-track PARAM GATE via
    //  engine SemanticBridge triggerNote). Only affects synthesizer_render_block
    //  when DSP_IGNITION_SINE_ONLY=1. Do not overwrite index 1 in Step E.
    // ─────────────────────────────────────────────────────────────────────
    if (
      this.sabViewI32 !== null &&
      typeof this.exports.set_gate_open === "function"
    ) {
      const gate = Atomics.load(this.sabViewI32, 1);
      this.exports.set_gate_open(gate);
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Step A.1: RESET_AND_PLAY 信號攔截
    //
    //  主執行緒 SemanticBridge.signalResetAndPlay() 以 Atomics.store 將
    //  CONTROL.SIGNAL_FLAG (int32 index 8) 設為 1。
    //  此處用 Atomics.exchange（原子讀取並同步清零）確保僅觸發一次。
    //  若偵測到信號，透過 WASM set_reset_flag(1) 通知 C++ 在本 block 開頭
    //  執行 VoiceState + ring buffer 全狀態歸零。
    // ─────────────────────────────────────────────────────────────────────
    if (this.mode === "sab" && this.sabViewI32 !== null) {
      const flag = Atomics.exchange(
        this.sabViewI32,
        CONTROL_SIGNAL_FLAG_INT32_INDEX,
        0
      );
      if (
        flag === SIGNAL_RESET_AND_PLAY &&
        typeof this.exports.set_reset_flag === "function"
      ) {
        this.exports.set_reset_flag(1);
      }
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Step B: AudioWorklet input → WASM linear memory
    //          TypedArray.set() 是 V8 內部 SIMD memcpy，無 JS 迴圈、無 GC
    // ─────────────────────────────────────────────────────────────────────
    this.wasmInputView.set(inCh);

    // ─────────────────────────────────────────────────────────────────────
    //  Step C: 觸發 WASM 內的 sample-level DSP
    //          IIR 平滑 / 64-bit 中介運算 / 軟飽和 AGC 全部在 C++ 完成
    //          target_gain 已在 Step A 寫入 g_param_buffer[0]
    // ─────────────────────────────────────────────────────────────────────
    this.exports.process_audio_block(this.blockSize);

    // ─────────────────────────────────────────────────────────────────────
    //  Step D: WASM linear memory → AudioWorklet output
    // ─────────────────────────────────────────────────────────────────────
    outCh.set(this.wasmOutputView);

    // ─────────────────────────────────────────────────────────────────────
    //  Step E: PI Telemetry — Ignition MVP 暫停
    //
    //  index 0: startBeat×1000 (UI / UPDATE_NOTE)
    //  index 1: Ignition Gate (UI pointerDown/Up)
    //  不寫入 BUFFER_FILL，避免覆蓋 Gate。
    // ─────────────────────────────────────────────────────────────────────

    return true;
  }
}

registerProcessor(PROCESSOR_NAME, SemanticBridgeProcessor);
