/**
 * Micro-timing Pattern Matrix — 曲風微觀時間軸 SSOT
 *
 * 以「16 分音符格點（gridStep = 0.25 beat）」描述各曲風的正統律動核心。
 * drumType: 0=Kick/808, 1=Snare, 2=Hi-hat
 */

export type DrumTypeIndex = 0 | 1 | 2;

/** Jersey Club Kick — 16 分音符 0-indexed 絕對格點（2+3+2+3 細胞律動） */
export const JERSEY_CLUB_KICK_STEPS = [0, 2, 5, 7, 10] as const;

/** 格點 index → beat（gridStep = 0.25） */
export function sixteenthStepsToBeats(
  steps: readonly number[],
  gridStep = 0.25
): number[] {
  return steps.map((s) => s * gridStep);
}

export const JERSEY_CLUB_KICK_BEATS = sixteenthStepsToBeats(JERSEY_CLUB_KICK_STEPS);

export interface DrumQuantizationSpec {
  /** 單一 cycle 內的正統 startBeat 錨點（beat 單位） */
  readonly expectedQuantiles: readonly number[];
  /** 向锚點靠攏的權重 [0, 1] */
  readonly snapWeight: number;
}

export interface GenreMicroTimingProfile {
  readonly id: string;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly bpmRange: readonly [number, number];
  /** 律動循環長度（通常 4 = 一小節） */
  readonly cycleBeats: number;
  /** 16 分音符量化步長 */
  readonly gridStep: number;
  readonly drums: Readonly<Partial<Record<DrumTypeIndex, DrumQuantizationSpec>>>;
  /** 非鼓軌 melody 量化步長（可選） */
  readonly melodyGridStep?: number;
  /** MPC swing：>0.5 表示後拍延遲（Boom Bap） */
  readonly swingRatio?: number;
  readonly description: string;
}

/** Jersey Club — 2+3+2+3 細胞律動（syncopated bounce） */
const JERSEY_CLUB: GenreMicroTimingProfile = {
  id: "jersey_club",
  label: "Jersey Club",
  aliases: ["jersey", "jersey club", "club bounce", "157 bounce"],
  bpmRange: [130, 145],
  cycleBeats: 4,
  gridStep: 0.25,
  description:
    "Syncopated 2+3+2+3 kick bounce on 16th steps [0,2,5,7,10]; NOT straight quarter or 3+3+2+2 grid.",
  drums: {
    0: {
      expectedQuantiles: JERSEY_CLUB_KICK_BEATS,
      snapWeight: 1,
    },
    1: {
      expectedQuantiles: [1, 3],
      snapWeight: 0.85,
    },
    2: {
      expectedQuantiles: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
      snapWeight: 0.75,
    },
  },
};

/** Techno — Four-on-the-floor（16-step 格點 1,5,9,13 → beat 0,1,2,3） */
const TECHNO: GenreMicroTimingProfile = {
  id: "techno",
  label: "Techno",
  aliases: ["techno", "four on the floor", "4otf", "warehouse", "berlin"],
  bpmRange: [120, 140],
  cycleBeats: 4,
  gridStep: 0.25,
  description: "Four-on-the-floor kick on every quarter; hats on 16ths.",
  drums: {
    0: {
      expectedQuantiles: [0, 1, 2, 3],
      snapWeight: 0.95,
    },
    1: {
      expectedQuantiles: [1, 3],
      snapWeight: 0.88,
    },
    2: {
      expectedQuantiles: [
        0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25,
        3.5, 3.75,
      ],
      snapWeight: 0.7,
    },
  },
};

/** Boom Bap — 經典 1-3 snare + MPC swing */
const BOOM_BAP: GenreMicroTimingProfile = {
  id: "boom_bap",
  label: "Boom Bap",
  aliases: ["boom bap", "boom-bap", "90s hip hop", "golden age", "east coast"],
  bpmRange: [85, 100],
  cycleBeats: 4,
  gridStep: 0.25,
  swingRatio: 0.58,
  description: "Kick on 1 & late 3; snare on 2 & 4 with MPC swing on offbeats.",
  drums: {
    0: {
      expectedQuantiles: [0, 1.75, 2.5],
      snapWeight: 0.88,
    },
    1: {
      expectedQuantiles: [1, 3],
      snapWeight: 0.9,
    },
    2: {
      expectedQuantiles: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
      snapWeight: 0.72,
    },
  },
};

