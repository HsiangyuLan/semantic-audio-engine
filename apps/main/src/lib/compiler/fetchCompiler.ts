import type { DAWSession } from "@sae/dsp-protocol";

import {
  type CompilerApiMeta,
  type CompilerApiResponse,
  isCompilerApiSuccess,
} from "@/lib/compiler/compilerApiTypes";

/** 整包 POST 上限（server 內含 LLM + MSC + Python offline render） */
export const CLIENT_COMPILER_TIMEOUT_MS = 65_000;

function decodeHeaderJson<T>(value: string | null, label: string): T {
  if (value === null || value.length === 0) {
    throw new Error(`Compiler 回應缺少 ${label} header`);
  }

  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    "=",
  );
  const bytes = Uint8Array.from(window.atob(padded), (char) =>
    char.charCodeAt(0),
  );
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

export async function fetchCompiler(
  userPrompt: string,
  currentSession?: DAWSession | null,
  externalSignal?: AbortSignal,
): Promise<{ session: DAWSession; meta: CompilerApiMeta }> {
  const ctrl = new AbortController();
  const timeoutId = setTimeout(() => ctrl.abort(), CLIENT_COMPILER_TIMEOUT_MS);

  if (externalSignal !== undefined) {
    if (externalSignal.aborted) {
      ctrl.abort();
    } else {
      externalSignal.addEventListener("abort", () => ctrl.abort(), {
        once: true,
      });
    }
  }

  try {
    const response = await fetch("/api/compiler", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userPrompt, currentSession }),
      signal: ctrl.signal,
    });

    const contentType = response.headers.get("Content-Type") ?? "";
    if (response.ok && contentType.includes("audio/wav")) {
      const session = decodeHeaderJson<DAWSession>(
        response.headers.get("X-DAW-Session"),
        "X-DAW-Session",
      );
      const meta = decodeHeaderJson<CompilerApiMeta>(
        response.headers.get("X-Compiler-Meta"),
        "X-Compiler-Meta",
      );
      return { session, meta };
    }

    const body = (await response.json()) as CompilerApiResponse;

    if (!response.ok || !isCompilerApiSuccess(body)) {
      const errMsg = !isCompilerApiSuccess(body)
        ? body.error
        : `HTTP ${response.status}`;
      throw new Error(errMsg ?? `HTTP ${response.status}`);
    }

    return { session: body.data, meta: body.meta };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(
        `Compiler 請求逾時 (${CLIENT_COMPILER_TIMEOUT_MS}ms)`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}
