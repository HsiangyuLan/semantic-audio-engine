"use client";

import { SIXTEENTH_GRID_STEP } from "@sae/dsp-protocol";
import {
  useCallback,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { AudioEngine } from "@/lib/audio/AudioEngine";
import { cn } from "@/lib/utils";

import type { MockNote } from "./types";

const PITCH_ROWS = 12;
const BASE_PITCH = 72;

interface ParsedNote extends MockNote {
  readonly row: number;
}

interface DraggableNoteBlockProps {
  readonly note: ParsedNote;
  readonly trackId: string;
  readonly trackIndex: number;
  readonly totalBeats: number;
  readonly onNoteChange: (
    noteId: string,
    patch: {
      readonly pitch?: string;
      readonly startBeat?: number;
      readonly duration?: number;
    },
  ) => void;
  readonly resolveGridSize: () => { readonly width: number; readonly height: number };
}

function pitchToMidi(pitch: string): number {
  const match = /^([A-G]#?)(-?\d+)$/.exec(pitch.trim());
  if (match === null) return BASE_PITCH;

  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const semitone = names.indexOf(match[1]!);
  if (semitone < 0) return BASE_PITCH;

  return (Number.parseInt(match[2]!, 10) + 1) * 12 + semitone;
}

function midiToNoteName(midi: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  return `${names[midi % 12]!}${Math.floor(midi / 12) - 1}`;
}

/** 與 applyDawSession.ts 一致：A4=440Hz */
function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function snapBeat(rawBeat: number, duration: number, totalBeats: number): number {
  const snapped =
    Math.round(rawBeat / SIXTEENTH_GRID_STEP) * SIXTEENTH_GRID_STEP;
  const maxStart = Math.max(0, totalBeats - duration);
  return Math.min(maxStart, Math.max(0, snapped));
}

function snapDuration(rawDuration: number, startBeat: number, totalBeats: number): number {
  const snapped =
    Math.round(rawDuration / SIXTEENTH_GRID_STEP) * SIXTEENTH_GRID_STEP;
  const maxDuration = Math.max(SIXTEENTH_GRID_STEP, totalBeats - startBeat);
  return Math.min(maxDuration, Math.max(SIXTEENTH_GRID_STEP, snapped));
}

export function DraggableNoteBlock({
  note,
  trackId,
  trackIndex,
  totalBeats,
  onNoteChange,
  resolveGridSize,
}: DraggableNoteBlockProps): React.ReactElement {
  const noteRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef(AudioEngine.getInstance());
  const previewFreqRef = useRef(midiToFreq(pitchToMidi(note.pitch)));

  const isDraggingRef = useRef(false);
  const dragModeRef = useRef<"move" | "resize">("move");
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const startBeatRef = useRef(note.startBeat);
  const startDurationRef = useRef(note.duration);
  const startRowRef = useRef(note.row);
  const pixelsPerBeatRef = useRef(1);
  const pixelsPerRowRef = useRef(1);
  const pointerIdRef = useRef<number | null>(null);
  const latestStartBeatRef = useRef(note.startBeat);
  const latestDurationRef = useRef(note.duration);
  const latestPitchRef = useRef(note.pitch);

  useEffect(() => {
    if (!isDraggingRef.current) {
      startBeatRef.current = note.startBeat;
      startDurationRef.current = note.duration;
      startRowRef.current = note.row;
      latestStartBeatRef.current = note.startBeat;
      latestDurationRef.current = note.duration;
      latestPitchRef.current = note.pitch;
    }
    previewFreqRef.current = midiToFreq(pitchToMidi(note.pitch));
  }, [note.duration, note.pitch, note.row, note.startBeat]);

  const publishPreview = useCallback(
    (next: {
      readonly startBeat: number;
      readonly duration: number;
      readonly pitch: string;
    }): void => {
      if (
        next.startBeat === latestStartBeatRef.current &&
        next.duration === latestDurationRef.current &&
        next.pitch === latestPitchRef.current
      ) {
        return;
      }

      latestStartBeatRef.current = next.startBeat;
      latestDurationRef.current = next.duration;
      latestPitchRef.current = next.pitch;
      previewFreqRef.current = midiToFreq(pitchToMidi(next.pitch));
      onNoteChange(note.id, {
        startBeat: next.startBeat,
        duration: next.duration,
        pitch: next.pitch,
      });
      engineRef.current.updateNote(trackId, note.id, next.startBeat);
    },
    [note.id, onNoteChange, trackId],
  );

  const endDrag = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>): void => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;

      const el = e.currentTarget;
      const pid = pointerIdRef.current;
      if (pid !== null && el.hasPointerCapture(pid)) {
        try {
          el.releasePointerCapture(pid);
        } catch {
          /* pointer already released */
        }
      }
      pointerIdRef.current = null;

      engineRef.current.previewNoteOff(trackIndex);
    },
    [trackIndex],
  );

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>): void => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const gridSize = resolveGridSize();
      const beatWidth = gridSize.width / totalBeats;
      const rowHeight = gridSize.height / PITCH_ROWS;
      if (beatWidth <= 0 || rowHeight <= 0) return;

      pixelsPerBeatRef.current = beatWidth;
      pixelsPerRowRef.current = rowHeight;
      startXRef.current = e.clientX;
      startYRef.current = e.clientY;
      startBeatRef.current = note.startBeat;
      startDurationRef.current = note.duration;
      startRowRef.current = note.row;
      latestStartBeatRef.current = note.startBeat;
      latestDurationRef.current = note.duration;
      latestPitchRef.current = note.pitch;
      isDraggingRef.current = true;
      dragModeRef.current =
        e.currentTarget.getBoundingClientRect().right - e.clientX <= 10
          ? "resize"
          : "move";
      pointerIdRef.current = e.pointerId;

      e.currentTarget.setPointerCapture(e.pointerId);

      const freq = midiToFreq(pitchToMidi(note.pitch));
      previewFreqRef.current = freq;

      void engineRef.current.ensureWorkletReady().then((ready) => {
        if (!ready) return;
        engineRef.current.previewNoteOn(trackIndex, freq);
      });
    },
    [
      note.duration,
      note.pitch,
      note.row,
      note.startBeat,
      resolveGridSize,
      totalBeats,
      trackIndex,
    ],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>): void => {
      if (!isDraggingRef.current) return;

      const ppb = pixelsPerBeatRef.current;
      const rowHeight = pixelsPerRowRef.current;
      if (ppb <= 0 || rowHeight <= 0) return;

      const deltaBeat = (e.clientX - startXRef.current) / ppb;
      const deltaRow = Math.round((e.clientY - startYRef.current) / rowHeight);

      if (dragModeRef.current === "resize") {
        publishPreview({
          startBeat: latestStartBeatRef.current,
          duration: snapDuration(
            startDurationRef.current + deltaBeat,
            latestStartBeatRef.current,
            totalBeats,
          ),
          pitch: latestPitchRef.current,
        });
        return;
      }

      const nextRow = Math.max(0, Math.min(PITCH_ROWS - 1, startRowRef.current + deltaRow));
      const nextPitch = midiToNoteName(BASE_PITCH - nextRow);
      const nextStartBeat = snapBeat(
        startBeatRef.current + deltaBeat,
        latestDurationRef.current,
        totalBeats,
      );

      publishPreview({
        startBeat: nextStartBeat,
        duration: latestDurationRef.current,
        pitch: nextPitch,
      });

      engineRef.current.setTrackFreq(trackIndex, previewFreqRef.current);
    },
    [publishPreview, totalBeats, trackIndex],
  );

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>): void => {
      endDrag(e);
    },
    [endDrag],
  );

  const onPointerCancel = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>): void => {
      endDrag(e);
    },
    [endDrag],
  );

  const leftPct = (note.startBeat / totalBeats) * 100;
  const widthPct = (note.duration / totalBeats) * 100;
  const topPct = (note.row / PITCH_ROWS) * 100;
  const heightPct = 100 / PITCH_ROWS;

  return (
    <div
      ref={noteRef}
      draggable={false}
      onDragStart={(ev) => ev.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      style={{
        left: `${leftPct}%`,
        width: `${widthPct}%`,
        top: `${topPct}%`,
        height: `${heightPct}%`,
      }}
      className={cn(
        "absolute touch-none select-none rounded-sm bg-gradient-to-b from-sae-amber/90 to-sae-amber-soft/70",
        "cursor-grab shadow-[inset_0_0_0_1px_rgba(255,176,32,0.85),0_0_4px_rgba(255,176,32,0.25)]",
        "active:cursor-grabbing",
      )}
      title={`${note.pitch} · beat ${note.startBeat} · dur ${note.duration}`}
    >
      <div className="absolute bottom-0 right-0 top-0 w-2 cursor-ew-resize bg-white/10 opacity-0 transition-opacity hover:opacity-100" />
    </div>
  );
}
