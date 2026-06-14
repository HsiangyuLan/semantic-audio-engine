/**
 * =============================================================================
 *  Semantic Audio Engine — Phase 4 AI Compiler Schema
 *  ai_schema.ts
 *
 *  「矽基造物主」(Silicon Demiurge) 的潛在空間契約。
 *
 *  ─── 設計哲學：物理參數即潛在向量 ───
 *
 *   傳統 Preset 模型：
 *     UI → "Chill" / "Aggressive" 等離散字串 → 查表 → 固定參數組
 *
 *   Phase 4 Generative Latent Space 模型：
 *     UI → 任意自然語言 prompt → AI compiler → 5 維連續向量
 *     → SemanticBridge → SAB → C++ → 即時音色
 *
 *   AI 的角色：將「無限維度的語言空間」投影到「5 維可演奏物理空間」。
 *   每個 GenerativeVibe 是 R⁵ 中的一個座標點，由 AI 根據語意意圖選定。
 *   UI 上不再展示「預設」按鈕（它們仍存在於 Phase 3.6 作為 Preset baseline），
 *   主要交互改為文字 prompt 編譯。
 *
 *  ─── 為何 5 維而非 N 維 ───
 *
 *   人類聽覺研究顯示，多數音色感知差異可由 5~7 維特徵正交解釋
 *   (cf. Grey 1977, McAdams 1995 在 timbre space 上的實驗)：
 *     1. 響度 (loudness)            ← targetGain
 *     2. 頻譜質心 (spectral centroid) ← targetCutoff
 *     3. 頻譜形狀 (spectral shape)   ← filterMode (LPF/HPF)
 *     4. 包絡形狀 (envelope shape)   ← releaseMs
 *     5. 雜訊度 (noisiness)          ← noiseMix
 *
 *   恰好 5 維，與 Phase 3.6 的 PARAM 設計天然對應。
 *
 *  ─── rationale 欄位的意義 ───
 *
 *   AI 必須產生「編譯日誌」風格的解釋，幫助音訊工程師除錯與信任建立。
 *   UI 以 monospace 灰字顯示，營造《Compiler in the Wasteland》氛圍 —
 *   AI 不是聊天助手，是黑盒編譯器；輸出是工業日誌，非情感對話。
 *
 *  ─── SSOT 紀律 ───
 *
 *   範圍邊界 (PARAM_RANGES) 是「真相源」，跨四處同步：
 *     1. 此檔的 const PARAM_RANGES (TS 編譯期常數)
 *     2. apps/main/src/app/api/compiler/route.ts 的 server-side clamp
 *     3. SemanticBridge.commitParam 的 [0, 10000] wide-clamp 第二層保險
 *     4. apps/engine/src/dsp/dsp_core.cpp 的 process_audio_block clamp
 *
 *   AI 模型若回傳越界值會被自動 clamp，不會傳遞錯誤值到下游。
 * =============================================================================
 */

// =============================================================================
//  Phase 5.1 — DAW Session 多軌編曲資料結構
//
//  設計哲學：「對話即音樂」
//   Phase 4 的 GenerativeVibe 是「單點音色」，適合即興試音。
//   Phase 5.1 的 DAWSession 是「時間線樂譜」，可以排程播放多軌音符序列。
//
//  資料階層：
//   DAWSession
//    ├── rationale: string    (AI 編曲推理日誌)
//    ├── bpm: number          (全域節拍速度 60-200)
//    └── tracks: DAWTrack[]
//         ├── name: string         (如 "Deep Bass", "Ethereal Pad")
//         ├── synthParams: TrackSynthParams  (5D 音色向量)
//         └── notes: NoteEvent[]
//              ├── pitch: number         (MIDI 0-127)
//              ├── startBeat: number     (從 0 計數的拍點，float)
//              ├── durationBeats: number (持續拍數，float)
//              └── velocity: number      (0.0-1.0 演奏力度)
// =============================================================================

