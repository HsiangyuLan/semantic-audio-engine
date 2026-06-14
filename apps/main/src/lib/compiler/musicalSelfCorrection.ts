/**
 * Musical Self-Correction Architecture — 雙環自我修正管線
 *
 * Ring 1 (Critic LLM): 音樂總監審查 + JSON 修正
 * Ring 2 (Generic Quantizer): 確定性 Micro-timing Snap
 */

import type OpenAI from "openai";
import { clampDAWSession, type DAWSession } from "@sae/dsp-protocol";

import { applyGenericQuantizer, alignmentScore } from "./genericQuantizer";
import {
  inferGenreProfile,
  profileToCriticSummary,
  type GenreMicroTimingProfile,
} from "./microTimingMatrix";

const CRITIC_TIMEOUT_MS = 12_000;
const CRITIC_MODEL = "gpt-4o";
const ALIGNMENT_THRESHOLD = 0.72;

const CRITIC_SYSTEM_PROMPT = `You are a strict Music Director (Critic stage) in a dual-loop compiler.

Your ONLY job: validate and correct a draft DAWSession JSON against the supplied Micro-timing Pattern Matrix.

Rules:
1. Compare each drum track's drumType (0=Kick, 1=Snare, 2=Hi-hat) with its note startBeat arrays.
2. If rhythmic placement is wrong for the genre (e.g. Jersey Club kick on straight quarters instead of syncopated 2+3+2+3 bounce), TRANSLATE startBeat values to align with the matrix quantiles.
3. Preserve synthParams, pitch, velocity, durationBeats unless clearly broken.
4. Keep 2-4 tracks. Preserve dense piano performances: a piano/keys track should keep 30-50 notes when present, including chords, passing notes, and top-line motion.
5. Output ONLY valid JSON (same schema as input). No prose.

Correction strategy:
- Shift misplaced hits to nearest canonical quantile in the same bar cycle.
- Tile patterns across 16-beat (4-bar) phrase when sparse.
- Do NOT invent new tracks.`;

export function parseLLMJson(rawText: string): unknown {
  const cleanText = rawText
    .replace(/^```(?:json|JSON)?\s*/m, "")
    .replace(/\s*```\s*$/m, "")
    .trim();
  return JSON.parse(cleanText) as unknown;
}

export function restoreTupleNotes(parsed: unknown): void {
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    !Array.isArray((parsed as Record<string, unknown>).tracks)
  ) {
    return;
  }

  const sessionBody = parsed as Record<string, unknown>;
  const tracks = sessionBody["tracks"] as unknown[];

  tracks.forEach((track) => {
    if (track === null || typeof track !== "object") return;
    const t = track as Record<string, unknown>;
    const notes = t["notes"];
    if (!Array.isArray(notes) || notes.length === 0) return;
    if (!Array.isArray(notes[0])) return;

    t["notes"] = notes.map((n: unknown) => {
      const tuple = n as number[];
      return {
        pitch: Math.round(tuple[0] ?? 60),
        startBeat: Number(tuple[1] ?? 0),
        durationBeats: Number(tuple[2] ?? 1),
        velocity: Number(tuple[3] ?? 0.8),
      };
    });
  });
}

async function runCriticCorrection(
  openai: OpenAI,
  draft: DAWSession,
  profile: GenreMicroTimingProfile,
  userPrompt: string,
  parentSignal: AbortSignal
): Promise<DAWSession | null> {
  const criticCtrl = new AbortController();
  const onAbort = (): void => criticCtrl.abort();
  parentSignal.addEventListener("abort", onAbort);

  const timeoutId = setTimeout(() => criticCtrl.abort(), CRITIC_TIMEOUT_MS);

  try {
    const matrixSummary = profileToCriticSummary(profile);
    const draftJson = JSON.stringify(
      {
        bpm: draft.bpm,
        rationale: draft.rationale,
        tracks: draft.tracks,
      },
      null,
      0
    );

    const completion = await openai.chat.completions.create(
      {
        model: CRITIC_MODEL,
        temperature: 0.15,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: CRITIC_SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              `User prompt: ${userPrompt}`,
              "",
              "Micro-timing Pattern Matrix:",
              matrixSummary,
              "",
              "Draft DAWSession JSON to validate and correct:",
              draftJson,
            ].join("\n"),
          },
        ],
      },
      { signal: criticCtrl.signal }
    );

    const rawText = completion.choices[0]?.message?.content;
    if (!rawText) return null;

    const parsed = parseLLMJson(rawText);
    restoreTupleNotes(parsed);

    if (parsed !== null && typeof parsed === "object") {
      const body = parsed as Record<string, unknown>;
      body["rationale"] =
        typeof body["rationale"] === "string" && body["rationale"].length > 0
          ? `${body["rationale"]} [MSC:critic]`
          : `${draft.rationale} [MSC:critic]`;
    }

    return clampDAWSession(parsed);
  } catch (err) {
    console.warn("[MSC] Critic loop skipped or failed:", err);
    return null;
  } finally {
    clearTimeout(timeoutId);
    parentSignal.removeEventListener("abort", onAbort);
  }
}

/**
 * 完整自我修正管線：Critic LLM → Generic Quantizer
 */
export async function applyMusicalSelfCorrection(
  openai: OpenAI | null,
  draft: DAWSession,
  userPrompt: string,
  parentSignal?: AbortSignal
): Promise<DAWSession> {
  const profile = inferGenreProfile(
    userPrompt,
    draft.rationale,
    draft.tracks.map((t) => t.name)
  );

  let working = draft;
  const scoreBefore = alignmentScore(working, profile);

  if (
    openai !== null &&
    parentSignal !== undefined &&
    !parentSignal.aborted &&
    scoreBefore < ALIGNMENT_THRESHOLD
  ) {
    const corrected = await runCriticCorrection(
      openai,
      working,
      profile,
      userPrompt,
      parentSignal
    );
    if (corrected !== null) {
      working = corrected;
    }
  }

  working = applyGenericQuantizer(working, profile);

  const scoreAfter = alignmentScore(working, profile);
  const tag = `[MSC:align ${(scoreAfter * 100).toFixed(0)}%/${profile.id}]`;
  if (!working.rationale.includes(tag)) {
    working = {
      ...working,
      rationale: `${working.rationale} ${tag}`,
    };
  }

  console.log(
    `[MSC] genre=${profile.id} align ${(scoreBefore * 100).toFixed(0)}%→${(scoreAfter * 100).toFixed(0)}%`
  );

  return working;
}
