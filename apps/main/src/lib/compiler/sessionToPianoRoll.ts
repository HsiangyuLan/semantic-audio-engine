import { MAX_TRACKS, type DAWSession, type DAWTrack } from "@sae/dsp-protocol";

import type { MockNote } from "@/components/compiler/types";

export const DEFAULT_TOTAL_BEATS = 16;

export interface PianoRollView {
  readonly trackId: string;
  readonly trackName: string;
  readonly trackIndex: number;
  readonly totalBeats: number;
  readonly notes: readonly MockNote[];
}

export interface TrackSwitcherSlot {
  readonly trackIndex: number;
  readonly label: string;
  readonly hasNotes: boolean;
}

function noteName(midi: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  return `${names[clamped % 12]!}${Math.floor(clamped / 12) - 1}`;
}

function slugifyTrackId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug.length > 0 ? `track-${slug}` : "track-0";
}

function capitalizeShortName(raw: string, maxLen: number): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "Track";
  const short =
    trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
  return short.charAt(0).toUpperCase() + short.slice(1);
}

/** Track Switcher 按鈕標籤，例：T0 Kick */
export function formatTrackSwitcherLabel(
  track: DAWTrack,
  trackIndex: number,
): string {
  if (track.synthParams.isDrum >= 0.5) {
    const dt = Math.round(track.synthParams.drumType);
    const drumName =
      dt === 0 ? "Kick" : dt === 1 ? "Snare" : dt === 2 ? "Hat" : "Drum";
    return `T${trackIndex} ${drumName}`;
  }
  return `T${trackIndex} ${capitalizeShortName(track.name, 8)}`;
}

/** Session 級格線長度：所有軌最大 end beat，下限 DEFAULT_TOTAL_BEATS */
export function computeSessionTotalBeats(session: DAWSession): number {
  let maxEnd = DEFAULT_TOTAL_BEATS;
  for (const track of session.tracks) {
    for (const note of track.notes) {
      const end = Number(note.startBeat) + Number(note.durationBeats);
      if (end > maxEnd) maxEnd = end;
    }
  }
  return Math.max(DEFAULT_TOTAL_BEATS, Math.ceil(maxEnd));
}

export function listTrackSwitcherSlots(
  session: DAWSession | null,
): readonly TrackSwitcherSlot[] {
  if (session === null) return [];
  return session.tracks.slice(0, MAX_TRACKS).map((track, trackIndex) => ({
    trackIndex,
    label: formatTrackSwitcherLabel(track, trackIndex),
    hasNotes: track.notes.length > 0,
  }));
}

export function sessionToPianoRollView(
  session: DAWSession | null,
  activeTrackIndex: number,
): PianoRollView | null {
  if (session === null) return null;

  const clampedIndex = Math.max(
    0,
    Math.min(activeTrackIndex, MAX_TRACKS - 1, session.tracks.length - 1),
  );
  const track = session.tracks[clampedIndex];
  if (track === undefined) return null;

  const notes: MockNote[] = track.notes.map((note, index) => {
    const midi = Math.round(note.pitch);
    const startBeat = Number(note.startBeat);
    return {
      id: `t${clampedIndex}-${index}`,
      pitch: noteName(midi),
      startBeat,
      duration: Number(note.durationBeats),
    };
  });

  return {
    trackId: slugifyTrackId(track.name),
    trackName: track.name,
    trackIndex: clampedIndex,
    totalBeats: computeSessionTotalBeats(session),
    notes,
  };
}
