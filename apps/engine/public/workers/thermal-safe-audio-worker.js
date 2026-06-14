/* eslint-disable */
/**
 * thermal-safe-audio-worker.js — Phase 1 SAB 同步骨架
 *
 * 這支 Worker 是 Semantic Audio Engine 的真正心臟。
 * 它的唯一職責是「安全且可預測地等待 UI 派發訊號」，
 * 在 Phase 2 才會接上 WASM DSP 核心執行 sample-level 運算。
 *
 * ---------------------------------------------------------------
 * 絕對紅線 (Hard Constraints from .cursorrules)
 * ---------------------------------------------------------------
 *  1) 此檔案禁止以 JS for/while 迴圈處理任何音訊樣本陣列。
 *     主迴圈僅用於協調 Atomics.wait，不負責 sample-level 運算。
 *
 *  2) 唯一允許的阻塞 API 是 Atomics.wait。
 *     禁止 setTimeout(0)、setInterval、while(true){...} 純自旋鎖、
 *     requestAnimationFrame 等任何 busy-wait 寫法，
 *     因為它們會讓行動裝置 CPU 滿載觸發 Thermal Throttling 進而爆音。
 *
 *  3) 若 Phase 2 接入 WASM，sample-level 迴圈必須發生在 WASM 內部，
 *     此檔案僅以 wasm.exports.process_audio_block(...) 一行呼叫驅動。
 *
 *  4) 所有 SAB 存取必須透過 Atomics.* (load/store/wait/notify)，
 *     禁止直接 sharedState[i] = x，避免 data race。
 *
 * ---------------------------------------------------------------
 * 共享記憶體佈局 (與 @sae/dsp-protocol/sabLayout.ts 同步)
 * ---------------------------------------------------------------
 *  index 0: SIGNAL       (0=idle, 1=pending)
 *  index 1: READ_INDEX   (Phase 2 ring buffer)
 *  index 2: WRITE_INDEX  (Phase 2 ring buffer)
 *
 * 注意：Worker 是 classic 類型 (非 module)，因此無法 import；
 * 常數在此處硬編碼，並透過 protocol package 的 type guard 在編譯期保證一致。
 */

"use strict";

const STATES = Object.freeze({
  SIGNAL: 0,
  READ_INDEX: 1,
  WRITE_INDEX: 2,
});

const SAB_INT32_LENGTH = 3;
const SAB_BYTE_LENGTH = SAB_INT32_LENGTH * Int32Array.BYTES_PER_ELEMENT;
const TIMEOUT_MS = 1000;
const MAX_TIMEOUTS_BEFORE_ALERT = 5;

let running = false;
let sharedState = null;
let controlPort = null;

self.onmessage = function handleEngineMessage(event) {
  const data = event.data;
  if (data === null || typeof data !== "object") return;

  if (data.type === "START_DSP") {
    if (running) {
      postWorkerError("duplicate START_DSP ignored");
      return;
    }

    if (!(data.sab instanceof SharedArrayBuffer)) {
      postWorkerError("START_DSP.sab is not a SharedArrayBuffer");
      return;
    }

    if (data.sab.byteLength !== SAB_BYTE_LENGTH) {
      postWorkerError(
        "SAB byteLength mismatch: got " +
          String(data.sab.byteLength) +
          ", expected " +
          String(SAB_BYTE_LENGTH)
      );
      return;
    }

    if (!(data.controlPort instanceof MessagePort)) {
      postWorkerError("START_DSP.controlPort is not a MessagePort");
      return;
    }

    sharedState = new Int32Array(data.sab);
    controlPort = data.controlPort;

    // ── IoC 訊號路徑：controlPort.onmessage 處理來自主站的 WAKEUP ──────────
    // 新架構（IoC）下，主站不再持有 SAB，無法直接 Atomics.notify。
    // 改由 port1.postMessage({ type: "WAKEUP" }) → port2（此 controlPort）→ onmessage。
    // Worker 收到後在自身執行 Atomics.store/notify，驅動 thermal-safe 迴圈。
    //
    // 訊號路徑：Main(port1) → WAKEUP → Worker(port2/controlPort) → Atomics.notify
    // 這是跨域邊界下的唯一合法 lock-free 等價路徑（Phase 1 IoC）。
    controlPort.onmessage = function handleControlPortMessage(event) {
      var msg = event.data;
      if (msg === null || typeof msg !== "object") return;

      if (msg.type === "WAKEUP") {
        // 主站已無法直接 Atomics.notify（不持有 SAB），由 Worker 代為執行
        if (sharedState !== null) {
          Atomics.store(sharedState, STATES.SIGNAL, 1);
          Atomics.notify(sharedState, STATES.SIGNAL, 1);
        }
        return;
      }

      if (msg.type === "SHUTDOWN") {
        requestShutdown();
        return;
      }
    };

    self.postMessage({ type: "WORKER_STARTED" });

    postToControlPort({
      type: "ENGINE_READY",
      timestamp: Date.now(),
    });

    running = true;
    runThermalSafeLoop();
    return;
  }

  if (data.type === "SHUTDOWN") {
    requestShutdown();
    return;
  }
};

