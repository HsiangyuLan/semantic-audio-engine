"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DAWSession } from "@sae/dsp-protocol";

import { CloudArsenal } from "@/components/CloudArsenal";
import { CompilerDashboard } from "@/components/CompilerDashboard";
import { DiagnosticUI } from "@/components/DiagnosticUI";
import { EngineIframe, ENGINE_IFRAME_ALLOW } from "@/components/EngineIframe";
import { SemanticBrain } from "@/components/SemanticBrain";
import { TransportBar } from "@/components/TransportBar";
import { useAudioEngine, useEnginePlaybackClock } from "@/lib/audio/useAudioEngine";
import type { CompilerApiMeta } from "@/lib/compiler/compilerApiTypes";
import { buildEngineUrl, readEngineOrigin } from "@/lib/handshake/env";
import { EngineBridgeProvider } from "@/lib/handshake/EngineBridgeContext";
import { useEngineBridge } from "@/lib/handshake/useEngineBridge";
import { DawWorkspaceProvider } from "@/lib/workspace/DawWorkspaceContext";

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

function stopSource(source: AudioBufferSourceNode | null): void {
  if (source === null) return;
  try {
    source.stop();
  } catch {
    // AudioBufferSourceNode can only be stopped while started; ignore stale nodes.
  }
}

interface DAWWorkspaceShellProps {
  readonly userPrompt: string;
  readonly energyLevel: number;
  readonly isGenerating: boolean;
  readonly renderedAudioReady: boolean;
  readonly isRenderedAudioPlaying: boolean;
  readonly currentSession: DAWSession | null;
  readonly analyserNode: AnalyserNode | null;
  readonly renderedPlayheadBeat: number;
  readonly onUserPromptChange: (value: string) => void;
  readonly onEnergyLevelChange: (value: number) => void;
  readonly onSessionChange: (session: DAWSession | null) => void;
  readonly onGenerate: () => Promise<void>;
  readonly onPlayRenderedAudio: () => Promise<void>;
}

function GrandIntegrationPanel({
  userPrompt,
  energyLevel,
  isGenerating,
  renderedAudioReady,
  isRenderedAudioPlaying,
  currentSession,
  onUserPromptChange,
  onEnergyLevelChange,
  onGenerate,
  onPlayRenderedAudio,
}: Omit<
  DAWWorkspaceShellProps,
  "renderedPlayheadBeat" | "analyserNode" | "onSessionChange"
>): React.ReactElement {
  const trackCount = currentSession?.tracks.length ?? 0;
  const bpm = currentSession?.bpm ?? 0;

  return (
    <section className="flex shrink-0 items-center gap-4 border-b border-neutral-800 bg-black/60 px-6 py-3">
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-2">
          <span
            className="text-[10px] tracking-[0.25em] text-sae-amber"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            GRAND INTEGRATION
          </span>
          <span className="text-[10px] tracking-[0.15em] text-neutral-600">
            Brain API · Emotion Energy · VU Physics
          </span>
        </div>
        <input
          value={userPrompt}
          disabled={isGenerating}
          onChange={(event) => onUserPromptChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void onGenerate();
          }}
          placeholder="Describe intent: cinematic lo-fi strings, warm R&B bass, 120BPM..."
          className="h-9 w-full rounded border border-neutral-800 bg-neutral-950 px-3 text-sm text-neutral-100 outline-none placeholder:text-neutral-700 focus:border-sae-amber/50 disabled:opacity-50"
        />
      </div>

      <div className="w-56 shrink-0">
        <div className="mb-1 flex items-center justify-between">
          <span
            className="text-[10px] tracking-[0.18em] text-neutral-500"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            ENERGY
          </span>
          <span
            className="text-[10px] tabular-nums text-sae-amber"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            {energyLevel}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={100}
          value={energyLevel}
          disabled={isGenerating}
          onChange={(event) => {
            onEnergyLevelChange(Number(event.target.value));
          }}
          className="h-1 w-full accent-sae-amber"
          aria-label="Emotion energy level"
        />
      </div>

      <button
        type="button"
        disabled={isGenerating || userPrompt.trim().length === 0}
        onClick={() => {
          void onGenerate();
        }}
        className="h-9 shrink-0 rounded border border-sae-amber/50 px-4 text-[11px] tracking-[0.18em] text-sae-amber transition-colors hover:bg-sae-amber/10 disabled:cursor-not-allowed disabled:border-neutral-800 disabled:text-neutral-600"
        style={{ fontFamily: "ui-monospace, monospace" }}
      >
        {isGenerating ? "GENERATING" : "GENERATE"}
      </button>

      <button
        type="button"
        disabled={!renderedAudioReady || isGenerating}
        onClick={() => {
          void onPlayRenderedAudio();
        }}
        className="h-9 shrink-0 rounded border border-emerald-400/60 bg-emerald-400/10 px-4 text-[11px] tracking-[0.16em] text-emerald-300 shadow-[0_0_18px_rgba(52,211,153,0.12)] transition-colors hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:border-neutral-800 disabled:bg-transparent disabled:text-neutral-600 disabled:shadow-none"
        style={{ fontFamily: "ui-monospace, monospace" }}
      >
        {isRenderedAudioPlaying
          ? "PLAYING RENDER"
          : "PLAY RENDERED AUDIO (READY TO PLAY)"}
      </button>

      <div
        className="w-40 shrink-0 text-right text-[10px] leading-relaxed text-neutral-500"
        style={{ fontFamily: "ui-monospace, monospace" }}
      >
        <div className="text-sae-amber">
          {currentSession === null ? "NO SESSION" : "SESSION LOCKED"}
        </div>
        <div>
          {trackCount > 0 ? `${trackCount} tracks · ${bpm.toFixed(0)} BPM` : "awaiting brain"}
        </div>
      </div>
    </section>
  );
}

