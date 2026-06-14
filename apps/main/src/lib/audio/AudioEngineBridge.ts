/**
 * AudioEngineBridge — React Main Thread ↔ C++ WASM (AudioWorklet) 唯一通信橋樑
 *
 * 所有 UI → DSP 的輕量控制事件必須經由此模組進入 AudioWorklet MessagePort，
 * 禁止 React state 直接觸發 Web Audio API 圖變更（.cursorrules 紅線 #3）。
 */

export {
  AudioEngine,
  type AudioEngineNoteUpdatePayload,
  type AudioEngineNoteUpdatedAck,
} from "./AudioEngine";

/** 語意別名：與架構文件對齊 */
export { AudioEngine as AudioEngineBridge } from "./AudioEngine";
