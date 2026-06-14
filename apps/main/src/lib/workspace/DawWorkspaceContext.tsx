"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MAX_TRACKS, type DAWSession } from "@sae/dsp-protocol";

import type { CompilerApiMeta } from "@/lib/compiler/compilerApiTypes";
import { fetchCompiler } from "@/lib/compiler/fetchCompiler";
import { useEngineBridgeContext } from "@/lib/handshake/EngineBridgeContext";

export interface StoryCardOption {
  readonly id: "A" | "B" | "C";
  readonly label: string;
  readonly description: string;
  readonly compileSuffix: string;
}

export const RNB_BASS_STORY_CARDS: readonly StoryCardOption[] = [
  {
    id: "A",
    label: "復古類比飽和",
    description: "加入 tape-style 諧波與溫暖壓縮，保留動態餘裕",
    compileSuffix:
      "Apply vintage analog saturation to bass: tube-style drive 2.2-2.8, warm LPF, gentle compression.",
  },
  {
    id: "B",
    label: "低頻平滑肥厚",
    description: "強化 sub-bass shelf，圓潤低頻 body 與 R&B 肉感",
    compileSuffix:
      "Apply smooth sub-bass fatness: low shelf boost, rounded 808 body, R&B warmth, drive 1.8-2.4.",
  },
  {
    id: "C",
    label: "現代靠前律動",
    description: "輕微 timing offset + 壓縮，呈現 relaxed behind-the-beat groove",
    compileSuffix:
      "Apply modern layback groove on bass: slight syncopation, punchy but warm, drive 2.0-3.0.",
  },
] as const;

export interface ChatMessage {
  readonly id: string;
  readonly role: "user" | "brain";
  readonly text?: string;
  readonly cards?: readonly StoryCardOption[];
  readonly selectedCardId?: "A" | "B" | "C";
  readonly appliedLabel?: string;
}

interface DawWorkspaceContextValue {
  readonly session: DAWSession | null;
  readonly messages: readonly ChatMessage[];
  readonly isCompiling: boolean;
  readonly compileMeta: CompilerApiMeta | null;
  readonly jerseyQuantized: boolean;
  readonly bpm: number;
  readonly isTransportPlaying: boolean;
  readonly renderedPlayheadBeat: number;
  /** PianoRoll 目前檢視的軌道索引 [0, MAX_TRACKS) */
  readonly activeTrackIndex: number;
  readonly setActiveTrackIndex: (index: number) => void;
  readonly updateNote: (
    trackIndex: number,
    noteId: string,
    patch: {
      readonly pitch?: number;
      readonly startBeat?: number;
      readonly durationBeats?: number;
    },
  ) => void;
  readonly submitPrompt: (text: string) => Promise<void>;
  readonly selectStoryCard: (card: StoryCardOption) => Promise<void>;
}

const DawWorkspaceContext = createContext<DawWorkspaceContextValue | null>(
  null,
);

function isJerseySession(session: DAWSession | null): boolean {
  if (session === null) return false;
  const hay = session.rationale.toLowerCase();
  return (
    hay.includes("jersey") ||
    hay.includes("jersey_club") ||
    hay.includes("[msc:quantized→jersey_club]")
  );
}

function isRnbBassPrompt(text: string): boolean {
  const t = text.toLowerCase();
  return (
    (t.includes("bass") || t.includes("低頻") || t.includes("貝斯")) &&
    (t.includes("r&b") ||
      t.includes("rnb") ||
      t.includes("溫暖") ||
      t.includes("肉感") ||
      t.includes("warm"))
  );
}

function formatBrainReply(
  rationale: string,
  meta: CompilerApiMeta,
): string {
  if (meta.fallbackReason === undefined || meta.fallbackReason.length === 0) {
    return rationale;
  }
  return `${rationale}\n\n⚠ FALLBACK: ${meta.engine} — ${meta.fallbackReason}`;
}