/** 8D 音色向量（含 soft-clip drive + 演算法鼓機模式） */
export interface TrackSynthParams {
  /** 線性增益乘數 [0, 2] */
  readonly gain: number;
  /** 正規化 cutoff [0, 1]，對數映射 20Hz~12kHz */
  readonly cutoff: number;
  /** 濾波模式：0=LPF, 1=HPF */
  readonly filterMode: number;
  /** Envelope release (ms) [10, 2000] */
  readonly releaseMs: number;
  /** 白噪音混合比例 [0, 0.1] */
  readonly noiseMix: number;
  /** 多項式 soft-clip 驅動量 [1.0, 5.0]；1.0=純淨不失真 */
  readonly drive: number;
  /** 0=合成器, 1=演算法鼓機 */
  readonly isDrum: number;
  /** 0=Kick/808, 1=Snare, 2=Hi-hat（僅 isDrum=1 時生效） */
  readonly drumType: number;
}

/** 一個音符事件：MIDI note + 拍點時間 + 力度 */
export interface NoteEvent {
  /** MIDI 音符號 [0, 127] */
  readonly pitch: number;
  /** 起始拍點（相對於 Session 起點，float） */
  readonly startBeat: number;
  /** 持續拍數（float，最小 0.0625 = 1/16 拍） */
  readonly durationBeats: number;
  /** 演奏力度 [0.0, 1.0]，送入 SemanticBridge.triggerNote */
  readonly velocity: number;
}

/** 單一軌道：音色 + 音符序列 */
export interface DAWTrack {
  /** 軌道名稱（供 UI 顯示，不影響音訊） */
  readonly name: string;
  /** 該軌道的 5D 音色向量 */
  readonly synthParams: TrackSynthParams;
  /** 音符陣列，順序任意（播放器需按 startBeat 排序） */
  readonly notes: readonly NoteEvent[];
}

/**
 * DAWSession — Phase 5.1 AI 編譯器的多軌輸出契約
 *
 * 一個完整的 4 小節（預設 16 拍）多軌編曲描述。
 * 引擎前端讀取後透過 setTimeout 序列化播放（暫行方案）。
 */
export interface DAWSession {
  /** AI 的編曲推理說明（樂理選擇、和弦進行意圖） */
  readonly rationale: string;
  /** 全域 BPM [60, 200] */
  readonly bpm: number;
  /** 軌道陣列（至少 2 軌：Bass + Lead 或同等概念） */
  readonly tracks: readonly DAWTrack[];
}

/** Gemini REST API responseSchema — DAWSession 版 */
export const GEMINI_DAW_SESSION_SCHEMA = {
  type: "OBJECT",
  properties: {
    rationale: {
      type: "STRING",
      description:
        "15-40 word english compiler log. Describe the genre, chord progression, and why you chose these sound parameters. Example: 'lo-fi chillhop at 75bpm. C-F-G-F bass loop with warm LPF pad. Slow release for hazy atmosphere.'",
    },
    bpm: {
      type: "NUMBER",
      description: "Tempo in BPM. Range [60, 200]. Common: 75-90 for chill, 120-140 for energetic.",
    },
    tracks: {
      type: "ARRAY",
      description: "At least 2 tracks. Each track has a name, synth params, and 8-16 note events spanning 16 beats (4 bars).",
      items: {
        type: "OBJECT",
        properties: {
          name: {
            type: "STRING",
            description: "Track name (e.g. 'Deep Bass', 'Ethereal Lead', 'Vinyl Pad').",
          },
          synthParams: {
            type: "OBJECT",
            properties: {
              gain:       { type: "NUMBER", description: "Linear gain multiplier [0, 2]. 1.0=unity." },
              cutoff:     { type: "NUMBER", description: "Normalized log-frequency cutoff [0,1]. 0=20Hz, 0.5=490Hz, 1.0=12kHz." },
              filterMode: { type: "NUMBER", description: "0.0=LPF (warm/dark/bass), 1.0=HPF (bright/metallic)." },
              releaseMs:  { type: "NUMBER", description: "Envelope release tail [10, 2000] ms." },
              noiseMix:   { type: "NUMBER", description: "White noise blend [0, 0.1]. 0=pure, 0.05=tape hiss." },
              drive:      { type: "NUMBER", description: "Soft-clip drive [1.0, 5.0]. 1.0=clean, 2.0-3.5=808/Jersey sub." },
              isDrum:     { type: "NUMBER", description: "0=synth, 1=procedural drum machine." },
              drumType:   { type: "NUMBER", description: "0=Kick/808, 1=Snare, 2=Hi-hat (when isDrum=1)." },
            },
            required: ["gain", "cutoff", "filterMode", "releaseMs", "noiseMix", "drive", "isDrum", "drumType"],
          },
          notes: {
            type: "ARRAY",
            description: "8-16 note events. startBeat is float offset from 0 (beat 0 = downbeat). durationBeats is how long the note holds.",
            items: {
              type: "OBJECT",
              properties: {
                pitch:         { type: "NUMBER", description: "MIDI note number [0,127]. Middle C=60, A4=69." },
                startBeat:     { type: "NUMBER", description: "Beat offset from session start (float, e.g. 0, 0.5, 1, 1.5...)." },
                durationBeats: { type: "NUMBER", description: "Note duration in beats (float, min 0.25)." },
                velocity:      { type: "NUMBER", description: "Velocity [0.0, 1.0]. 0.8=forte, 0.5=mezzo, 0.3=piano." },
              },
              required: ["pitch", "startBeat", "durationBeats", "velocity"],
            },
          },
        },
        required: ["name", "synthParams", "notes"],
      },
    },
  },
  required: ["rationale", "bpm", "tracks"],
} as const;

