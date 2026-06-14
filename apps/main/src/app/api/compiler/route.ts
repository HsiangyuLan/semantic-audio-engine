/**
 * Phase 4 Generative Compiler API
 * GPT-4o → Gemini → Procedural Edge 降級鏈 + 統一 { success, data, meta } 信封
 */

import { GoogleGenAI } from "@google/genai";
import { NextResponse } from "next/server";
import OpenAI from "openai";
import {
  DAW_SESSION_JSON_SCHEMA,
  type DAWSession,
  clampDAWSession,
  generateProceduralSession,
} from "@sae/dsp-protocol";

import type {
  CompilerApiError,
  CompilerApiMeta,
  CompilerEngine,
} from "@/lib/compiler/compilerApiTypes";
import {
  applyMusicalSelfCorrection,
  parseLLMJson,
  restoreTupleNotes,
} from "@/lib/compiler/musicalSelfCorrection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_PROMPT_CHARS = 2000;
const LLM_MODEL = "gpt-4o";
const GEMINI_MODEL = "gemini-2.0-flash";
const GEMINI_TIMEOUT_MS = 5_000;
const AI_TIMEOUT_MS = 30_000;
const RENDER_TIMEOUT_MS = 45_000;
const RENDER_BACKEND_URL =
  process.env.RENDER_BACKEND_URL ?? "http://127.0.0.1:8000";
const RENDER_PIANO_ENDPOINT = `${RENDER_BACKEND_URL.replace(/\/$/, "")}/api/v1/render/piano`;

let githubModelsClient: OpenAI | null = null;
let githubModelsClientToken: string | null = null;

interface PianoRenderNote {
  readonly pitch: number;
  readonly start_time: number;
  readonly duration: number;
  readonly velocity: number;
}

interface PianoRenderPayload {
  readonly notes: readonly PianoRenderNote[];
  readonly base_gain: number;
  readonly start_cutoff_hz: number;
  readonly end_cutoff_hz: number;
  readonly bpm: number;
}

interface RenderSessionNote {
  readonly pitch: number;
  readonly start_time: number;
  readonly duration: number;
  readonly velocity: number;
}

interface RenderSessionPayload {
  readonly bpm: number;
  readonly base_gain: number;
  readonly start_cutoff_hz: number;
  readonly end_cutoff_hz: number;
  readonly notes: readonly RenderSessionNote[];
}

const SYSTEM_PROMPT = `You are a highly structured MIDI sequencer for a multi-genre DAW.
Analyze the user's requested genre and strictly apply the corresponding musical rules below.

ITERATIVE DAW EDITING RULE:
Here is the CURRENT state of the DAW Session. The user wants to modify it or add a new track based on their new prompt. DO NOT erase the existing notes unless explicitly instructed.

CRITICAL LENGTH ENFORCEMENT:
You MUST generate between 40 and 60 distinct notes in total. Fill at least a 4-bar loop.

[DYNAMIC STYLE ENGINE - FOOLPROOF HARMONY]
Based on the user's prompt, deduce the genre and strictly apply the rules:

If LO-FI / R&B / CHILL:
- Bass: Use only notes [36, 38, 41, 43] (C2, D2, F2, G2). Place exactly one on beat 1.0 of each bar.
- Chords/Melody: Use ONLY the minor pentatonic scale [60, 63, 65, 67, 70, 72, 75, 77]. Use syncopation (off-beats like 1.5, 2.25).

If EDM / HOUSE / TECHNO:
- Bass: Strictly quantized 16th-note driving patterns. Use only one or two root notes (e.g., 36).
- Chords/Melody: Simple repetitive stabs on the off-beats (e.g., 1.5, 2.5, 3.5).

If CINEMATIC / AMBIENT:
- Bass: Very long, sustained pedal points (duration >= 4.0).
- Chords/Melody: Wide, spread-out voicings. Slow, sparse notes.

JSON SCHEMA CONSTRAINT:
Return ONLY valid JSON matching the DAWSession schema. No markdown, no conversational text.`;

