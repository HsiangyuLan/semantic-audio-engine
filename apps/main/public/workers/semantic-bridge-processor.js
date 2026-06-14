"use strict";

/**
 * semantic-bridge-processor.js
 *
 * 主站 (:3000) 輕量 AudioWorklet 佔位處理器。
 * 後續將掛載 WASM / SAB 轉發；目前僅 passthrough + MessagePort 指令路由。
 */

const PROCESSOR_NAME = "semantic-bridge-processor";

class SemanticBridgeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = (event) => {
      const data = event.data;
      if (data === null || typeof data !== "object") return;

      if (data.type === "UPDATE_NOTE") {
        const { trackId, noteId, startBeat } = data;
        console.log(
          "[WASM-CORE][AudioThread] UPDATE_NOTE received",
          JSON.stringify({ trackId, noteId, startBeat })
        );

        this.port.postMessage({
          type: "NOTE_UPDATED",
          trackId,
          noteId,
          startBeat,
          ack: true,
        });
      }
    };

    this.port.postMessage({ type: "PROCESSOR_READY", processor: PROCESSOR_NAME });
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (input === undefined || output === undefined) return true;

    const inCh = input[0];
    const outCh = output[0];
    if (inCh !== undefined && outCh !== undefined) {
      outCh.set(inCh);
    }

    return true;
  }
}

registerProcessor(PROCESSOR_NAME, SemanticBridgeProcessor);