/**
 * JSON Schema（Draft 2020-12 子集）— 與 {@link DAWSession} 結構對齊，
 * 供 `@google/genai` 的 `config.responseJsonSchema` 使用（與 `responseSchema` 擇一）。
 *
 * @see https://cloud.google.com/vertex-ai/generative-ai/docs/multimodal/control-generated-output
 */
export const DAW_SESSION_JSON_SCHEMA = {
  type: "object",
  properties: {
    rationale: {
      type: "string",
      description:
        "15-40 word english compiler log: genre, chord progression, sound design.",
    },
    bpm: {
      type: "number",
      description: "Temp [60, 200] BPM.",
    },
    tracks: {
      type: "array",
      minItems: 2,
      description: "At least 2 tracks; each has name, synthParams, notes.",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Track display name." },
          synthParams: {
            type: "object",
            properties: {
              gain: { type: "number", description: "Linear gain [0, 2]." },
              cutoff: {
                type: "number",
                description: "Normalized log cutoff [0, 1].",
              },
              filterMode: {
                type: "number",
                description: "0=LPF, 1=HPF.",
              },
              releaseMs: {
                type: "number",
                description: "Release tail ms [10, 2000].",
              },
              noiseMix: {
                type: "number",
                description: "White noise blend [0, 0.1].",
              },
              drive: {
                type: "number",
                description: "Soft-clip drive [1.0, 5.0].",
              },
              isDrum: {
                type: "number",
                description: "0=synth, 1=procedural drum.",
              },
              drumType: {
                type: "number",
                description: "0=Kick, 1=Snare, 2=Hi-hat.",
              },
            },
            required: [
              "gain",
              "cutoff",
              "filterMode",
              "releaseMs",
              "noiseMix",
              "drive",
              "isDrum",
              "drumType",
            ],
          },
          notes: {
            type: "array",
            description: "Note events for this track.",
            items: {
              type: "object",
              properties: {
                pitch: {
                  type: "integer",
                  description: "MIDI note [0, 127].",
                },
                startBeat: {
                  type: "number",
                  description: "Beat offset from session start.",
                },
                durationBeats: {
                  type: "number",
                  description: "Hold duration in beats.",
                },
                velocity: {
                  type: "number",
                  description: "Note velocity [0, 1].",
                },
              },
              required: ["pitch", "startBeat", "durationBeats", "velocity"],
            },
          },
        },
        required: ["name", "synthParams", "notes"],
      },
    },
  },
  required: ["rationale", "bpm", "tracks"],
} as const;

// ─── Mock Fallback 資料（無 API Key 時用） ────────────────────────────────────

