"use client";

/**
 * =============================================================================
 *  PianoRollCanvas — Phase 6 絕對音感網格
 *
 *  ─── 設計哲學 ───
 *   「音符的幾何即音樂的語言。」
 *   每個 NoteEvent 在時間-音高二維平面上都是一個矩形：
 *     • X 軸：時間（startBeat → startBeat + durationBeats）
 *     • Y 軸：音高（MIDI pitch，高音在上 / 低音在下 — 符合鋼琴鍵盤直覺）
 *
 *  ─── 效能防禦（極限渲染 Red Line）───
 *
 *   ⚠️ 嚴禁將音符座標綁入 React useState。
 *   任何 X/Y 座標計算必須在 useEffect 內的 CanvasRenderingContext2D 路徑完成。
 *   理由：React 重新渲染的 diff 成本遠高於直接 canvas draw call。
 *   DAW 的 piano roll 在音符密集時（> 1000 notes）必須維持 60fps — 只有
 *   imperative canvas 才能達到這個目標。
 *
 *  ─── Retina 防禦 ───
 *   canvas.width/height 必須乘以 devicePixelRatio，CSS 尺寸則維持視覺大小。
 *   context.scale(dpr, dpr) 後所有繪製單位回到 CSS pixels，不需修改業務邏輯。
 *   未做此處理的 canvas 在 Retina 螢幕上會出現模糊（圖素化）現象。
 *
 *  ─── Y 軸反轉數學防禦 ───
 *   HTML Canvas Y 軸朝下（0 在頂部），但音樂直覺是高音在上。
 *   公式：y = (MAX_NOTE - pitch) * pixelsPerNote
 *   MAX_NOTE = 84（C6），MIN_NOTE = 36（C2），共 49 個半音。
 *   pitch=84 → y=0（頂部）；pitch=36 → y=48*pixelsPerNote（底部）。
 *
 *  ─── TE (Teenage Engineering) 工業風 ───
 *   • 背景 #111111，網格線 #1e1e1e（低對比，不搶奪焦點）
 *   • 音符 #FF4500（螢光橘，與 VirtualKeyboard 按鍵高亮一致）
 *   • 文字標籤：10px monospace，#888（低優先級資訊色）
 *   • 無圓角、無陰影、無漸層
 * =============================================================================
 */

import { useEffect, useRef } from "react";
import type { DAWTrack, NoteEvent } from "@sae/dsp-protocol";

// ─── 音域常數 ────────────────────────────────────────────────────────────────
const MAX_NOTE = 84; // C6 — 顯示上界
const MIN_NOTE = 36; // C2 — 顯示下界
const NOTE_RANGE = MAX_NOTE - MIN_NOTE; // = 48 半音

// ─── 佈局常數 ────────────────────────────────────────────────────────────────
const PIXELS_PER_NOTE = 10; // 每個半音的高度 (CSS px)
const BEAT_LABEL_HEIGHT = 18; // 頂部拍號標籤列高
const CANVAS_HEIGHT = NOTE_RANGE * PIXELS_PER_NOTE + BEAT_LABEL_HEIGHT;

// ─── TE 色系 ─────────────────────────────────────────────────────────────────
const COLOR_BG = "#111111";
const COLOR_GRID_BEAT = "#2a2a2a";     // 拍線（1 beat 間隔）
const COLOR_GRID_BAR = "#3a3a3a";      // 小節線（4 beats 間隔）
const COLOR_NOTE = "#FF4500";          // 音符填充
const COLOR_NOTE_BORDER = "#FF6030";   // 音符邊框（微亮）
const COLOR_NOTE_LABEL = "#ffd0b0";    // 音名文字
const COLOR_OCTAVE_LINE = "#1a2a1a";   // C 音的橫向分隔線（暗綠）
const COLOR_BEAT_LABEL = "#555555";    // 拍號文字

// MIDI 音名查表（0=C, 1=C#, ... 11=B）
const NOTE_NAMES = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
] as const;

function midiToNoteName(pitch: number): string {
  const name = NOTE_NAMES[pitch % 12] ?? "?";
  const octave = Math.floor(pitch / 12) - 1;
  return `${name}${octave}`;
}

// =============================================================================
//  Props
// =============================================================================

export interface PianoRollCanvasProps {
  track: DAWTrack;
  totalBeats: number;
  /** 顯示寬度（CSS px），預設填滿父容器 */
  widthPx?: number;
  /** 每 beat 對應的 CSS 像素數（控制縮放），預設 30 */
  pixelsPerBeat?: number;
}

// =============================================================================
//  PianoRollCanvas Component
// =============================================================================

