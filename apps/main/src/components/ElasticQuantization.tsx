"use client";

import {
  JERSEY_CLUB_KICK_STEPS,
  SIXTEENTH_GRID_STEP,
  type DAWSession,
} from "@sae/dsp-protocol";
import { motion } from "framer-motion";
import { Layers, Magnet, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useEnginePlaybackClock } from "@/lib/audio/useAudioEngine";
import { useDawWorkspace } from "@/lib/workspace/DawWorkspaceContext";
import { cn } from "@/lib/utils";

const TOTAL_BEATS = 16;
const PITCH_ROWS = 24;
const BASE_PITCH = 72;
const BEAT_W = 32;
const ROW_H = 16;

interface RollNote {
  readonly trackKey: string;
  readonly step: number;
  readonly pitch: number;
  readonly startBeat: number;
  readonly lengthBeat: number;
  readonly velocity: number;
  readonly trackName: string;
  readonly isJerseyGroove: boolean;
}

function noteName(midi: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  return `${names[midi % 12]!}${Math.floor(midi / 12) - 1}`;
}

function isJerseyKickStepInBeat(startBeat: number): boolean {
  const stepInBar = Math.round(startBeat / SIXTEENTH_GRID_STEP) % 16;
  return (JERSEY_CLUB_KICK_STEPS as readonly number[]).includes(stepInBar);
}

function sessionToRollNotes(
  session: DAWSession | null,
  jerseyQuantized: boolean
): RollNote[] {
  if (session === null) return [];

  const out: RollNote[] = [];
  for (const track of session.tracks) {
    const trackKey = track.name;
    const isKick =
      track.synthParams.isDrum > 0.5 && track.synthParams.drumType < 0.5;

    track.notes.forEach((note) => {
      if (note.startBeat >= TOTAL_BEATS) return;
      const step = Math.round(note.startBeat / SIXTEENTH_GRID_STEP);
      out.push({
        trackKey,
        step,
        pitch: note.pitch,
        startBeat: note.startBeat,
        lengthBeat: note.durationBeats,
        velocity: note.velocity,
        trackName: track.name,
        isJerseyGroove:
          jerseyQuantized && isKick && isJerseyKickStepInBeat(note.startBeat),
      });
    });
  }
  return out;
}

function pitchToRow(midi: number): number {
  const clamped = Math.max(BASE_PITCH - PITCH_ROWS + 1, Math.min(BASE_PITCH, midi));
  return BASE_PITCH - clamped;
}