/**
 * 預設 lo-fi chillhop Mock Session：2 軌 × 16 拍 × BPM 75
 *
 * Bass：C-F-G-F 迴圈（C2→F2→G2→F2）× 4 小節
 * Pad ：C大調音階裝飾音 (C4-E4-G4-F4 半音序列)
 */
const MOCK_SESSION_LOFI: DAWSession = {
  bpm: 75,
  rationale:
    "(mock) lo-fi chillhop at 75bpm. C-F-G-F bass loop with warm LPF pads. Slow 800ms release for hazy tape atmosphere.",
  tracks: [
    {
      name: "Deep Bass",
      synthParams: { gain: 0.85, cutoff: 0.28, filterMode: 0, releaseMs: 180, noiseMix: 0.01, drive: 1.0, isDrum: 0, drumType: 0 },
      notes: [
        { pitch: 36, startBeat: 0,  durationBeats: 0.85, velocity: 0.8 },  // C2
        { pitch: 41, startBeat: 2,  durationBeats: 0.85, velocity: 0.75 }, // F2
        { pitch: 43, startBeat: 4,  durationBeats: 0.85, velocity: 0.8 },  // G2
        { pitch: 41, startBeat: 6,  durationBeats: 0.85, velocity: 0.7 },  // F2
        { pitch: 36, startBeat: 8,  durationBeats: 0.85, velocity: 0.8 },  // C2
        { pitch: 41, startBeat: 10, durationBeats: 0.85, velocity: 0.75 }, // F2
        { pitch: 43, startBeat: 12, durationBeats: 0.85, velocity: 0.8 },  // G2
        { pitch: 45, startBeat: 14, durationBeats: 1.8,  velocity: 0.7 },  // A2 (bar 4 end)
      ],
    },
    {
      name: "Vintage Pad",
      synthParams: { gain: 0.65, cutoff: 0.52, filterMode: 0, releaseMs: 850, noiseMix: 0.06, drive: 1.0, isDrum: 0, drumType: 0 },
      notes: [
        { pitch: 60, startBeat: 0,  durationBeats: 2, velocity: 0.55 }, // C4
        { pitch: 64, startBeat: 2,  durationBeats: 2, velocity: 0.5  }, // E4
        { pitch: 67, startBeat: 4,  durationBeats: 2, velocity: 0.55 }, // G4
        { pitch: 65, startBeat: 6,  durationBeats: 2, velocity: 0.5  }, // F4
        { pitch: 60, startBeat: 8,  durationBeats: 2, velocity: 0.55 }, // C4
        { pitch: 64, startBeat: 10, durationBeats: 2, velocity: 0.5  }, // E4
        { pitch: 67, startBeat: 12, durationBeats: 2, velocity: 0.55 }, // G4
        { pitch: 69, startBeat: 14, durationBeats: 2, velocity: 0.6  }, // A4
      ],
    },
  ],
};

type ProceduralModeName = "minor" | "dorian" | "major" | "phrygian";

