"use client";

import { Radio, Waves } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";

import { VUMeterView } from "@/components/VUMeterView";
import { useEngineBridgeContext } from "@/lib/handshake/EngineBridgeContext";

function useAnimationFrame(cb: (t: number) => void, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const loop = (t: number): void => {
      cb(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [cb, active]);
}

function LinearWaveform({
  correlation,
  amplitude,
}: {
  readonly correlation: number;
  readonly amplitude: number;
}): React.ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);

  const draw = useCallback(
    (t: number): void => {
      const c = ref.current;
      if (c === null) return;
      const ctx = c.getContext("2d");
      if (ctx === null) return;
      const w = c.width;
      const h = c.height;

      ctx.fillStyle = "rgba(8,8,8,0.5)";
      ctx.fillRect(0, 0, w, h);

      const warning = correlation < 0;
      const colorMix = warning ? Math.max(0, -correlation) : 0;
      const r = 234 + colorMix * (184 - 234);
      const g = 234 + colorMix * (74 - 234);
      const b = 236 + colorMix * (62 - 236);
      const amp = Math.max(0.08, amplitude);

      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.95)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();

      for (let x = 0; x < w; x++) {
        const f = x / w;
        const y =
          h / 2 +
          Math.sin(f * 25 + t * 0.004) * (h * 0.28 * amp) +
          Math.sin(f * 8 + t * 0.0012) * (h * 0.16 * amp);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.strokeStyle = "rgba(80,80,80,0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();
    },
    [correlation, amplitude]
  );

  useAnimationFrame(draw, true);

  return <canvas ref={ref} width={220} height={180} className="block" />;
}

function Spectrum({
  fillLevel,
  ratio,
  available,
}: {
  readonly fillLevel: number;
  readonly ratio: number;
  readonly available: boolean;
}): React.ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  const bins = useRef<number[]>(Array.from({ length: 96 }, () => 0.05));

  const draw = useCallback(
    (t: number): void => {
      const c = ref.current;
      if (c === null) return;
      const ctx = c.getContext("2d");
      if (ctx === null) return;
      const w = c.width;
      const h = c.height;
      ctx.clearRect(0, 0, w, h);

      ctx.strokeStyle = "rgba(48,48,48,0.3)";
      ctx.lineWidth = 1;
      for (let db = 0; db <= 4; db++) {
        const y = (h / 4) * db;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      const energy = available
        ? Math.min(1, Math.max(0.05, fillLevel / 16384))
        : 0.05;
      const shimmer = available ? Math.abs(ratio - 1) * 120 : 0;
      const b = bins.current;

      for (let i = 0; i < b.length; i++) {
        const target =
          energy * (0.35 + Math.abs(Math.sin(t * 0.0015 + i * 0.18)) * 0.55) +
          shimmer * (0.15 + Math.abs(Math.sin(t * 0.003 + i * 0.07)) * 0.2) -
          i / 260;
        b[i] = Math.max(0.02, Math.min(1, b[i]! + (target - b[i]!) * 0.22));
      }

      const barW = w / b.length;
      for (let i = 0; i < b.length; i++) {
        const v = b[i]!;
        const bh = v * h;
        const x = i * barW;
        const grad = ctx.createLinearGradient(0, h - bh, 0, h);
        grad.addColorStop(0, "rgba(255,176,32,0.9)");
        grad.addColorStop(0.6, "rgba(243,169,60,0.45)");
        grad.addColorStop(1, "rgba(255,176,32,0.08)");
        ctx.fillStyle = grad;
        ctx.fillRect(x + 0.5, h - bh, barW - 1, bh);
      }
    },
    [fillLevel, ratio, available]
  );

  useAnimationFrame(draw, true);

  return (
    <canvas ref={ref} width={760} height={150} className="block h-full w-full" />
  );
}

function Waveform({
  alert,
  amplitude,
}: {
  readonly alert: boolean;
  readonly amplitude: number;
}): React.ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);

  const draw = useCallback(
    (t: number): void => {
      const c = ref.current;
      if (c === null) return;
      const ctx = c.getContext("2d");
      if (ctx === null) return;
      const w = c.width;
      const h = c.height;
      ctx.fillStyle = "rgba(8,8,8,0.5)";
      ctx.fillRect(0, 0, w, h);

      const amp = Math.max(0.06, amplitude);
      ctx.strokeStyle = alert
        ? "rgba(184,74,62,0.95)"
        : "rgba(234,234,236,0.95)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let x = 0; x < w; x++) {
        const f = x / w;
        const y =
          h / 2 +
          Math.sin(f * 30 + t * 0.005) * (h * 0.22 * amp) +
          Math.sin(f * 7 + t * 0.0015) * (h * 0.15 * amp) +
          Math.sin(f * 60 + t * 0.012) * (h * 0.06 * amp);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.strokeStyle = "rgba(80,80,80,0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();
    },
    [alert, amplitude]
  );

  useAnimationFrame(draw, true);

  return (
    <canvas ref={ref} width={760} height={70} className="block h-full w-full" />
  );
}