/** Trap — 808 slide + triplet hats */
const TRAP: GenreMicroTimingProfile = {
  id: "trap",
  label: "Trap",
  aliases: ["trap", "atlanta", "808 trap", "metro"],
  bpmRange: [130, 160],
  cycleBeats: 4,
  gridStep: 0.25,
  description: "Sparse syncopated kick; triplet hi-hat rolls.",
  drums: {
    0: {
      expectedQuantiles: [0, 1.5, 2.75, 3.25],
      snapWeight: 0.9,
    },
    1: {
      expectedQuantiles: [1, 3],
      snapWeight: 0.85,
    },
    2: {
      expectedQuantiles: [
        0, 0.33, 0.66, 1, 1.33, 1.66, 2, 2.33, 2.66, 3, 3.33, 3.66,
      ],
      snapWeight: 0.82,
    },
  },
};

/** UK Drill — sliding kick + triplet hats */
const DRILL: GenreMicroTimingProfile = {
  id: "drill",
  label: "Drill",
  aliases: ["drill", "uk drill", "chicago drill", "sliding 808"],
  bpmRange: [138, 150],
  cycleBeats: 4,
  gridStep: 0.25,
  description: "Delayed kick bounce; triplet hi-hats with sparse snare.",
  drums: {
    0: {
      expectedQuantiles: [0, 1.5, 2.5, 3],
      snapWeight: 0.91,
    },
    1: {
      expectedQuantiles: [1, 2.75, 3.5],
      snapWeight: 0.86,
    },
    2: {
      expectedQuantiles: [
        0, 0.33, 0.66, 1, 1.33, 1.66, 2, 2.33, 2.66, 3, 3.33, 3.66,
      ],
      snapWeight: 0.84,
    },
  },
};

/** House — 類 Techno 但略 swing */
const HOUSE: GenreMicroTimingProfile = {
  id: "house",
  label: "House",
  aliases: ["house", "deep house", "chicago house", "garage house"],
  bpmRange: [118, 128],
  cycleBeats: 4,
  gridStep: 0.25,
  description: "Four-on-the-floor kick with offbeat open hat.",
  drums: {
    0: {
      expectedQuantiles: [0, 1, 2, 3],
      snapWeight: 0.93,
    },
    1: {
      expectedQuantiles: [1, 3],
      snapWeight: 0.85,
    },
    2: {
      expectedQuantiles: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
      snapWeight: 0.78,
    },
  },
};

/** 泛用 fallback — 直拍 16 分格點 */
export const GENERIC_PROFILE: GenreMicroTimingProfile = {
  id: "generic",
  label: "Generic",
  aliases: [],
  bpmRange: [60, 200],
  cycleBeats: 4,
  gridStep: 0.25,
  melodyGridStep: 0.25,
  description: "Neutral 16th-note grid when genre is unknown.",
  drums: {
    0: { expectedQuantiles: [0, 1, 2, 3], snapWeight: 0.65 },
    1: { expectedQuantiles: [1, 3], snapWeight: 0.65 },
    2: {
      expectedQuantiles: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
      snapWeight: 0.6,
    },
  },
};

export const MICRO_TIMING_MATRIX: readonly GenreMicroTimingProfile[] = [
  JERSEY_CLUB,
  TECHNO,
  BOOM_BAP,
  TRAP,
  DRILL,
  HOUSE,
] as const;

export function profileToCriticSummary(profile: GenreMicroTimingProfile): string {
  const drumLines = (Object.entries(profile.drums) as [string, DrumQuantizationSpec][])
    .map(([role, spec]) => {
      const label = role === "0" ? "Kick" : role === "1" ? "Snare" : "Hi-hat";
      return `  ${label} (drumType=${role}): [${spec.expectedQuantiles.join(", ")}]`;
    })
    .join("\n");

  return [
    `Genre: ${profile.label} (${profile.id})`,
    `BPM range: ${profile.bpmRange[0]}-${profile.bpmRange[1]}`,
    `Cycle: ${profile.cycleBeats} beats | Grid: ${profile.gridStep} (16th)`,
    profile.swingRatio !== undefined
      ? `Swing ratio: ${profile.swingRatio}`
      : "Swing: straight",
    `Expected quantiles per drumType:`,
    drumLines,
    `Theory: ${profile.description}`,
  ].join("\n");
}

export function inferGenreProfile(
  userPrompt: string,
  rationale: string,
  trackNames: readonly string[]
): GenreMicroTimingProfile {
  const haystack = `${userPrompt} ${rationale} ${trackNames.join(" ")}`.toLowerCase();

  let best: GenreMicroTimingProfile | null = null;
  let bestScore = 0;

  for (const profile of MICRO_TIMING_MATRIX) {
    let score = 0;
    for (const alias of profile.aliases) {
      if (haystack.includes(alias)) {
        score += alias.length;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = profile;
    }
  }

  return best ?? GENERIC_PROFILE;
}

export function clampDrumType(raw: number): DrumTypeIndex {
  const n = Math.round(raw);
  if (n <= 0) return 0;
  if (n === 1) return 1;
  return 2;
}