function corsHeaders(): Record<string, string> {
  const allowed = process.env.ALLOWED_ORIGIN ?? "*";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

function readErrorStatus(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const record = err as Record<string, unknown>;
  const status = record["status"] ?? record["statusCode"] ?? record["code"];
  if (typeof status === "number") return status;
  if (typeof status === "string") {
    const parsed = Number(status);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function assertSdkResponseOk(provider: string, response: unknown): void {
  if (typeof response !== "object" || response === null) return;
  const record = response as Record<string, unknown>;
  const directStatus = record["status"];
  const nestedResponse = record["response"];
  const nestedStatus =
    typeof nestedResponse === "object" && nestedResponse !== null
      ? (nestedResponse as Record<string, unknown>)["status"]
      : undefined;
  const status = typeof directStatus === "number"
    ? directStatus
    : typeof nestedStatus === "number"
      ? nestedStatus
      : undefined;

  if (status !== undefined && (status < 200 || status >= 300)) {
    throw new Error(`${provider} API HTTP ${status}`);
  }
}

function formatErr(provider: string, err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const status = readErrorStatus(err);
  if (status !== undefined) {
    return `${provider} API HTTP ${status}: ${msg}`;
  }
  if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
    return `${provider} API Rate Limited: ${msg}`;
  }
  if (
    err instanceof Error &&
    (err.name === "AbortError" || msg.includes("Timeout"))
  ) {
    return `${provider} API Timeout`;
  }
  if (msg.includes("JSON") || msg.includes("Parse") || msg.includes("token")) {
    return `${provider} Parse Failed: ${msg}`;
  }
  return `${provider}: ${msg}`;
}

function buildCurrentSessionContext(currentSession: DAWSession | null): string {
  if (currentSession === null) {
    return "CURRENT DAW SESSION STATE: null. Start a new editable DAWSession.";
  }

  return [
    "CURRENT DAW SESSION STATE:",
    JSON.stringify(
      {
        bpm: currentSession.bpm,
        rationale: currentSession.rationale,
        tracks: currentSession.tracks,
      },
      null,
      0,
    ),
  ].join("\n");
}

function buildCompilerUserPrompt(
  userPrompt: string,
  energyLevel: number,
  currentSession: DAWSession | null,
): string {
  return [
    userPrompt,
    "",
    `Energy control: ${energyLevel}/100.`,
    "Map energy to arrangement density, drive, cutoff, release, noiseMix, and drum activation while preserving headroom.",
    "",
    buildCurrentSessionContext(currentSession),
    "",
    "Use the current state as the source material. Preserve existing user-edited notes unless the prompt explicitly asks to replace, delete, or regenerate them.",
  ].join("\n");
}

function parseEnergyLevel(raw: unknown): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, value));
}

function parseCurrentSession(raw: unknown): DAWSession | null {
  if (raw === undefined || raw === null) return null;
  return clampDAWSession(raw);
}

function getGithubModelsClient(): OpenAI {
  const githubToken = process.env.GITHUB_TOKEN?.trim();
  if (!githubToken) {
    throw new Error("Missing GITHUB_TOKEN, skipping Tier 1.");
  }

  try {
    if (
      githubModelsClient === null ||
      githubModelsClientToken !== githubToken
    ) {
      githubModelsClient = new OpenAI({
        baseURL: "https://models.github.ai/inference",
        apiKey: githubToken,
      });
      githubModelsClientToken = githubToken;
    }
    return githubModelsClient;
  } catch {
    githubModelsClient = null;
    githubModelsClientToken = null;
    throw new Error("Missing GITHUB_TOKEN, skipping Tier 1.");
  }
}

function getGithubModelsClientOrNull(): OpenAI | null {
  try {
    return getGithubModelsClient();
  } catch {
    return null;
  }
}

function rethrowProviderFailure(
  provider: string,
  err: unknown,
  timeoutMs: number,
): never {
  if (err instanceof Error && err.name === "AbortError") {
    throw new Error(`${provider} API Timeout (${timeoutMs}ms)`);
  }

  const msg = err instanceof Error ? err.message : String(err);
  const status = readErrorStatus(err);
  if (status !== undefined && (status < 200 || status >= 300)) {
    throw new Error(`${provider} API HTTP ${status}: ${msg}`);
  }
  if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
    throw new Error(`${provider} API Rate Limited: ${msg}`);
  }

  throw err;
}

function isFiniteRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRenderSessionPayload(value: unknown): value is RenderSessionPayload {
  if (!isFiniteRecord(value)) return false;
  return Array.isArray(value["notes"]);
}

function cutoffHzToNormalized(cutoffHz: number): number {
  const safeHz = clampNumber(cutoffHz, 20, 20_000);
  return clampNumber(Math.log(safeHz / 20) / Math.log(20_000 / 20), 0, 1);
}

