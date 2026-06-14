"use client";

import { Brain, CornerDownLeft, Sparkles } from "lucide-react";
import { useCallback, useState, type KeyboardEvent } from "react";

import { useAudioEngine } from "@/lib/audio/useAudioEngine";
import {
  type StoryCardOption,
  useDawWorkspace,
} from "@/lib/workspace/DawWorkspaceContext";
import { cn } from "@/lib/utils";

const SUGGESTIONS = [
  "讓 Bass 聽起來更有 R&B 的溫暖肉感",
  "dark jersey club 808 bounce",
  "Add warmth to the piano",
] as const;

export function SemanticBrain(): React.ReactElement {
  const audio = useAudioEngine();
  const { messages, isCompiling, submitPrompt, selectStoryCard } =
    useDawWorkspace();
  const [input, setInput] = useState("");

  const send = useCallback(
    async (text: string): Promise<void> => {
      const trimmed = text.trim();
      if (trimmed.length === 0) return;
      setInput("");
      await submitPrompt(trimmed);
    },
    [submitPrompt]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): void => {
      if (event.key !== "Enter" || event.shiftKey) return;
      event.preventDefault();
      void send(input);
    },
    [input, send]
  );

  const handleCard = useCallback(
    async (card: StoryCardOption): Promise<void> => {
      void audio.resumeAudioEngine();
      await selectStoryCard(card);
    },
    [audio, selectStoryCard]
  );

  return (
    <aside className="flex w-[420px] shrink-0 flex-col border-l border-neutral-800 bg-sae-panel">
      <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Brain className="h-3.5 w-3.5 text-sae-amber" />
          <span
            className="text-[10px] tracking-[0.25em] text-neutral-300"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            SEMANTIC BRAIN
          </span>
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-auto px-4 py-4">
        {messages.length === 0 ? (
          <p className="text-[12px] leading-relaxed text-neutral-500">
            描述你想要的音色或律動。Semantic Brain 會以語意故事卡片引導你，並透過
            postMessage 將編譯結果投遞至引擎。
          </p>
        ) : null}

        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[85%] rounded border border-neutral-800 bg-neutral-950 px-3 py-2.5">
                <div className="text-[13px] leading-relaxed text-neutral-200">
                  {m.text}
                </div>
              </div>
            </div>
          ) : (
            <div key={m.id} className="space-y-2.5">
              {m.cards !== undefined ? (
                <div className="space-y-2">
                  <div className="mb-1 flex items-center gap-2">
                    <Sparkles className="h-3 w-3 text-sae-amber" />
                    <span className="text-[10px] tracking-[0.15em] text-sae-amber">
                      Choose your approach
                    </span>
                  </div>
                  {m.cards.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      disabled={isCompiling}
                      onClick={() => {
                        void handleCard(card);
                      }}
                      className="group w-full rounded border border-neutral-800 bg-neutral-950/50 px-3.5 py-3 text-left transition-all hover:border-sae-amber/40 hover:bg-sae-amber/[0.02] disabled:opacity-50"
                    >
                      <div className="flex items-start gap-2.5">
                        <span className="mt-0.5 text-[11px] text-neutral-500 transition-colors group-hover:text-sae-amber">
                          {card.id}
                        </span>
                        <div className="flex-1 space-y-1">
                          <div className="text-[12px] text-neutral-200 transition-colors group-hover:text-sae-amber">
                            {card.label}
                          </div>
                          <div className="text-[11px] leading-relaxed text-neutral-500">
                            {card.description}
                          </div>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              ) : null}

              {m.text !== undefined ? (
                <div className="rounded-r border-l-2 border-sae-amber bg-sae-amber/[0.03] px-3 py-2.5">
                  {m.appliedLabel !== undefined ? (
                    <div className="mb-1.5 flex items-center gap-1.5">
                      <span className="text-[9px] tracking-[0.2em] text-sae-amber/70">
                        APPLIED
                      </span>
                    </div>
                  ) : null}
                  <div className="text-[12px] leading-relaxed text-neutral-300">
                    {m.text}
                  </div>
                </div>
              ) : null}
            </div>
          )
        )}

        {isCompiling ? (
          <div className="flex items-center gap-2 text-[10px] tracking-widest text-sae-amber/60">
            <div className="h-1.5 w-1.5 animate-pulse rounded-full bg-sae-amber" />
            <span>thinking…</span>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2 border-t border-neutral-800 px-4 py-2.5">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => {
              void send(s);
            }}
            className="rounded-full border border-neutral-800 px-3 py-1.5 text-[11px] text-neutral-400 transition-colors hover:border-sae-amber/40 hover:text-sae-amber"
          >
            {s}
          </button>
        ))}
      </div>

      <div className="border-t border-neutral-800 p-3">
        <div className="rounded border border-neutral-800 bg-neutral-950 transition-colors focus-within:border-sae-amber/50">
          <textarea
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
            }}
            onKeyDown={handleKeyDown}
            disabled={isCompiling}
            placeholder="describe the sound you want…"
            className="min-h-[60px] w-full resize-none rounded-t border-0 bg-transparent px-3 py-2 text-[13px] text-neutral-200 placeholder:text-neutral-700 focus:outline-none focus:ring-0 disabled:opacity-50"
          />
          <div className="flex items-center justify-end border-t border-neutral-900 px-3 py-2">
            <button
              type="button"
              disabled={isCompiling || input.trim().length === 0}
              onClick={() => {
                void send(input);
              }}
              className={cn(
                "flex items-center gap-1.5 text-[10px] tracking-wider text-sae-amber hover:text-sae-amber-soft",
                "disabled:cursor-not-allowed disabled:opacity-40"
              )}
            >
              <CornerDownLeft className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

export default SemanticBrain;