function DAWWorkspaceShell({
  userPrompt,
  energyLevel,
  isGenerating,
  renderedAudioReady,
  isRenderedAudioPlaying,
  currentSession,
  analyserNode,
  renderedPlayheadBeat,
  onUserPromptChange,
  onEnergyLevelChange,
  onSessionChange,
  onGenerate,
  onPlayRenderedAudio,
}: DAWWorkspaceShellProps): React.ReactElement {
  const audio = useAudioEngine();
  const { sequencePlaying } = useEnginePlaybackClock();
  const isTransportPlaying =
    sequencePlaying && audio.status.phase === "audio_playing";

  return (
    <DawWorkspaceProvider
      externalSession={currentSession}
      isTransportPlaying={isTransportPlaying}
        renderedPlayheadBeat={renderedPlayheadBeat}
      onSessionChange={onSessionChange}
    >
      <div className="flex h-screen w-full flex-col overflow-hidden bg-sae-canvas text-neutral-200">
        <div className="mx-auto flex h-full w-full max-w-[1920px] flex-col">
          <TransportBar />
          <GrandIntegrationPanel
            userPrompt={userPrompt}
            energyLevel={energyLevel}
            isGenerating={isGenerating}
            renderedAudioReady={renderedAudioReady}
            isRenderedAudioPlaying={isRenderedAudioPlaying}
            currentSession={currentSession}
            onUserPromptChange={onUserPromptChange}
            onEnergyLevelChange={onEnergyLevelChange}
            onGenerate={onGenerate}
            onPlayRenderedAudio={onPlayRenderedAudio}
          />

          <div className="flex min-h-0 flex-1">
            <CloudArsenal />

            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex min-h-0 flex-1">
                <CompilerDashboard />
                <SemanticBrain />
              </div>
              <DiagnosticUI
                analyserNode={analyserNode}
                isRenderedAudioPlaying={
                  isRenderedAudioPlaying || isTransportPlaying
                }
              />
            </div>
          </div>
        </div>
      </div>
    </DawWorkspaceProvider>
  );
}

/**
 * MainAppWorkspace — Semantic Audio Engine 次世代 DAW 殼層
 *
 * 1920×1080 對齊網格 · Apple/Logic Pro 調色
 * 音訊引擎仍於 hidden iframe (:3001) 執行；UI 僅 postMessage 代理。
 */