const PROCEDURAL_SCALES: Record<ProceduralModeName, readonly number[]> = {
  minor: [0, 3, 7, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
};

const DARK_PROMPT_RE = /\b(sad|dark|ambient|moody|melancholy|noir|underwater|drone)\b/i;
const BRIGHT_PROMPT_RE = /\b(happy|bright|uplift|pop|major|sunny|hopeful)\b/i;
const CLUB_PROMPT_RE = /\b(drill|trap|club|jersey|dance|techno|rave|aggressive)\b/i;

function clampProceduralNumber(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function quantizeEnergy(energyLevel: number): number {
  return clampProceduralNumber(
    Number.isFinite(energyLevel) ? energyLevel : 50,
    0,
    100,
  );
}

function chooseProceduralContext(userPrompt: string, energyLevel: number): {
  root: number;
  rootName: string;
  mode: ProceduralModeName;
} {
  if (DARK_PROMPT_RE.test(userPrompt)) {
    return {
      root: energyLevel > 70 ? 38 : 45,
      rootName: energyLevel > 70 ? "D" : "A",
      mode: userPrompt.toLowerCase().includes("ambient") ? "dorian" : "minor",
    };
  }
  if (BRIGHT_PROMPT_RE.test(userPrompt)) {
    return { root: 36, rootName: "C", mode: "major" };
  }
  if (CLUB_PROMPT_RE.test(userPrompt) || energyLevel > 80) {
    return { root: 42, rootName: "F#", mode: "phrygian" };
  }
  return { root: 43, rootName: "G", mode: "dorian" };
}

function markovNextIndex(previousIndex: number, scaleLength: number, energy: number): number {
  const r = Math.random();
  const jumpBias = energy / 100;
  const delta =
    r < 0.18 ? 0 :
    r < 0.52 ? 1 :
    r < 0.78 ? -1 :
    r < 0.9 ? (jumpBias > 0.65 ? 2 : -2) :
    Math.round((Math.random() * 2 - 1) * (1 + jumpBias * 3));

  return (previousIndex + delta + scaleLength) % scaleLength;
}

function scalePitch(
  root: number,
  scale: readonly number[],
  scaleIndex: number,
  octaveOffset: number,
): number {
  const degree = ((scaleIndex % scale.length) + scale.length) % scale.length;
  const semitone = scale[degree] ?? 0;
  return Math.round(
    clampProceduralNumber(root + semitone + octaveOffset, 36, 84),
  );
}

function buildMarkovBassNotes(
  root: number,
  scale: readonly number[],
  energy: number,
): readonly NoteEvent[] {
  const notes: NoteEvent[] = [];
  let scaleIndex = 0;
  const density = energy > 75 ? 16 : energy > 45 ? 12 : 8;
  const step = 16 / density;

  for (let i = 0; i < density; i += 1) {
    scaleIndex = i === 0 ? 0 : markovNextIndex(scaleIndex, scale.length, energy);
    const startBeat = Number((i * step).toFixed(3));
    const isAnchor = i % Math.max(1, Math.round(4 / step)) === 0;
    notes.push({
      pitch: isAnchor ? clampProceduralNumber(root, 36, 84) : scalePitch(root, scale, scaleIndex, 0),
      startBeat,
      durationBeats: energy > 70 ? 0.45 : 0.85,
      velocity: clampProceduralNumber(0.58 + energy / 250 + Math.random() * 0.12, 0, 1),
    });
  }

  return notes;
}

function buildMarkovPadNotes(
  root: number,
  scale: readonly number[],
  energy: number,
): readonly NoteEvent[] {
  const notes: NoteEvent[] = [];
  let scaleIndex = Math.floor(Math.random() * scale.length);
  const chordStarts = [0, 4, 8, 12];
  const chordSize = energy > 65 ? 3 : 2;

  for (const startBeat of chordStarts) {
    scaleIndex = markovNextIndex(scaleIndex, scale.length, energy);
    for (let voice = 0; voice < chordSize; voice += 1) {
      const voiceIndex = scaleIndex + voice * 2;
      notes.push({
        pitch: scalePitch(root, scale, voiceIndex, 24),
        startBeat,
        durationBeats: energy > 70 ? 3.5 : 4,
        velocity: clampProceduralNumber(0.36 + energy / 500 + voice * 0.04, 0, 1),
      });
    }
  }

  return notes;
}

function buildProceduralDrumNotes(energy: number): readonly NoteEvent[] {
  const notes: NoteEvent[] = [];
  for (let beat = 0; beat < 16; beat += 1) {
    notes.push({
      pitch: 36,
      startBeat: beat,
      durationBeats: 0.25,
      velocity: beat % 4 === 0 ? 0.95 : 0.72,
    });
    if (energy > 88 && beat % 2 === 1) {
      notes.push({
        pitch: 42,
        startBeat: beat + 0.5,
        durationBeats: 0.125,
        velocity: 0.48,
      });
    }
  }
  return notes;
}

function proceduralSynthParams(
  role: "bass" | "pad" | "drum",
  energy: number,
): TrackSynthParams {
  const e = energy / 100;
  const highEnergyDrive = energy > 80 ? 1.6 + e * 1.4 : 1 + e * 0.55;

  if (role === "drum") {
    return {
      gain: clampProceduralNumber(0.75 + e * 0.5, 0, 2),
      cutoff: clampProceduralNumber(0.45 + e * 0.45, 0, 1),
      filterMode: 0,
      releaseMs: clampProceduralNumber(90 - e * 35, 10, 2000),
      noiseMix: clampProceduralNumber(0.02 + e * 0.05, 0, 0.1),
      drive: highEnergyDrive,
      isDrum: 1,
      drumType: 0,
    };
  }

  return {
    gain: role === "bass"
      ? clampProceduralNumber(0.72 + e * 0.42, 0, 2)
      : clampProceduralNumber(0.46 + e * 0.2, 0, 2),
    cutoff: role === "bass"
      ? clampProceduralNumber(0.22 + e * 0.3, 0, 1)
      : clampProceduralNumber(0.36 + e * 0.42, 0, 1),
    filterMode: role === "pad" && energy > 72 ? 1 : 0,
    releaseMs: role === "pad"
      ? clampProceduralNumber(1200 - e * 420, 10, 2000)
      : clampProceduralNumber(260 - e * 120, 10, 2000),
    noiseMix: role === "pad"
      ? clampProceduralNumber(0.035 + (1 - e) * 0.045, 0, 0.1)
      : clampProceduralNumber(0.006 + e * 0.018, 0, 0.1),
    drive: highEnergyDrive,
    isDrum: 0,
    drumType: 0,
  };
}

/**
 * 零相依的邊緣即興編曲器。當雲端 LLM 全數限流或斷網時，
 * 仍以語意關鍵字、energy 與一階 Markov walker 產生合法 DAWSession。
 */
export function generateProceduralSession(
  userPrompt: string,
  energyLevel: number,
): DAWSession {
  const energy = quantizeEnergy(energyLevel);
  const context = chooseProceduralContext(userPrompt, energy);
  const scale = PROCEDURAL_SCALES[context.mode];
  const bpm = Math.round(clampProceduralNumber(68 + energy * 0.92, 60, 160));
  const tracks: DAWTrack[] = [
    {
      name: "Edge Markov Bass",
      synthParams: proceduralSynthParams("bass", energy),
      notes: buildMarkovBassNotes(context.root, scale, energy),
    },
    {
      name: "Edge Generative Pad",
      synthParams: proceduralSynthParams("pad", energy),
      notes: buildMarkovPadNotes(context.root, scale, energy),
    },
  ];

  if (energy > 80) {
    tracks.push({
      name: "Edge Pulse Drums",
      synthParams: proceduralSynthParams("drum", energy),
      notes: buildProceduralDrumNotes(energy),
    });
  }

  return clampDAWSession({
    bpm,
    rationale:
      `(procedural_edge) ${context.rootName} ${context.mode} Markov session. Energy ${Math.round(energy)} mapped to drive, density, cutoff, release, and ${energy > 80 ? "drum activation" : "synth-only restraint"}.`,
    tracks,
  });
}

// ─── DAWSession 防禦性解析器 ─────────────────────────────────────────────────

function clampNum(v: unknown, fallback: number, lo: number, hi: number): number {
  const n = typeof v === "number" ? v : Number(v);
  const safe = Number.isFinite(n) ? n : fallback;
  return Math.max(lo, Math.min(hi, safe));
}

function clampSynthParams(raw: unknown): TrackSynthParams {
  const p = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    gain:       clampNum(p["gain"],       1.0, PARAM_RANGES.targetGain.min,   PARAM_RANGES.targetGain.max),
    cutoff:     clampNum(p["cutoff"],     0.5, PARAM_RANGES.targetCutoff.min, PARAM_RANGES.targetCutoff.max),
    filterMode: clampNum(p["filterMode"], 0.0, PARAM_RANGES.filterMode.min,   PARAM_RANGES.filterMode.max),
    releaseMs:  clampNum(p["releaseMs"],  200, PARAM_RANGES.releaseMs.min,    PARAM_RANGES.releaseMs.max),
    noiseMix:   clampNum(p["noiseMix"],   0.0, PARAM_RANGES.noiseMix.min,     PARAM_RANGES.noiseMix.max),
    drive:      clampNum(p["drive"],      1.0, PARAM_RANGES.drive.min,        PARAM_RANGES.drive.max),
    isDrum:     clampNum(p["isDrum"],     0.0, PARAM_RANGES.isDrum.min,       PARAM_RANGES.isDrum.max),
    drumType:   clampNum(p["drumType"],   0.0, PARAM_RANGES.drumType.min,     PARAM_RANGES.drumType.max),
  };
}

function clampNote(raw: unknown): NoteEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const n = raw as Record<string, unknown>;
  const pitch = Math.round(clampNum(n["pitch"], 60, 0, 127));
  const startBeat = clampNum(n["startBeat"], 0, 0, 9999);
  const durationBeats = clampNum(n["durationBeats"], 0.5, 0.0625, 32);
  const velocity = clampNum(n["velocity"], 0.7, 0, 1);
  return { pitch, startBeat, durationBeats, velocity };
}