self.onmessageerror = function () {
  postWorkerError("worker received unserialisable message");
};

/**
 * 主迴圈 — 唯一阻塞點是 Atomics.wait。
 *
 * 流程：
 *   1. wait(SIGNAL, 0, TIMEOUT_MS) — 若 SIGNAL=0 則 OS 級休眠至 notify 或 timeout
 *   2. 'ok'         → 主站已 notify，重置 SIGNAL=0，呼叫 onSignal() (Phase 2 接 WASM)
 *   3. 'not-equal'  → SIGNAL 已被 store(1)，立即進入處理（避免 lost wakeup）
 *   4. 'timed-out'  → 累計心跳；達閾值上報主站，重置計數
 */
function runThermalSafeLoop() {
  let consecutiveTimeouts = 0;

  const tick = function tickOnce() {
    if (!running || sharedState === null) return;

    const status = Atomics.wait(
      sharedState,
      STATES.SIGNAL,
      0,
      TIMEOUT_MS
    );

    if (!running) return;

    if (status === "timed-out") {
      consecutiveTimeouts += 1;
      if (consecutiveTimeouts >= MAX_TIMEOUTS_BEFORE_ALERT) {
        postToControlPort({
          type: "ENGINE_HEARTBEAT",
          consecutiveTimeouts: consecutiveTimeouts,
          timestamp: Date.now(),
        });
        consecutiveTimeouts = 0;
      }
    } else {
      consecutiveTimeouts = 0;
      Atomics.store(sharedState, STATES.SIGNAL, 0);
      try {
        onSignal();
      } catch (err) {
        postWorkerError(
          "onSignal threw: " + (err && err.message ? err.message : String(err))
        );
        running = false;
        return;
      }
    }

    self.queueMicrotask(tick);
  };

  self.queueMicrotask(tick);
}

/**
 * Phase 2 hook 點。
 *
 * 此函式會在主站 notify 後被呼叫，整個應用的 sample-level 運算
 * 必須在這裡藉由 wasm.exports.process_audio_block(...) 完成。
 *
 * Phase 1 為 no-op，僅作為協定佔位。
 */
function onSignal() {
  // TODO Phase 2: 呼叫 WASM DSP 核心，例如：
  //   wasmInstance.exports.process_audio_block(num_samples, target_gain);
  // 此呼叫的整個 sample-level for-loop 必須在 C++/Rust 內部完成。
}

function requestShutdown() {
  if (!running) return;
  running = false;
  if (sharedState !== null) {
    Atomics.store(sharedState, STATES.SIGNAL, 1);
    Atomics.notify(sharedState, STATES.SIGNAL, 1);
  }
  if (controlPort !== null) {
    controlPort.onmessage = null;
    try {
      controlPort.close();
    } catch (_err) {
      void _err;
    }
    controlPort = null;
  }
  sharedState = null;
}

function postWorkerError(reason) {
  try {
    self.postMessage({ type: "WORKER_ERROR", reason: reason });
  } catch (_err) {
    void _err;
  }
}

function postToControlPort(message) {
  if (controlPort === null) return;
  try {
    controlPort.postMessage(message);
  } catch (_err) {
    void _err;
  }
}
