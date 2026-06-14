"use client";

import { CornerDownLeft, Mic, Sparkles } from "lucide-react";
import { useCallback, useState } from "react";

import type { CompilerEngine } from "@/lib/compiler/compilerApiTypes";
import { useDawWorkspace } from "@/lib/workspace/DawWorkspaceContext";
import { cn } from "@/lib/utils";

const SUGGESTIONS = [
  "G 小調，135 BPM，環境音鋼琴 + 侵略性合成貝斯",
  "溫暖的爵士四重奏，慢速 swing",
  "Lo-fi hip-hop，帶 vinyl 雜訊與懶散鼓組",
] as const;

const ENGINE_LABELS: Record<CompilerEngine, string> = {
  gemini: "GEMINI",
  "gpt-4o": "GPT-4O",
  mock: "MOCK",
  procedural_edge: "PROCEDURAL EDGE",
};

export function IntentConsole(): React.ReactElement {
  const { submitPrompt, isCompiling, compileMeta } = useDawWorkspace();
  const [value, setValue] = useState("");
  const [history, setHistory] = useState<string[]>([]);

  const submit = useCallback(
    async (text: string): Promise<void> => {
      const trimmed = text.trim();
      if (trimmed.length === 0 || isCompiling) return;

      setHistory((items) => [trimmed, ...items].slice(0, 3));
      setValue("");
      await submitPrompt(trimmed);
    },
    [isCompiling, submitPrompt],
  );

  const showDegraded =
    !isCompiling &&
    compileMeta?.fallbackReason !== undefined &&
    compileMeta.fallbackReason.length > 0;

  const engineLabel =
    isCompiling && compileMeta === null
      ? "…"
      : compileMeta !== null
        ? ENGINE_LABELS[compileMeta.engine]
        : null;

  return (
    <section className="shrink-0 border-b border-neutral-800 bg-[#1A1A1A] px-6 py-4">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-sae-amber" aria-hidden />
          <span
            className="text-[10px] tracking-[0.3em] text-sae-amber"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            INTENT CONSOLE
          </span>
          <span className="text-[10px] tracking-[0.15em] text-neutral-500">
            描述你想要的聲音 — 系統會生成可編輯的 MIDI
          </span>
          {engineLabel !== null ? (
            <span
              className="ml-auto text-[10px] tracking-[0.2em] text-neutral-500"
              style={{ fontFamily: "ui-monospace, monospace" }}
            >
              ENGINE:{" "}
              <span className="text-sae-amber">{engineLabel}</span>
            </span>
          ) : null}
        </div>

        <div className="flex h-12 items-center gap-3 rounded border border-neutral-800 bg-[#121212] px-4 transition-colors focus-within:border-sae-amber/50">
          <span
            className="text-[15px] text-sae-amber"
            style={{ fontFamily: "ui-monospace, monospace" }}
            aria-hidden
          >
            ›
          </span>
          <input
            value={value}
            disabled={isCompiling}
            onChange={(event) => {
              setValue(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void submit(value);
              }
            }}
            placeholder="例如：溫暖的鋼琴旋律，C 大調，90 BPM…"
            className="min-w-0 flex-1 bg-transparent text-sm text-neutral-100 outline-none placeholder:text-neutral-600 disabled:opacity-50"
          />
          <button
            type="button"
            className="p-1 text-neutral-500 transition-colors hover:text-sae-amber"
            aria-label="Voice input"
          >
            <Mic className="h-4 w-4" />
          </button>
          <div className="h-5 w-px bg-neutral-800" />
          <button
            type="button"
            disabled={isCompiling || value.trim().length === 0}
            onClick={() => {
              void submit(value);
            }}
            className={cn(
              "flex items-center gap-1.5 text-[11px] tracking-wider transition-colors",
              "disabled:cursor-not-allowed disabled:opacity-40",
              isCompiling
                ? "text-neutral-400"
                : "text-sae-amber hover:text-sae-amber-soft",
            )}
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            {isCompiling ? (
              "COMPILING..."
            ) : (
              <>
                GENERATE
                <CornerDownLeft className="h-3 w-3" aria-hidden />
              </>
            )}
          </button>
        </div>

        {showDegraded ? (
          <div
            className={cn(
              "max-h-32 overflow-y-auto overscroll-contain rounded border",
              "border-sae-amber/40 bg-sae-amber/5 px-3 py-2",
              "text-xs leading-relaxed text-sae-amber break-words",
            )}
            style={{ fontFamily: "ui-monospace, monospace" }}
            role="status"
          >
            <span className="block font-medium tracking-wide">DEGRADED</span>
            <span className="mt-1 block text-sae-amber/90">
              {compileMeta?.fallbackReason}
            </span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <span
            className="text-[10px] tracking-[0.2em] text-neutral-600"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            SUGGEST
          </span>
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              disabled={isCompiling}
              onClick={() => {
                void submit(suggestion);
              }}
              className="rounded-full border border-neutral-800 px-3 py-1 text-[11px] text-neutral-400 transition-colors hover:border-sae-amber/40 hover:text-sae-amber disabled:opacity-40"
            >
              {suggestion}
            </button>
          ))}
          {history.length > 0 ? (
            <span
              className="ml-auto truncate text-[10px] tracking-[0.2em] text-neutral-700"
              style={{ fontFamily: "ui-monospace, monospace" }}
            >
              LAST: {history[0]}
            </span>
          ) : null}
        </div>
      </div>
    </section>
  );
}
