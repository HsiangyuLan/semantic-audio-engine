/**
 * parentAudioUnlock — 主站 (:3000) User Gesture 音訊解鎖橋接
 *
 * 在 iframe postMessage 非同步路徑之外，於同一 User Gesture 執行緒內
 * 建立 / resume 主站 AudioContext，協助瀏覽器解除 Autoplay 策略。
 * （非 sample-level 運算；僅解鎖硬體輸出通道）
 */

let parentCtx: AudioContext | null = null;

export function getParentAudioContext(): AudioContext | null {
  return parentCtx;
}

/** 必須在 click / keydown 等 User Gesture 內同步呼叫 */
export async function resumeParentAudioContext(): Promise<void> {
  if (typeof window === "undefined") return;

  if (parentCtx === null) {
    parentCtx = new AudioContext();
  }

  if (parentCtx.state === "suspended") {
    await parentCtx.resume();
  }

  // 極短靜音脈衝 — 部分瀏覽器需 destination 有實際 graph 才視為已解鎖
  const buffer = parentCtx.createBuffer(1, 1, parentCtx.sampleRate);
  const ping = parentCtx.createBufferSource();
  ping.buffer = buffer;
  ping.connect(parentCtx.destination);
  ping.start();
  ping.stop(parentCtx.currentTime + 0.001);
}