export interface DiagnosticUIProps {
  readonly analyserNode: AnalyserNode | null;
  readonly isRenderedAudioPlaying?: boolean;
}

export function DiagnosticUI({
  analyserNode,
  isRenderedAudioPlaying = false,
}: DiagnosticUIProps): React.ReactElement {
  const bridge = useEngineBridgeContext();
  const telemetry = bridge.telemetry;

  const fillNorm = telemetry.available
    ? Math.min(1, Math.max(0, telemetry.bufferFillLevel / 16384))
    : 0;
  const correlation = telemetry.available
    ? Math.max(-0.95, Math.min(0.95, 1 - (telemetry.resampleRatio - 1) * 500))
    : 0;
  const amplitude = telemetry.available ? 0.25 + fillNorm * 0.75 : 0.08;
  const alert = correlation < 0;

  return (
    <footer className="flex h-72 shrink-0 border-t border-neutral-800 bg-[#080808]">
      <div className="flex w-64 shrink-0 flex-col border-r border-neutral-800">
        <div className="flex h-7 items-center justify-between border-b border-neutral-800 px-3">
          <div className="flex items-center gap-1.5">
            <Radio className="h-3 w-3 text-neutral-500" />
            <span
              className="text-[9px] tracking-[0.25em] text-neutral-500"
              style={{ fontFamily: "ui-monospace, monospace" }}
            >
              PHASE
            </span>
          </div>
          <span
            className={`text-[10px] tabular-nums transition-colors duration-500 ${alert ? "text-sae-alert" : "text-sae-amber"}`}
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            {correlation.toFixed(3)}
          </span>
        </div>
        <div className="relative flex flex-1 items-center justify-center">
          <LinearWaveform correlation={correlation} amplitude={amplitude} />
        </div>
        <div className="flex h-6 items-center border-t border-neutral-800 px-3">
          <div className="relative h-1 flex-1 rounded-full bg-neutral-900">
            <div className="absolute bottom-0 left-1/2 top-0 w-px bg-neutral-700" />
            <div
              className={`absolute bottom-0 top-0 transition-colors duration-500 ${alert ? "bg-sae-alert" : "bg-sae-amber"}`}
              style={{
                left: correlation >= 0 ? "50%" : `${50 + correlation * 50}%`,
                width: `${Math.abs(correlation) * 50}%`,
              }}
            />
          </div>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-7 items-center border-b border-neutral-800 px-3">
          <div className="flex items-center gap-1.5">
            <Waves className="h-3 w-3 text-neutral-500" />
            <span
              className="text-[9px] tracking-[0.25em] text-neutral-500"
              style={{ fontFamily: "ui-monospace, monospace" }}
            >
              SPECTRUM · TELEMETRY[0-31]
            </span>
          </div>
        </div>
        <div className="relative min-h-0 flex-1">
          <Spectrum
            fillLevel={telemetry.bufferFillLevel}
            ratio={telemetry.resampleRatio}
            available={telemetry.available}
          />
          <div
            className="pointer-events-none absolute bottom-0 left-0 right-0 flex justify-between px-1 text-[8px] tracking-widest text-neutral-600"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            <span>20</span>
            <span>100</span>
            <span>500</span>
            <span>1k</span>
            <span>5k</span>
            <span>10k</span>
            <span>20k</span>
          </div>
        </div>
        <div className="relative h-[70px] border-t border-neutral-800">
          <Waveform alert={alert} amplitude={amplitude} />
        </div>
      </div>

      <div className="flex w-44 shrink-0 flex-col border-l border-neutral-800">
        <div className="min-h-0 flex-1">
          <VUMeterView
            analyserNode={analyserNode}
            isPlaying={isRenderedAudioPlaying}
          />
        </div>
        <div className="flex h-7 items-center justify-between border-t border-neutral-800 px-3">
          <span className="text-[9px] tracking-widest text-neutral-500">FILL</span>
          <span
            className="text-[10px] tabular-nums text-sae-amber"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            {telemetry.available ? telemetry.bufferFillLevel : "—"}
          </span>
        </div>
      </div>
    </footer>
  );
}

export default DiagnosticUI;