export default function MainAppWorkspace(): React.ReactElement {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const renderedAudioRef = useRef<ArrayBuffer | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const currentSessionRef = useRef<DAWSession | null>(null);
  const renderedPlaybackRef = useRef<{
    readonly startedAtAudioTime: number;
    readonly bpm: number;
  } | null>(null);
  const engineOrigin = useMemo(readEngineOrigin, []);
  const engineUrl = useMemo(() => buildEngineUrl(engineOrigin), [engineOrigin]);
  const bridge = useEngineBridge({ iframeRef, engineOrigin });
  const [userPrompt, setUserPrompt] = useState("");
  const [energyLevel, setEnergyLevel] = useState(64);
  const [isGenerating, setIsGenerating] = useState(false);
  const [renderedAudioReady, setRenderedAudioReady] = useState(false);
  const [isRenderedAudioPlaying, setIsRenderedAudioPlaying] = useState(false);
  const [currentSession, setCurrentSession] = useState<DAWSession | null>(null);
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null);
  const [renderedPlayheadBeat, setRenderedPlayheadBeat] = useState(0);

  const handleSessionChange = useCallback((session: DAWSession | null): void => {
    currentSessionRef.current = session;
    setCurrentSession(session);
  }, []);

  const syncToAudioEngine = useCallback((sessionData: DAWSession): void => {
    console.log("[GrandIntegration] syncToAudioEngine", {
      bpm: sessionData.bpm,
      tracks: sessionData.tracks.length,
      rationale: sessionData.rationale,
    });
    // [TECH-DEBT: Implement cross-origin SAB to apps/engine here]
  }, []);

  const handleGenerate = useCallback(async (): Promise<void> => {
    const trimmed = userPrompt.trim();
    if (trimmed.length === 0 || isGenerating) return;

    setIsGenerating(true);
    setRenderedAudioReady(false);
    setIsRenderedAudioPlaying(false);
    setAnalyserNode(null);
    setRenderedPlayheadBeat(0);
    renderedPlaybackRef.current = null;
    renderedAudioRef.current = null;
    stopSource(sourceRef.current);
    sourceRef.current = null;
    try {
      const response = await fetch("/api/compiler", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userPrompt: trimmed,
          energyLevel,
          currentSession: currentSessionRef.current,
        }),
      });
      const contentType = response.headers.get("Content-Type") ?? "";
      if (!response.ok || !contentType.includes("audio/wav")) {
        const errorText = contentType.includes("application/json")
          ? await response.json().then((body: { error?: string }) => body.error)
          : await response.text();
        throw new Error(errorText ?? `HTTP ${response.status}`);
      }

      const sessionData = decodeHeaderJson<DAWSession>(
        response.headers.get("X-DAW-Session"),
        "X-DAW-Session",
      );
      const meta = decodeHeaderJson<CompilerApiMeta>(
        response.headers.get("X-Compiler-Meta"),
        "X-Compiler-Meta",
      );
      const wavBuffer = await response.arrayBuffer();
      renderedAudioRef.current = wavBuffer;
      setRenderedAudioReady(true);
      handleSessionChange(sessionData);
      if (meta.fallbackReason !== undefined) {
        console.warn("[GrandIntegration] compiler fallback", meta);
      }
      syncToAudioEngine(sessionData);
    } catch (error) {
      console.error("[GrandIntegration] generate failed", error);
    } finally {
      setIsGenerating(false);
    }
  }, [energyLevel, handleSessionChange, isGenerating, syncToAudioEngine, userPrompt]);

  const handlePlayRenderedAudio = useCallback(async (): Promise<void> => {
    const rendered = renderedAudioRef.current;
    if (rendered === null) return;

    stopSource(sourceRef.current);
    sourceRef.current = null;
    renderedPlaybackRef.current = null;
    setRenderedPlayheadBeat(0);

    const AudioContextCtor = window.AudioContext;
    const audioCtx = audioContextRef.current ?? new AudioContextCtor();
    audioContextRef.current = audioCtx;
    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }

    const decoded = await audioCtx.decodeAudioData(rendered.slice(0));
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.72;

    const source = audioCtx.createBufferSource();
    source.buffer = decoded;
    source.connect(analyser);
    analyser.connect(audioCtx.destination);
    source.onended = () => {
      if (sourceRef.current !== source) return;
      setIsRenderedAudioPlaying(false);
      setAnalyserNode(null);
      setRenderedPlayheadBeat(0);
      renderedPlaybackRef.current = null;
      sourceRef.current = null;
    };
    source.start();

    sourceRef.current = source;
    renderedPlaybackRef.current = {
      startedAtAudioTime: audioCtx.currentTime,
      bpm: currentSessionRef.current?.bpm ?? 120,
    };
    setAnalyserNode(analyser);
    setIsRenderedAudioPlaying(true);
  }, []);

  useEffect(() => {
    if (!isRenderedAudioPlaying) {
      setRenderedPlayheadBeat(0);
      return;
    }

    let raf = 0;
    const tick = (): void => {
      const audioCtx = audioContextRef.current;
      const playback = renderedPlaybackRef.current;
      if (audioCtx !== null && playback !== null) {
        const elapsedSeconds = Math.max(
          0,
          audioCtx.currentTime - playback.startedAtAudioTime,
        );
        setRenderedPlayheadBeat((elapsedSeconds * playback.bpm) / 60);
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isRenderedAudioPlaying]);

  useEffect(() => {
    if (typeof SharedArrayBuffer === "undefined") {
      console.error(
        "🚨 致命錯誤：SharedArrayBuffer 仍被封印，請檢查 COOP/COEP 標頭！"
      );
    } else {
      console.log("✅ God-Tier SAB 引擎已解鎖", {
        crossOriginIsolated: window.crossOriginIsolated,
      });
    }
  }, []);

  return (
    <EngineBridgeProvider value={bridge}>
      <DAWWorkspaceShell
        userPrompt={userPrompt}
        energyLevel={energyLevel}
        isGenerating={isGenerating}
        renderedAudioReady={renderedAudioReady}
        isRenderedAudioPlaying={isRenderedAudioPlaying}
        currentSession={currentSession}
        analyserNode={analyserNode}
        renderedPlayheadBeat={renderedPlayheadBeat}
        onUserPromptChange={setUserPrompt}
        onEnergyLevelChange={setEnergyLevel}
        onSessionChange={handleSessionChange}
        onGenerate={handleGenerate}
        onPlayRenderedAudio={handlePlayRenderedAudio}
      />

      {/* 引擎 iframe：維持 COOP/COEP 握手，視覺上隱藏 */}
      <div
        className="pointer-events-none fixed left-0 top-0 h-px w-px overflow-hidden opacity-0"
        aria-hidden
      >
        <EngineIframe
          ref={iframeRef}
          src={engineUrl}
          onLoad={bridge.handleIframeLoad}
          allow={ENGINE_IFRAME_ALLOW}
        />
      </div>
    </EngineBridgeProvider>
  );
}
