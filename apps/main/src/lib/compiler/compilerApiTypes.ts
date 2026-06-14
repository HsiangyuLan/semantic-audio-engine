import type { DAWSession } from "@sae/dsp-protocol";

export type CompilerEngine = "gemini" | "gpt-4o" | "mock" | "procedural_edge";

export interface CompilerApiMeta {
  readonly engine: CompilerEngine;
  /** 僅在曾觸發降級時提供 */
  readonly fallbackReason?: string;
}

export interface CompilerApiSuccess {
  readonly success: true;
  readonly data: DAWSession;
  readonly meta: CompilerApiMeta;
}

export interface CompilerApiError {
  readonly success: false;
  readonly error: string;
  readonly meta?: Partial<CompilerApiMeta>;
}

export type CompilerApiResponse = CompilerApiSuccess | CompilerApiError;

export function isCompilerApiSuccess(
  body: CompilerApiResponse,
): body is CompilerApiSuccess {
  return body.success === true;
}
