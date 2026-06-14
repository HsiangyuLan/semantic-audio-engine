"use client";

import {
  motion,
  useMotionValue,
  useMotionValueEvent,
  useSpring,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { useEffect, useRef } from "react";

export interface VUMeterProps {
  readonly analyserNode?: AnalyserNode | null;
  readonly isPlaying?: boolean;
}

const SPRING_CONFIG = {
  stiffness: 150,
  damping: 12,
  mass: 0.8,
} as const;

const CLIP_AMPLITUDE = 0.94;
const DEMO_BEAT_MS = 500;
const DECAY_SECONDS = 0.11;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function dbToAmplitude(db: number): number {
  if (!Number.isFinite(db) || db <= -60) return 0;
  return clamp01(Math.pow(10, db / 20));
}

function amplitudeToDb(amplitude: number): number {
  const safe = Math.max(0.000001, clamp01(amplitude));
  return 20 * Math.log10(safe);
}

function pseudoRandom(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function simulatedChannelAmplitude(nowMs: number, channelOffset: number): number {
  const beat = nowMs / DEMO_BEAT_MS;
  const beatIndex = Math.floor(beat);
  const beatPhase = beat - beatIndex;
  const barPhase = (beatIndex % 8) / 8;

  const kickPulse = Math.exp(-beatPhase * 12);
  const hatPulse = Math.max(0, Math.sin(beatPhase * Math.PI * 8)) ** 3;
  const groove =
    0.5 +
    0.5 * Math.sin(nowMs * 0.0032 + channelOffset) +
    0.25 * Math.sin(nowMs * 0.011 + channelOffset * 0.7);
  const microMovement = (pseudoRandom(beatIndex * 17 + channelOffset * 31) - 0.5) * 1.6;

  const rmsDb = Math.max(
    -18,
    Math.min(
      -6,
      -16 +
        groove * 4.2 +
        kickPulse * (barPhase < 0.125 ? 6.5 : 4.2) +
        hatPulse * 1.4 +
        microMovement,
    ),
  );

  const shouldPeak =
    beatPhase < 0.045 &&
    (beatIndex % 8 === 0 || beatIndex % 16 === 10 || beatIndex % 32 === 22);
  const peakDb = shouldPeak
    ? -2 + pseudoRandom(beatIndex * 29 + channelOffset * 13) * 2
    : -60;

  return clamp01(Math.max(dbToAmplitude(rmsDb), dbToAmplitude(peakDb)));
}

function MeterReadout({
  value,
}: {
  readonly value: MotionValue<number>;
}): React.ReactElement {
  const ref = useRef<HTMLSpanElement>(null);

  useMotionValueEvent(value, "change", (latest) => {
    if (ref.current === null) return;
    ref.current.textContent = amplitudeToDb(latest).toFixed(1);
  });

  return (
    <span
      ref={ref}
      className="mt-1 text-[8px] tabular-nums text-neutral-600"
      style={{ fontFamily: "ui-monospace, monospace" }}
    >
      -60.0
    </span>
  );
}

function MeterChannel({
  label,
  springValue,
  clipFlash,
}: {
  readonly label: "L" | "R";
  readonly springValue: MotionValue<number>;
  readonly clipFlash: MotionValue<number>;
}): React.ReactElement {
  const maskScale = useTransform(springValue, (value) => 1 - clamp01(value));
  const topGlow = useTransform(
    clipFlash,
    (value) => `0 0 ${15 * value}px rgba(244,63,94,${0.8 * value})`,
  );
  const borderColor = useTransform(clipFlash, (value) =>
    value > 0.05 ? "rgb(244 63 94)" : "rgb(39 39 42)",
  );

  return (
    <div className="flex flex-1 flex-col items-center">
      <div className="relative w-6 flex-1 overflow-hidden rounded-sm border border-zinc-800 bg-zinc-950 shadow-[inset_0_2px_4px_rgba(0,0,0,0.6)]">
        <div className="absolute inset-1 overflow-hidden rounded-[2px] bg-black/90">
          <div className="absolute inset-0 bg-[linear-gradient(to_top,rgb(16,185,129)_0%,rgb(16,185,129)_70%,rgb(251,191,36)_71%,rgb(251,191,36)_90%,rgb(244,63,94)_91%,rgb(244,63,94)_100%)]" />
          <motion.div
            className="absolute inset-0 origin-top bg-black/95 will-change-transform"
            style={{ scaleY: maskScale }}
          />
          {[10, 30, 50, 70, 90].map((p) => (
            <div
              key={p}
              className="absolute left-0 right-0 border-t border-black/45"
              style={{ top: `${100 - p}%` }}
            />
          ))}
        </div>
        <motion.div
          className="absolute left-1 right-1 top-1 h-1 rounded-full border border-zinc-800 bg-rose-500/20"
          style={{ borderColor, boxShadow: topGlow }}
        />
      </div>
      <div className="mt-1 flex flex-col items-center leading-none">
        <span
          className="text-[9px] tracking-widest text-neutral-500"
          style={{ fontFamily: "ui-monospace, monospace" }}
        >
          {label}
        </span>
        <MeterReadout value={springValue} />
      </div>
    </div>
  );
}

export function VUMeterView({
  isPlaying = false,
}: VUMeterProps): React.ReactElement {
  const rawLeft = useMotionValue(0);
  const rawRight = useMotionValue(0);
  const clipLeft = useMotionValue(0);
  const clipRight = useMotionValue(0);
  const springLeft = useSpring(rawLeft, SPRING_CONFIG);
  const springRight = useSpring(rawRight, SPRING_CONFIG);
  const displayedLeftRef = useRef(0);
  const displayedRightRef = useRef(0);

  useEffect(() => {
    let raf = 0;
    let disposed = false;
    let lastFrameMs = performance.now();

    const tick = (nowMs: number): void => {
      if (disposed) return;

      const dtSec = Math.min(0.05, Math.max(0, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      let left = displayedLeftRef.current;
      let right = displayedRightRef.current;
      if (isPlaying) {
        left = simulatedChannelAmplitude(nowMs, 0.17);
        right = simulatedChannelAmplitude(nowMs + 29, 0.73);
      } else {
        const decay = Math.exp(-dtSec / DECAY_SECONDS);
        left *= decay;
        right *= decay;
        if (left < 0.001) left = 0;
        if (right < 0.001) right = 0;
      }

      displayedLeftRef.current = left;
      displayedRightRef.current = right;

      rawLeft.set(left);
      rawRight.set(right);

      clipLeft.set(left > CLIP_AMPLITUDE ? 1 : Math.max(0, clipLeft.get() - dtSec * 9));
      clipRight.set(
        right > CLIP_AMPLITUDE ? 1 : Math.max(0, clipRight.get() - dtSec * 9),
      );

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
    };
  }, [
    clipLeft,
    clipRight,
    isPlaying,
    rawLeft,
    rawRight,
  ]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-7 items-center justify-between border-b border-neutral-800 px-3">
        <span
          className="text-[9px] tracking-[0.25em] text-neutral-400"
          style={{ fontFamily: "ui-monospace, monospace" }}
        >
          MASTER · VU
        </span>
        <span
          className="text-[8px] tracking-widest text-neutral-600"
          style={{ fontFamily: "ui-monospace, monospace" }}
        >
          SMART RMS/PEAK
        </span>
      </div>
      <div className="flex min-h-0 flex-1 gap-3 bg-black/90 p-3 shadow-[inset_0_2px_4px_rgba(0,0,0,0.6)]">
        <MeterChannel label="L" springValue={springLeft} clipFlash={clipLeft} />
        <MeterChannel label="R" springValue={springRight} clipFlash={clipRight} />
        <div className="flex flex-col justify-between py-1 text-[8px] tracking-widest text-neutral-600">
          <span>0</span>
          <span>-6</span>
          <span>-12</span>
          <span>-24</span>
          <span>-60</span>
        </div>
      </div>
    </div>
  );
}

export default VUMeterView;