function clampTrack(raw: unknown, idx: number): DAWTrack {
  const t = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const name =
    typeof t["name"] === "string" && t["name"].length > 0
      ? t["name"]
      : `Track ${idx + 1}`;
  const synthParams = clampSynthParams(t["synthParams"]);
  const notesRaw = Array.isArray(t["notes"]) ? (t["notes"] as unknown[]) : [];
  const notes = notesRaw.flatMap((n) => {
    const evt = clampNote(n);
    return evt !== null ? [evt] : [];
  });
  return { name, synthParams, notes };
}

/**
 * 將任意 AI 輸出 clamp 為合法的 DAWSession
 * 容錯保證：即使 AI 回傳 NaN / 超界值 / 缺欄，輸出仍結構完整。
 * 若 tracks 為空陣列，注入 MOCK_SESSION_LOFI 的 tracks 作為 fallback。
 */
export function clampDAWSession(input: unknown): DAWSession {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;

  const rationale =
    typeof raw["rationale"] === "string" && raw["rationale"].length > 0
      ? raw["rationale"]
      : "(no rationale provided)";

  const bpm = clampNum(raw["bpm"], 90, 40, 240);

  const tracksRaw = Array.isArray(raw["tracks"]) ? (raw["tracks"] as unknown[]) : [];
  const tracks = tracksRaw.length > 0
    ? tracksRaw.map((t, i) => clampTrack(t, i))
    : MOCK_SESSION_LOFI.tracks; // 防禦 fallback：防空 tracks

  return { rationale, bpm, tracks };
}