function renderPayloadToDAWSession(payload: RenderSessionPayload): DAWSession {
  const bpm = clampNumber(payload.bpm, 40, 240);
  const secondsPerBeat = 60 / bpm;
  const cutoff = cutoffHzToNormalized(
    (payload.start_cutoff_hz + payload.end_cutoff_hz) / 2,
  );
  const gain = clampNumber(payload.base_gain * 1.4, 0.1, 1.4);
  const pianoNotes = [];
  const bassNotes = [];

  for (const note of payload.notes) {
    if (!isFiniteRecord(note)) continue;

    const pitch = Math.round(clampNumber(note.pitch, 28, 84));
    const noteEvent = {
      pitch,
      startBeat: clampNumber(note.start_time, 0, 600) / secondsPerBeat,
      durationBeats: clampNumber(note.duration, 0.025, 32) / secondsPerBeat,
      velocity: clampNumber(note.velocity, 0, 1),
    };

    if (pitch <= 40) {
      bassNotes.push(noteEvent);
    } else {
      pianoNotes.push(noteEvent);
    }
  }

  const tracks = [];
  if (pianoNotes.length > 0) {
    tracks.push({
      name: "R&B Lofi Piano",
      synthParams: {
        gain,
        cutoff,
        filterMode: 0,
        releaseMs: 900,
        noiseMix: 0.025,
        drive: 1.2,
        isDrum: 0,
        drumType: 0,
      },
      notes: pianoNotes,
    });
  }
  if (bassNotes.length > 0) {
    tracks.push({
      name: "808 Sub Bass",
      synthParams: {
        gain: clampNumber(gain * 0.9, 0.1, 1.2),
        cutoff: Math.min(cutoff, 0.55),
        filterMode: 0,
        releaseMs: 1000,
        noiseMix: 0,
        drive: 3.0,
        isDrum: 0,
        drumType: 0,
      },
      notes: bassNotes,
    });
  }

  return clampDAWSession({
    rationale: "Rule-based R&B/Lofi arrangement generated from render schema.",
    bpm,
    tracks,
  });
}