export default function PianoRollCanvas({
  track,
  totalBeats,
  widthPx,
  pixelsPerBeat = 30,
}: PianoRollCanvasProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // 計算 canvas 顯示寬度（CSS px）
  const displayWidth = widthPx ?? Math.max(200, totalBeats * pixelsPerBeat);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;

    const ctx = canvas.getContext("2d");
    if (ctx === null) return;

    // ── Retina 防禦 ──────────────────────────────────────────────────────
    const dpr = typeof window !== "undefined" ? (window.devicePixelRatio ?? 1) : 1;

    // 實際 buffer 像素 = CSS 邏輯尺寸 × dpr
    canvas.width = Math.round(displayWidth * dpr);
    canvas.height = Math.round(CANVAS_HEIGHT * dpr);

    // CSS 尺寸維持視覺大小不變
    canvas.style.width = `${displayWidth}px`;
    canvas.style.height = `${CANVAS_HEIGHT}px`;

    // 所有後續 draw call 以 CSS px 單位工作
    ctx.scale(dpr, dpr);

    // ── 背景 ─────────────────────────────────────────────────────────────
    ctx.fillStyle = COLOR_BG;
    ctx.fillRect(0, 0, displayWidth, CANVAS_HEIGHT);

    // ── 音高橫向網格線 + C 音標記 ──────────────────────────────────────
    for (let pitch = MIN_NOTE; pitch <= MAX_NOTE; pitch++) {
      const y = BEAT_LABEL_HEIGHT + (MAX_NOTE - pitch) * PIXELS_PER_NOTE;

      // C 音（每 12 半音）畫分隔線
      if (pitch % 12 === 0) {
        ctx.strokeStyle = COLOR_OCTAVE_LINE;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(displayWidth, y);
        ctx.stroke();
      }

      // 黑鍵背景（偶數半音偏移：C#, D#, F#, G#, A#）
      const posInOctave = pitch % 12;
      const isBlackKey = [1, 3, 6, 8, 10].includes(posInOctave);
      if (isBlackKey) {
        ctx.fillStyle = "rgba(0,0,0,0.35)";
        ctx.fillRect(0, y, displayWidth, PIXELS_PER_NOTE);
      }
    }

    // ── 拍線（縱向網格）─────────────────────────────────────────────────
    for (let beat = 0; beat <= Math.ceil(totalBeats); beat++) {
      const x = beat * pixelsPerBeat;
      const isBarLine = beat % 4 === 0;

      ctx.strokeStyle = isBarLine ? COLOR_GRID_BAR : COLOR_GRID_BEAT;
      ctx.lineWidth = isBarLine ? 1 : 0.5;
      ctx.beginPath();
      ctx.moveTo(x, BEAT_LABEL_HEIGHT);
      ctx.lineTo(x, CANVAS_HEIGHT);
      ctx.stroke();

      // 拍號標籤（每4拍印小節號）
      if (isBarLine) {
        const barNum = beat / 4 + 1;
        ctx.fillStyle = COLOR_BEAT_LABEL;
        ctx.font = `9px monospace`;
        ctx.textAlign = "left";
        ctx.fillText(`${barNum}`, x + 2, BEAT_LABEL_HEIGHT - 4);
      }
    }

    // ── 音符渲染 ─────────────────────────────────────────────────────────
    for (const note of track.notes) {
      const { pitch, startBeat, durationBeats, velocity } = note as NoteEvent;

      // 範圍裁切（超出顯示音域的音符仍渲染，視覺上可接受）
      const clampedPitch = Math.max(MIN_NOTE, Math.min(MAX_NOTE, pitch));

      // ─── Y 軸反轉數學防禦 ───
      // y=0 為頂部（最高音 MAX_NOTE），越大越低音
      const y = BEAT_LABEL_HEIGHT + (MAX_NOTE - clampedPitch) * PIXELS_PER_NOTE;
      const x = startBeat * pixelsPerBeat;
      const w = Math.max(2, durationBeats * pixelsPerBeat - 1); // -1 間距
      const h = PIXELS_PER_NOTE - 1; // -1 間距

      // 音符透明度由力度決定（velocity=1.0 → 全不透明，0.3 → 半透明）
      const alpha = Math.max(0.35, velocity);

      // 音符填充
      ctx.globalAlpha = alpha;
      ctx.fillStyle = COLOR_NOTE;
      ctx.fillRect(x, y, w, h);

      // 音符邊框（1px）
      ctx.globalAlpha = alpha * 0.7;
      ctx.strokeStyle = COLOR_NOTE_BORDER;
      ctx.lineWidth = 0.5;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

      ctx.globalAlpha = 1;

      // ─── 音名標籤 ──────────────────────────────────────────────────
      // 僅在音符寬度 > 20px 時印標籤（防重疊）
      if (w > 20) {
        const label = `M${pitch}`;          // e.g. "M60"（速查 MIDI 號）
        const noteName = midiToNoteName(pitch); // e.g. "C4"

        ctx.fillStyle = COLOR_NOTE_LABEL;
        ctx.font = `bold 9px monospace`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";

        const labelY = y + h / 2;
        ctx.fillText(`${noteName} ${label}`, x + 3, labelY);
      }
    }

    // 重置 textBaseline 防止影響外部 ctx 操作
    ctx.textBaseline = "alphabetic";
    ctx.globalAlpha = 1;
  }, [track, totalBeats, displayWidth, pixelsPerBeat]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={`Piano roll: ${track.name}`}
      style={{
        display: "block",
        imageRendering: "pixelated", // 防瀏覽器縮放模糊
        border: "1px solid #222",
        borderRadius: 0, // TE 工業風：無圓角
        boxSizing: "border-box",
        maxWidth: "100%",
        overflow: "hidden",
      }}
    />
  );
}