/** 回傳 MOCK_SESSION_LOFI（keyword matching 後的 fallback 入口） */
export function getMockDAWSession(keyword?: string): DAWSession {
  void keyword; // 未來可依 keyword 選不同 mock
  return MOCK_SESSION_LOFI;
}

/**
 * GenerativeVibe — AI 編譯器的標準輸出契約（Phase 4 保留，向後相容）
 *
 * 5 維連續物理參數 + 1 個編譯日誌字串。
 * 任何 AI 模型（Gemini / GPT / Claude / 本地 LLM）都必須以此 shape 回傳。
 */
export interface GenerativeVibe {
  /** 線性增益乘數 (0=靜音, 1=unity, >1.5=AGC 軟飽和介入) */
  readonly targetGain: number;

  /** 正規化 cutoff 頻率 [0, 1]，對數映射為 [20Hz, 12kHz] */
  readonly targetCutoff: number;

  /** 濾波模式：0.0=LPF (暖暗), 1.0=HPF (玻璃) — C++ 用 > 0.5 閾值判定 */
  readonly filterMode: number;

  /** Envelope release 時長 (ms)，範圍 [10, 2000] */
  readonly releaseMs: number;

  /** 白噪音混合比例 [0, 0.1]，0=純淨, 0.05=磁帶底噪 */
  readonly noiseMix: number;

  /**
   * AI 的編譯邏輯說明（10~30 詞英文）。
   * 風格要求：簡短、技術性、像 compiler 的 verbose log。
   * 範例："Detected 'underwater' theme. Lowered cutoff to 0.25 (LPF) and
   *        extended release to 1200ms for ambient submersion."
   */
  readonly rationale: string;
}

/**
 * 物理範圍 SSOT
 * server / bridge / C++ 三處 clamp 都應參考此處。
 */
