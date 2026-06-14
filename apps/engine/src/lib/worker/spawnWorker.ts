import type { StartDspMessage } from "@sae/dsp-protocol";

/**
 * Worker 派生輔助函式
 *
 * 將 SAB 與 controlPort 透過 Transferable List 移交給 Worker。
 * controlPort 一旦轉移即從主 thread 失去所有權，所有後續通訊由 Worker 持有。
 *
 * 注意：Worker 路徑為 /workers/thermal-safe-audio-worker.js (絕對路徑，
 * 由 Next.js public 目錄直接 serve)。我們刻意不走 bundler 的 Worker import 機制，
 * 因為：
 *   1. Phase 2 將載入 wasm 檔案，純 JS worker 配合手動 fetch wasm 比較單純
 *   2. 確保 worker 檔案 byte-for-byte 受我們控制，不被 Turbopack 優化破壞
 *   3. CSP / COEP 標頭由 next.config.ts 對 /workers/ 路徑顯式注入
 *
 * 回傳建立好的 Worker 實例，呼叫端負責持有並在 unmount 時 .terminate()。
 */

const WORKER_URL = "/workers/thermal-safe-audio-worker.js";

export function spawnThermalSafeWorker(args: {
  readonly sab: SharedArrayBuffer;
  readonly controlPort: MessagePort;
}): Worker {
  const worker = new Worker(WORKER_URL, {
    type: "classic",
    name: "thermal-safe-audio-worker",
    credentials: "same-origin",
  });

  const startMessage: StartDspMessage = {
    type: "START_DSP",
    sab: args.sab,
    controlPort: args.controlPort,
  };

  worker.postMessage(startMessage, [args.controlPort]);

  return worker;
}