export function DawWorkspaceProvider({
  children,
  externalSession,
  isTransportPlaying,
  renderedPlayheadBeat = 0,
  onSessionChange,
}: {
  readonly children: ReactNode;
  readonly externalSession?: DAWSession | null;
  readonly isTransportPlaying: boolean;
  readonly renderedPlayheadBeat?: number;
  readonly onSessionChange?: (session: DAWSession | null) => void;
}): React.ReactElement {
  const bridge = useEngineBridgeContext();
  const [session, setSession] = useState<DAWSession | null>(
    externalSession ?? null,
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isCompiling, setIsCompiling] = useState(false);
  const [compileMeta, setCompileMeta] = useState<CompilerApiMeta | null>(null);
  const [lastUserPrompt, setLastUserPrompt] = useState("");
  const [activeTrackIndex, setActiveTrackIndexState] = useState(0);
  const sessionRef = useRef<DAWSession | null>(externalSession ?? null);
  const onSessionChangeRef = useRef<typeof onSessionChange>(onSessionChange);

  useEffect(() => {
    onSessionChangeRef.current = onSessionChange;
  }, [onSessionChange]);

  const setActiveTrackIndex = useCallback(
    (index: number): void => {
      let clamped = Math.max(0, Math.min(MAX_TRACKS - 1, Math.floor(index)));
      if (session !== null && session.tracks.length > 0) {
        clamped = Math.min(clamped, session.tracks.length - 1);
      }
      setActiveTrackIndexState(clamped);
    },
    [session],
  );

  const engageAudioInGesture = useCallback((): void => {
    bridge.unlockParentAudioContext();
    bridge.sendToEngine({ type: "TRANSPORT_ENGAGE" });
  }, [bridge]);

  useEffect(() => {
    if (externalSession === undefined || externalSession === sessionRef.current) {
      return;
    }
    sessionRef.current = externalSession;
    setSession(externalSession);
  }, [externalSession]);

  const deliverSession = useCallback(
    (next: DAWSession): boolean => {
      sessionRef.current = next;
      setSession(next);
      onSessionChangeRef.current?.(next);
      setActiveTrackIndexState(0);
      return bridge.sendToEngine({
        type: "APPLY_DAW_SESSION",
        session: next,
        autoPlay: true,
      });
    },
    [bridge],
  );

  const updateNote = useCallback(
    (
      trackIndex: number,
      noteId: string,
      patch: {
        readonly pitch?: number;
        readonly startBeat?: number;
        readonly durationBeats?: number;
      },
    ): void => {
      const noteIndex = Number.parseInt(noteId.split("-").at(-1) ?? "", 10);
      if (!Number.isFinite(noteIndex) || trackIndex < 0) return;

      const current = sessionRef.current;
        if (current === null || trackIndex >= current.tracks.length) {
          return;
        }

        const next: DAWSession = {
          ...current,
          tracks: current.tracks.map((track, index) =>
            index === trackIndex
              ? {
                  ...track,
                  notes: track.notes.map((note, innerIndex) =>
                    innerIndex === noteIndex
                      ? {
                          ...note,
                          ...(patch.pitch === undefined
                            ? {}
                            : { pitch: patch.pitch }),
                          ...(patch.startBeat === undefined
                            ? {}
                            : { startBeat: patch.startBeat }),
                          ...(patch.durationBeats === undefined
                            ? {}
                            : { durationBeats: patch.durationBeats }),
                        }
                      : note,
                  ),
                }
              : track,
          ),
        };

      sessionRef.current = next;
      setSession(next);
      onSessionChangeRef.current?.(next);
    },
    [],
  );

  const submitPrompt = useCallback(
    async (text: string): Promise<void> => {
      const trimmed = text.trim();
      if (trimmed.length === 0 || isCompiling) return;

      setCompileMeta(null);

      setLastUserPrompt(trimmed);
      setMessages((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, role: "user", text: trimmed },
      ]);
      engageAudioInGesture();
      setIsCompiling(true);

      try {
        if (isRnbBassPrompt(trimmed)) {
          setMessages((prev) => [
            ...prev,
            {
              id: `b-${Date.now()}`,
              role: "brain",
              cards: RNB_BASS_STORY_CARDS,
            },
          ]);
          return;
        }

        const { session: next, meta } = await fetchCompiler(trimmed, session);
        const sent = deliverSession(next);
        if (!sent) throw new Error("Engine iframe 未就緒");

        setCompileMeta(meta);
        setMessages((prev) => [
          ...prev,
          {
            id: `b-${Date.now()}`,
            role: "brain",
            text: formatBrainReply(next.rationale, meta),
          },
        ]);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: "brain",
            text: `編譯失敗：${message}`,
          },
        ]);
      } finally {
        setIsCompiling(false);
      }
    },
    [deliverSession, engageAudioInGesture, isCompiling, session],
  );

  const selectStoryCard = useCallback(
    async (card: StoryCardOption, userPrompt: string): Promise<void> => {
      if (isCompiling) return;

      setCompileMeta(null);
      engageAudioInGesture();
      setIsCompiling(true);

      try {
        const composed = `${userPrompt}\n\nSemantic intent [${card.id}]: ${card.compileSuffix}`;
        const { session: next, meta } = await fetchCompiler(composed, session);
        const sent = deliverSession(next);
        if (!sent) throw new Error("Engine iframe 未就緒");

        setCompileMeta(meta);
        setMessages((prev) => [
          ...prev,
          {
            id: `b-${Date.now()}`,
            role: "brain",
            text: `已套用 ${card.label}。${card.description}`,
            selectedCardId: card.id,
            appliedLabel: card.label,
          },
        ]);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: "brain",
            text: `套用失敗：${message}`,
          },
        ]);
      } finally {
        setIsCompiling(false);
      }
    },
    [deliverSession, engageAudioInGesture, isCompiling, session],
  );

  const value = useMemo(
    (): DawWorkspaceContextValue => ({
      session,
      messages,
      isCompiling,
      compileMeta,
      jerseyQuantized: isJerseySession(session),
      bpm: session?.bpm ?? 128,
      isTransportPlaying,
      renderedPlayheadBeat,
      activeTrackIndex,
      setActiveTrackIndex,
      updateNote,
      submitPrompt,
      selectStoryCard: (card) => selectStoryCard(card, lastUserPrompt),
    }),
    [
      session,
      messages,
      isCompiling,
      compileMeta,
      isTransportPlaying,
      renderedPlayheadBeat,
      activeTrackIndex,
      setActiveTrackIndex,
      updateNote,
      submitPrompt,
      selectStoryCard,
      lastUserPrompt,
    ],
  );

  return (
    <DawWorkspaceContext.Provider value={value}>
      {children}
    </DawWorkspaceContext.Provider>
  );
}

export function useDawWorkspace(): DawWorkspaceContextValue {
  const ctx = useContext(DawWorkspaceContext);
  if (ctx === null) {
    throw new Error("useDawWorkspace 必須在 DawWorkspaceProvider 內使用");
  }
  return ctx;
}