export const PARAM_RANGES = {
  targetGain:   { min: 0.0,  max: 2.0    },
  targetCutoff: { min: 0.0,  max: 1.0    },
  filterMode:   { min: 0.0,  max: 1.0    },
  releaseMs:    { min: 10.0, max: 2000.0 },
  noiseMix:     { min: 0.0,  max: 0.1    },
  drive:        { min: 1.0,  max: 5.0    },
  isDrum:       { min: 0.0,  max: 1.0    },
  drumType:     { min: 0.0,  max: 2.0    },
} as const;

/**
 * Gemini REST API 用的 responseSchema (符合 OpenAPI 3.0 子集)
 *
 * ⚠️ Gemini 要求類型字串為 UPPERCASE (OBJECT, NUMBER, STRING)，與標準 JSON Schema
 *    的 lowercase 不同。OpenAI / Claude 的 schema 需另寫 lowercase 版本。
 */
export const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    targetGain: {
      type: "NUMBER",
      description: `Volume multiplier. Range [${PARAM_RANGES.targetGain.min}, ${PARAM_RANGES.targetGain.max}].`,
    },
    targetCutoff: {
      type: "NUMBER",
      description: `Normalized log-frequency cutoff. Range [${PARAM_RANGES.targetCutoff.min}, ${PARAM_RANGES.targetCutoff.max}]. 0=20Hz, 0.5=489Hz, 1.0=12kHz.`,
    },
    filterMode: {
      type: "NUMBER",
      description: "0.0 for LPF (warm/dark), 1.0 for HPF (glassy/metallic).",
    },
    releaseMs: {
      type: "NUMBER",
      description: `Envelope release tail in milliseconds. Range [${PARAM_RANGES.releaseMs.min}, ${PARAM_RANGES.releaseMs.max}].`,
    },
    noiseMix: {
      type: "NUMBER",
      description: `White noise blend ratio. Range [${PARAM_RANGES.noiseMix.min}, ${PARAM_RANGES.noiseMix.max}]. 0=pure, 0.05=tape hiss.`,
    },
    rationale: {
      type: "STRING",
      description:
        "Brief 10-30 word english explanation of physics choices, formatted as a compiler verbose log line.",
    },
  },
  required: [
    "targetGain",
    "targetCutoff",
    "filterMode",
    "releaseMs",
    "noiseMix",
    "rationale",
  ],
} as const;

/**
 * 將任意輸入 clamp 為合法的 GenerativeVibe
 *
 * 容錯保證：即使 AI 回傳 NaN / 字串 / 超界值，輸出仍為合法 GenerativeVibe。
 * 用於 server side 最後一道防禦。
 */
export function clampGenerativeVibe(input: unknown): GenerativeVibe {
  const raw = (input ?? {}) as Record<string, unknown>;

  const num = (v: unknown, fallback: number): number => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : fallback;
  };

  const clamp = (v: number, lo: number, hi: number): number =>
    Math.max(lo, Math.min(hi, v));

  const targetGain = clamp(
    num(raw["targetGain"], 1.0),
    PARAM_RANGES.targetGain.min,
    PARAM_RANGES.targetGain.max
  );
  const targetCutoff = clamp(
    num(raw["targetCutoff"], 1.0),
    PARAM_RANGES.targetCutoff.min,
    PARAM_RANGES.targetCutoff.max
  );
  const filterMode = clamp(
    num(raw["filterMode"], 0.0),
    PARAM_RANGES.filterMode.min,
    PARAM_RANGES.filterMode.max
  );
  const releaseMs = clamp(
    num(raw["releaseMs"], 50.0),
    PARAM_RANGES.releaseMs.min,
    PARAM_RANGES.releaseMs.max
  );
  const noiseMix = clamp(
    num(raw["noiseMix"], 0.0),
    PARAM_RANGES.noiseMix.min,
    PARAM_RANGES.noiseMix.max
  );

  const rationale =
    typeof raw["rationale"] === "string" && raw["rationale"].length > 0
      ? raw["rationale"]
      : "(no rationale provided)";

  return {
    targetGain,
    targetCutoff,
    filterMode,
    releaseMs,
    noiseMix,
    rationale,
  };
}