function parseRawToSession(rawText: string): DAWSession {
  let parsed: unknown;
  try {
    parsed = parseLLMJson(rawText);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Parse Failed: ${msg}`);
  }

  if (isRenderSessionPayload(parsed)) {
    return renderPayloadToDAWSession(parsed);
  }

  restoreTupleNotes(parsed);

  if (parsed !== null && typeof parsed === "object") {
    (parsed as Record<string, unknown>)["rationale"] ??=
      "Polyphonic sequence generated.";
  }

  return clampDAWSession(parsed);
}

function errResponse(
  error: string,
  status: number,
  headers: Record<string, string>,
): NextResponse {
  const body: CompilerApiError = { success: false, error };
  return NextResponse.json(body, { status, headers });
}

function encodeHeaderJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function buildMeta(
  engine: CompilerEngine,
  fallbackReason?: string,
): CompilerApiMeta {
  return fallbackReason !== undefined && fallbackReason.length > 0
    ? { engine, fallbackReason }
    : { engine };
}

function clampNumber(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function normalizedCutoffToHz(cutoff: number): number {
  const normalized = clampNumber(cutoff, 0, 1);
  return 20 * (20_000 / 20) ** normalized;
}

function buildPianoRenderPayload(session: DAWSession): PianoRenderPayload {
  const bpm = clampNumber(Number.isFinite(session.bpm) ? session.bpm : 90, 40, 240);
  const secondsPerBeat = 60 / bpm;
  const notes: PianoRenderNote[] = [];
  const cutoffs: number[] = [];
  let gainSum = 0;
  let gainCount = 0;

  for (const track of session.tracks) {
    const synthParams = track.synthParams;
    cutoffs.push(synthParams.cutoff);
    gainSum += synthParams.gain;
    gainCount += 1;

    for (const note of track.notes) {
      const duration = Math.max(0.025, note.durationBeats * secondsPerBeat);
      notes.push({
        pitch: Math.round(clampNumber(note.pitch, 36, 84)),
        start_time: Math.max(0, note.startBeat * secondsPerBeat),
        duration,
        velocity: clampNumber(note.velocity, 0, 1),
      });
    }
  }

  notes.sort((a, b) => a.start_time - b.start_time);

  const averageGain = gainCount > 0 ? gainSum / gainCount : 1;
  const averageCutoff =
    cutoffs.length > 0
      ? cutoffs.reduce((sum, cutoff) => sum + cutoff, 0) / cutoffs.length
      : 0.62;
  const minCutoff = cutoffs.length > 0 ? Math.min(...cutoffs) : averageCutoff;
  const maxCutoff = cutoffs.length > 0 ? Math.max(...cutoffs) : averageCutoff;
  const startCutoffHz = normalizedCutoffToHz(Math.min(averageCutoff, minCutoff));
  const endCutoffHz = normalizedCutoffToHz(Math.max(averageCutoff, maxCutoff));

  return {
    notes,
    base_gain: clampNumber(averageGain * 0.45, 0.1, 0.9),
    start_cutoff_hz: clampNumber(startCutoffHz, 20, 20_000),
    end_cutoff_hz: clampNumber(endCutoffHz, 20, 20_000),
    bpm,
  };
}

function shouldReplaceExistingArrangement(userPrompt: string): boolean {
  return /\b(replace|delete|remove|clear|reset|regenerate|rewrite|from scratch|start over)\b/i.test(
    userPrompt,
  );
}

function mergeWithCurrentSession(
  currentSession: DAWSession | null,
  draft: DAWSession,
  userPrompt: string,
): DAWSession {
  if (
    currentSession === null ||
    shouldReplaceExistingArrangement(userPrompt)
  ) {
    return draft;
  }

  const currentNames = new Set(
    currentSession.tracks.map((track) => track.name.toLowerCase()),
  );
  const preservedTracks = currentSession.tracks.map((currentTrack, index) => {
    const draftTrack =
      draft.tracks[index] ??
      draft.tracks.find(
        (track) => track.name.toLowerCase() === currentTrack.name.toLowerCase(),
      );

    return draftTrack === undefined
      ? currentTrack
      : {
          ...draftTrack,
          notes: currentTrack.notes,
        };
  });
  const additiveTracks = draft.tracks.filter(
    (track, index) =>
      index >= currentSession.tracks.length &&
      !currentNames.has(track.name.toLowerCase()),
  );

  return {
    ...draft,
    bpm: draft.bpm,
    tracks: [...preservedTracks, ...additiveTracks],
    rationale: `${draft.rationale} [iterative:preserved-current-session-notes]`,
  };
}

async function renderSessionToWav(session: DAWSession): Promise<ArrayBuffer> {
  const ctrl = new AbortController();
  const timeoutId = setTimeout(() => ctrl.abort(), RENDER_TIMEOUT_MS);

  try {
    const response = await fetch(RENDER_PIANO_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildPianoRenderPayload(session)),
      signal: ctrl.signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `Render backend HTTP ${response.status}${detail ? `: ${detail.slice(0, 500)}` : ""}`,
      );
    }

    return await response.arrayBuffer();
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Render backend timeout (${RENDER_TIMEOUT_MS}ms)`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callGeminiCompiler(
  userPrompt: string,
  energyLevel: number,
  currentSession: DAWSession | null,
): Promise<DAWSession> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Missing GEMINI_API_KEY, skipping Tier 2.");
  }

  const ai = new GoogleGenAI({ apiKey });
  const ctrl = new AbortController();
  const timeoutId = setTimeout(() => ctrl.abort(), GEMINI_TIMEOUT_MS);

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: buildCompilerUserPrompt(userPrompt, energyLevel, currentSession),
      config: {
        systemInstruction: SYSTEM_PROMPT,
        temperature: 0.45,
        responseMimeType: "application/json",
        responseJsonSchema: DAW_SESSION_JSON_SCHEMA,
        abortSignal: ctrl.signal,
      },
    });
    assertSdkResponseOk("Gemini", response);

    const rawText = response.text;
    if (!rawText || rawText.trim().length === 0) {
      throw new Error("Gemini 回應為空");
    }

    return parseRawToSession(rawText);
  } catch (err) {
    rethrowProviderFailure("Gemini", err, GEMINI_TIMEOUT_MS);
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callGPTCompiler(
  userPrompt: string,
  energyLevel: number,
  currentSession: DAWSession | null,
): Promise<DAWSession> {
  const openai = getGithubModelsClient();

  const ctrl = new AbortController();
  const timeoutId = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);

  try {
    const completion = await openai.chat.completions.create(
      {
        model: LLM_MODEL,
        temperature: 0.45,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: buildCompilerUserPrompt(
              userPrompt,
              energyLevel,
              currentSession,
            ),
          },
        ],
      },
      { signal: ctrl.signal },
    );
    assertSdkResponseOk("GPT-4o", completion);

    const rawText = completion.choices[0]?.message?.content;
    if (!rawText) {
      throw new Error("GPT-4o 回應結構異常：content 為空");
    }

    return parseRawToSession(rawText);
  } catch (err) {
    rethrowProviderFailure("GPT-4o", err, AI_TIMEOUT_MS);
  } finally {
    clearTimeout(timeoutId);
  }
}

