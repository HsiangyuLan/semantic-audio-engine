import type { MockCompilerSession } from "./types";

export const DEFAULT_TRACK_ID = "track-03-rhodes";

export const MOCK_COMPILER_SESSION: MockCompilerSession = {
  bpm: 128,
  totalBeats: 16,
  trackId: DEFAULT_TRACK_ID,
  notes: [
    { id: "n1", pitch: "C4", startBeat: 0, duration: 1.5 },
    { id: "n2", pitch: "E4", startBeat: 0, duration: 1.5 },
    { id: "n3", pitch: "G4", startBeat: 0, duration: 1.5 },
    { id: "n4", pitch: "A4", startBeat: 2, duration: 1 },
    { id: "n5", pitch: "G4", startBeat: 3.5, duration: 0.5 },
    { id: "n6", pitch: "F4", startBeat: 4, duration: 2 },
    { id: "n7", pitch: "E4", startBeat: 6.5, duration: 1.5 },
    { id: "n8", pitch: "D4", startBeat: 8, duration: 1 },
    { id: "n9", pitch: "C4", startBeat: 10, duration: 2 },
  ],
};
