export interface MockNote {
  readonly id: string;
  readonly pitch: string;
  readonly startBeat: number;
  readonly duration: number;
}

export interface MockCompilerSession {
  readonly bpm: number;
  readonly totalBeats: number;
  readonly trackId: string;
  readonly notes: readonly MockNote[];
}