export function ElasticQuantization(): React.ReactElement {
  const { session, jerseyQuantized, isTransportPlaying, bpm } = useDawWorkspace();
  const {
    audioContextTime,
    playbackOriginAudioTime,
    playbackBpm,
    sequencePlaying,
  } = useEnginePlaybackClock();
  const [playheadBeat, setPlayheadBeat] = useState(0);

  const notes = useMemo(
    () => sessionToRollNotes(session, jerseyQuantized),
    [session, jerseyQuantized]
  );

  const trackLabel =
    session?.tracks[0]?.name ?? "RHODES.MK7";
  const gridW = TOTAL_BEATS * BEAT_W;
  const gridH = PITCH_ROWS * ROW_H;
  const effectiveBpm = playbackBpm || bpm;
  const showPlayhead = isTransportPlaying && sequencePlaying;

  useEffect(() => {
    if (!showPlayhead) {
      setPlayheadBeat(0);
      return;
    }

    let raf = 0;
    const loop = (): void => {
      const ctxTime = audioContextTime;
      const origin = playbackOriginAudioTime;
      if (ctxTime !== null && origin !== null) {
        const elapsedBeats = ((ctxTime - origin) * effectiveBpm) / 60;
        setPlayheadBeat(elapsedBeats % TOTAL_BEATS);
      }
      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [
    showPlayhead,
    audioContextTime,
    playbackOriginAudioTime,
    effectiveBpm,
  ]);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-neutral-800 bg-sae-canvas">
      <div className="flex h-10 shrink-0 items-center gap-4 border-b border-neutral-800 px-4">
        <div className="flex items-center gap-2">
          <Layers className="h-3.5 w-3.5 text-sae-amber" />
          <span
            className="text-[10px] tracking-[0.25em] text-neutral-400"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            ELASTIC QUANTIZATION · TRACK 03 — {trackLabel.toUpperCase()}
          </span>
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-1.5 text-[10px] tracking-widest text-neutral-500">
          <Magnet className="h-3 w-3 text-amber-400" />
          <span>SNAP</span>
          <span className="ml-1 text-amber-400">1/16</span>
        </div>
        <div className="flex items-center gap-1.5 text-[10px] tracking-widest text-neutral-500">
          <Sparkles className="h-3 w-3 text-sae-amber" />
          <span>HUMANIZE</span>
          <span className="ml-1 text-sae-amber">LAID-BACK · GROOVE</span>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="w-14 shrink-0 overflow-y-auto border-r border-neutral-800 bg-[#080808]">
          {Array.from({ length: PITCH_ROWS }).map((_, i) => {
            const midi = BASE_PITCH - i;
            const isBlack = [1, 3, 6, 8, 10].includes(midi % 12);
            const isC = midi % 12 === 0;
            return (
              <div
                key={i}
                className={cn(
                  "flex items-center justify-end border-b border-neutral-900 pr-2",
                  isBlack ? "bg-[#050505]" : "bg-[#0c0c0c]"
                )}
                style={{ height: ROW_H }}
              >
                <span
                  className={cn(
                    "text-[9px] tabular-nums",
                    isC ? "text-sae-amber" : "text-neutral-600"
                  )}
                  style={{ fontFamily: "ui-monospace, monospace" }}
                >
                  {isC || !isBlack ? noteName(midi) : ""}
                </span>
              </div>
            );
          })}
        </div>

        <div className="relative min-w-0 flex-1 overflow-auto">
          <div
            className="sticky top-0 z-10 flex h-6 border-b border-neutral-800 bg-sae-canvas"
            style={{ width: gridW, minWidth: "100%" }}
          >
            {Array.from({ length: TOTAL_BEATS / 4 }).map((_, bar) => (
              <div
                key={bar}
                className="flex items-center border-r border-neutral-800 px-2"
                style={{ width: BEAT_W * 4 }}
              >
                <span
                  className="text-[10px] tabular-nums tracking-widest text-neutral-500"
                  style={{ fontFamily: "ui-monospace, monospace" }}
                >
                  {String(bar + 1).padStart(3, "0")}
                </span>
              </div>
            ))}
          </div>

          <div className="relative" style={{ width: gridW, height: gridH }}>
            {Array.from({ length: PITCH_ROWS }).map((_, i) => {
              const midi = BASE_PITCH - i;
              const isBlack = [1, 3, 6, 8, 10].includes(midi % 12);
              return (
                <div
                  key={i}
                  className={cn(
                    "absolute left-0 right-0 border-b border-neutral-900/60",
                    isBlack ? "bg-[#070707]" : ""
                  )}
                  style={{ top: i * ROW_H, height: ROW_H }}
                />
              );
            })}

            {Array.from({ length: TOTAL_BEATS + 1 }).map((_, b) => (
              <div
                key={b}
                className={cn(
                  "absolute top-0 bottom-0",
                  b % 4 === 0
                    ? "border-l border-neutral-700/60"
                    : "border-l border-neutral-900/40"
                )}
                style={{ left: b * BEAT_W }}
              />
            ))}

            {showPlayhead ? (
              <div
                className="absolute top-0 bottom-0 z-20 w-px bg-sae-amber shadow-[0_0_4px_rgba(255,176,32,0.6)]"
                style={{ left: playheadBeat * BEAT_W }}
              >
                <div className="absolute -left-1 -top-1 h-2 w-2 rotate-45 bg-sae-amber" />
              </div>
            ) : null}

            {notes.map((note, index) => {
              const row = pitchToRow(note.pitch);
              const x = note.startBeat * BEAT_W;
              const w = Math.max(BEAT_W * 0.5, note.lengthBeat * BEAT_W);
              const y = row * ROW_H;
              const intensity = 0.5 + note.velocity * 0.5;
              const noteKey = `${note.trackKey || "track"}-${note.step}-${note.pitch}-${index}`;

              return (
                <div
                  key={noteKey}
                  className="absolute"
                  style={{
                    left: x,
                    top: y + 1,
                    width: w,
                    height: ROW_H - 2,
                  }}
                >
                  {note.isJerseyGroove ? (
                    <motion.div
                      className="pointer-events-none absolute inset-0 rounded-sm"
                      initial={{ opacity: 0.15, scale: 0.92 }}
                      animate={{
                        opacity: [0.2, 0.55, 0.2],
                        scale: [0.95, 1.08, 0.95],
                      }}
                      transition={{
                        duration: 2.4,
                        repeat: Infinity,
                        ease: "easeInOut",
                      }}
                      style={{
                        background:
                          "radial-gradient(ellipse at center, rgba(255,176,32,0.45) 0%, rgba(243,169,60,0.12) 55%, transparent 75%)",
                        filter: "blur(6px)",
                      }}
                    />
                  ) : null}

                  <div
                    className="absolute inset-0 cursor-pointer"
                    style={{
                      background: `linear-gradient(180deg, rgba(255,176,32,${intensity}) 0%, rgba(243,169,60,${intensity * 0.65}) 100%)`,
                      boxShadow: `inset 0 0 0 1px rgba(255,176,32,0.85), 0 0 4px rgba(255,176,32,${intensity * 0.35})`,
                    }}
                    title={
                      note.isJerseyGroove
                        ? "AI Laid-back Groove · Jersey 2+3+2+3"
                        : note.trackName
                    }
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <VelocityLane notes={notes} />
    </section>
  );
}

function VelocityLane({
  notes,
}: {
  readonly notes: readonly RollNote[];
}): React.ReactElement {
  return (
    <div className="relative flex h-16 shrink-0 items-end gap-px border-t border-neutral-800 bg-[#080808] px-14">
      <span className="absolute left-2 top-1.5 text-[9px] tracking-[0.25em] text-neutral-600">
        VELOCITY
      </span>
      {notes.slice(0, 48).map((n, index) => (
        <div
          key={`vel-${n.trackKey || "track"}-${n.step}-${n.pitch}-${index}`}
          className="w-1 bg-gradient-to-t from-sae-amber-soft/70 to-sae-amber/90"
          style={{ height: `${n.velocity * 100}%` }}
        />
      ))}
    </div>
  );
}

export default ElasticQuantization;