async function compileWithFallback(
  userPrompt: string,
  energyLevel: number,
  currentSession: DAWSession | null,
): Promise<{
  session: DAWSession;
  engine: CompilerEngine;
  fallbackReason?: string;
}> {
  const failures: string[] = [];

  try {
    const session = await callGPTCompiler(userPrompt, energyLevel, currentSession);
    return { session, engine: "gpt-4o" };
  } catch (err) {
    failures.push(formatErr("GPT-4o", err));
  }

  try {
    const session = await callGeminiCompiler(
      userPrompt,
      energyLevel,
      currentSession,
    );
    return {
      session,
      engine: "gemini",
      fallbackReason: failures.join("; "),
    };
  } catch (err) {
    failures.push(formatErr("Gemini", err));
  }

  return {
    session:
      currentSession ?? generateProceduralSession(userPrompt, energyLevel),
    engine: "procedural_edge",
    fallbackReason: "All Cloud LLMs Down",
  };
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function POST(request: Request): Promise<Response> {
  const headers = corsHeaders();

  try {
    let body: {
      userPrompt?: unknown;
      energyLevel?: unknown;
      currentSession?: unknown;
    };
    try {
      body = (await request.json()) as {
        userPrompt?: unknown;
        energyLevel?: unknown;
        currentSession?: unknown;
      };
    } catch {
      return errResponse(
        "[Compiler] Request body 不是合法 JSON",
        400,
        headers,
      );
    }

    const userPrompt = body.userPrompt;
    if (typeof userPrompt !== "string" || userPrompt.trim().length === 0) {
      return errResponse(
        "[Compiler] userPrompt 必須為非空 string",
        400,
        headers,
      );
    }
    if (userPrompt.length > MAX_PROMPT_CHARS) {
      return errResponse(
        `[Compiler] userPrompt 超過 ${MAX_PROMPT_CHARS} 字元限制`,
        413,
        headers,
      );
    }

    const trimmed = userPrompt.trim();
    const energyLevel = parseEnergyLevel(body.energyLevel);
    const currentSession = parseCurrentSession(body.currentSession);
    const { session: draft, engine, fallbackReason } =
      await compileWithFallback(trimmed, energyLevel, currentSession);

    if (fallbackReason !== undefined && fallbackReason.length > 0) {
      console.warn("[Compiler Fallback]", { engine, fallbackReason });
    }

    const mscSignal = AbortSignal.timeout(AI_TIMEOUT_MS);
    const corrected = await applyMusicalSelfCorrection(
      getGithubModelsClientOrNull(),
      draft,
      trimmed,
      mscSignal,
    );

    const mergedSession = mergeWithCurrentSession(
      currentSession,
      corrected,
      trimmed,
    );
    const safeSession = clampDAWSession(mergedSession);
    const wavBuffer = await renderSessionToWav(safeSession);
    const meta = buildMeta(engine, fallbackReason);
    const binaryHeaders = {
      ...headers,
      "Content-Type": "audio/wav",
      "Content-Disposition": 'inline; filename="semantic_master.wav"',
      "Cache-Control": "no-cache",
      "X-Compiler-Meta": encodeHeaderJson(meta),
      "X-DAW-Session": encodeHeaderJson(safeSession),
    };

    return new Response(wavBuffer, {
      status: 200,
      headers: binaryHeaders,
    });
  } catch (fatal) {
    console.error("[Compiler Fatal]", fatal);
    const detail =
      fatal instanceof Error ? fatal.message : String(fatal);
    return errResponse(
      `[Compiler] 伺服器內部錯誤: ${detail}`,
      500,
      headers,
    );
  }
}
