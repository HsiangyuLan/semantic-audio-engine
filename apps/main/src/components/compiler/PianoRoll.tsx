"use client";

import { PARAM_ENUM, PARAMS_PER_TRACK } from "@sae/dsp-protocol";
import { Layers, Magnet, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AudioEngine } from "@/lib/audio/AudioEngine";
import {
  DEFAULT_TOTAL_BEATS,
  listTrackSwitcherSlots,
  sessionToPianoRollView,
} from "@/lib/compiler/sessionToPianoRoll";
import { useDawWorkspace } from "@/lib/workspace/DawWorkspaceContext";
import { cn } from "@/lib/utils";

import { DraggableNoteBlock } from "./DraggableNoteBlock";
import { TrackSwitcherBar } from "./TrackSwitcherBar";
import type { MockNote } from "./types";

const PITCH_ROWS = 12;
const BASE_PITCH = 72;

interface ParsedNote extends MockNote {
  readonly row: number;
}

function pitchToMidi(pitch: string): number {
  const match = /^([A-G]#?)(-?\d+)$/.exec(pitch.trim());
  if (match === null) return BASE_PITCH;

  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const semitone = names.indexOf(match[1]!);
  if (semitone < 0) return BASE_PITCH;

  return (Number.parseInt(match[2]!, 10) + 1) * 12 + semitone;
}

function noteName(midi: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  return `${names[midi % 12]!}${Math.floor(midi / 12) - 1}`;
}

function parseNotes(notes: readonly MockNote[]): ParsedNote[] {
  return notes.map((note) => {
    const midi = pitchToMidi(note.pitch);
    const clamped = Math.max(BASE_PITCH - PITCH_ROWS + 1, Math.min(BASE_PITCH, midi));
    return {
      ...note,
      row: BASE_PITCH - clamped,
    };
  });
}

export function PianoRoll(): React.ReactElement {
  const {
    session,
    isCompiling,
    activeTrackIndex,
    setActiveTrackIndex,
    updateNote,
    renderedPlayheadBeat,
  } = useDawWorkspace();
  const view = useMemo(
    () => sessionToPianoRollView(session, activeTrackIndex),
    [session, activeTrackIndex],
  );
  const slots = useMemo(() => listTrackSwitcherSlots(session), [session]);
  const [notes, setNotes] = useState<MockNote[]>([]);
  const gridOverlayRef = useRef<HTMLDivElement>(null);
  const telemetryRef = useRef<HTMLSpanElement>(null);
  const viewNotesSignature =
    view?.notes
      .map((note) => `${note.id}:${note.pitch}:${note.startBeat}:${note.duration}`)
      .join("|") ?? "";

  useEffect(() => {
    setNotes(view !== null ? [...view.notes] : []);
  }, [activeTrackIndex, viewNotesSignature]);

  useEffect(() => {
    if (session === null) return;
    void AudioEngine.getInstance()
      .ensureWorkletReady()
      .then((ready) => {
        if (!ready) return;
        AudioEngine.getInstance().bindSessionSynthParams(session);
      });
  }, [session?.bpm, session?.tracks.length]);

  const trackIndex = activeTrackIndex;

  useEffect(() => {
    let raf = 0;
    const poll = (): void => {
      const el = telemetryRef.current;
      const paramView = AudioEngine.getInstance().getParamFloatView();
      if (el !== null) {
        if (paramView === null) {
          el.innerText = "WAITING FOR DSP...";
        } else {
          const base = trackIndex * PARAMS_PER_TRACK;
          const gate = paramView[base + (PARAM_ENUM.GATE >> 2)] ?? 0;
          const freq = paramView[base + (PARAM_ENUM.FREQ >> 2)] ?? 0;
          el.innerText = `T${trackIndex} gate: ${gate.toFixed(2)} · freq: ${freq.toFixed(1)} Hz`;
        }
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [trackIndex]);

  const totalBeats = view?.totalBeats ?? DEFAULT_TOTAL_BEATS;
  const trackId = view?.trackId ?? "awaiting";
  const hasNotes = notes.length > 0;
  const parsedNotes = useMemo(() => parseNotes(notes), [notes]);
  const barCount = Math.ceil(totalBeats / 4);

  const resolveGridSize = useCallback((): { width: number; height: number } => {
    const el = gridOverlayRef.current;
    return {
      width: el?.clientWidth ?? 1,
      height: el?.clientHeight ?? 1,
    };
  }, []);

  const handleNoteChange = useCallback(
    (
      noteId: string,
      patch: {
        readonly pitch?: string;
        readonly startBeat?: number;
        readonly duration?: number;
      },
    ): void => {
      setNotes((current) =>
        current.map((note) =>
          note.id === noteId ? { ...note, ...patch } : note,
        ),
      );
      const sessionPatch: {
        pitch?: number;
        startBeat?: number;
        durationBeats?: number;
      } = {};
      if (patch.pitch !== undefined) {
        sessionPatch.pitch = pitchToMidi(patch.pitch);
      }
      if (patch.startBeat !== undefined) {
        sessionPatch.startBeat = patch.startBeat;
      }
      if (patch.duration !== undefined) {
        sessionPatch.durationBeats = patch.duration;
      }
      updateNote(activeTrackIndex, noteId, sessionPatch);
    },
    [activeTrackIndex, updateNote],
  );

  const headerTrackLabel =
    view?.trackName.toUpperCase() ?? "AWAITING INTENT";

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-sae-canvas">
      <span
        ref={telemetryRef}
        className="border-b border-neutral-800 px-4 py-1 font-mono text-xs text-sae-amber"
      >
        WAITING FOR DSP...
      </span>
      <TrackSwitcherBar
        slots={slots}
        activeTrackIndex={activeTrackIndex}
        disabled={session === null || isCompiling}
        onSelectTrack={setActiveTrackIndex}
      />
      <header className="flex h-10 shrink-0 items-center gap-4 border-b border-neutral-800 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Layers className="h-3.5 w-3.5 shrink-0 text-sae-amber" aria-hidden />
          <span
            className="truncate text-[10px] tracking-[0.25em] text-neutral-400"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            ELASTIC QUANTIZATION · {headerTrackLabel}
          </span>
        </div>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-4 text-[10px] tracking-widest text-neutral-500">
          <span className="flex items-center gap-1.5">
            <Magnet className="h-3 w-3 text-sae-amber-soft" aria-hidden />
            SNAP
            <span className="ml-1 text-sae-amber-soft">1/16T</span>
          </span>
          <span className="flex items-center gap-1.5">
            <Sparkles className="h-3 w-3 text-sae-amber" aria-hidden />
            HUMANIZE
            <span className="ml-1 text-sae-amber">LAID-BACK · +12ms</span>
          </span>
          <span>ZOOM 1.0×</span>
        </div>
      </header>

      <div
        className={cn(
          "flex min-h-0 flex-1 overflow-hidden transition-opacity",
          isCompiling && "pointer-events-none opacity-50",
        )}
      >
        <aside className="flex w-12 shrink-0 flex-col overflow-y-auto border-r border-neutral-800 bg-[#080808]">
          {Array.from({ length: PITCH_ROWS }).map((_, rowIndex) => {
            const midi = BASE_PITCH - rowIndex;
            const isBlack = [1, 3, 6, 8, 10].includes(midi % 12);
            const isC = midi % 12 === 0;

            return (
              <div
                key={midi}
                className={cn(
                  "flex flex-1 items-center justify-end border-b border-neutral-900 pr-2",
                  isBlack ? "bg-[#050505]" : "bg-[#0c0c0c]",
                )}
              >
                <span
                  className={cn(
                    "text-[9px] tabular-nums",
                    isC ? "text-sae-amber" : "text-neutral-600",
                  )}
                  style={{ fontFamily: "ui-monospace, monospace" }}
                >
                  {isC || !isBlack ? noteName(midi) : ""}
                </span>
              </div>
            );
          })}
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
          <div className="sticky top-0 z-10 flex shrink-0 border-b border-neutral-800 bg-sae-canvas">
            {Array.from({ length: barCount }).map((_, barIndex) => (
              <div
                key={barIndex}
                className="flex flex-1 items-center border-r border-neutral-800 px-2 py-1.5"
              >
                <span
                  className="text-[10px] tabular-nums tracking-widest text-neutral-500"
                  style={{ fontFamily: "ui-monospace, monospace" }}
                >
                  {String(barIndex + 1).padStart(3, "0")}
                </span>
              </div>
            ))}
          </div>

          <div className="relative min-h-full flex-1">
            <div
              className="grid h-full min-h-48 w-full"
              style={{ gridTemplateRows: `repeat(${PITCH_ROWS}, minmax(0, 1fr))` }}
            >
              {Array.from({ length: PITCH_ROWS }).map((_, rowIndex) => {
                const midi = BASE_PITCH - rowIndex;
                const isBlack = [1, 3, 6, 8, 10].includes(midi % 12);

                return (
                  <div
                    key={rowIndex}
                    className={cn(
                      "grid min-h-0 w-full border-b border-neutral-900/60",
                      isBlack ? "bg-[#070707]" : "bg-transparent",
                    )}
                    style={{
                      gridTemplateColumns: `repeat(${totalBeats}, minmax(0, 1fr))`,
                    }}
                  >
                    {Array.from({ length: totalBeats }).map((_, beatIndex) => (
                      <div
                        key={beatIndex}
                        className={cn(
                          "border-l",
                          beatIndex % 4 === 0
                            ? "border-neutral-700/60"
                            : "border-neutral-900/40",
                        )}
                      />
                    ))}
                  </div>
                );
              })}
            </div>

            {hasNotes && renderedPlayheadBeat > 0 ? (
              <div
                className="pointer-events-none absolute bottom-0 top-0 z-10 w-px bg-sae-amber shadow-[0_0_4px_rgba(255,176,32,0.6)]"
                style={{
                  left: `${(Math.min(renderedPlayheadBeat, totalBeats) / totalBeats) * 100}%`,
                }}
              >
                <div className="absolute -left-1 -top-1 h-2 w-2 rotate-45 bg-sae-amber" />
              </div>
            ) : null}

            <div ref={gridOverlayRef} className="absolute inset-0">
              {!hasNotes ? (
                <p
                  className="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] tracking-[0.2em] text-neutral-600"
                  style={{ fontFamily: "ui-monospace, monospace" }}
                >
                  {session === null
                    ? "Awaiting Compiler Intent..."
                    : `No notes on ${headerTrackLabel}`}
                </p>
              ) : null}
              {hasNotes
                ? parsedNotes.map((note) => (
                    <DraggableNoteBlock
                      key={note.id}
                      note={note}
                      trackId={trackId}
                      trackIndex={trackIndex}
                      totalBeats={totalBeats}
                      onNoteChange={handleNoteChange}
                      resolveGridSize={resolveGridSize}
                    />
                  ))
                : null}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
