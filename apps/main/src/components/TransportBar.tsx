"use client";

import * as Popover from "@radix-ui/react-popover";
import { Circle, Pause, Play, Settings } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useAudioEngine } from "@/lib/audio/useAudioEngine";
import { useEngineBridgeContext } from "@/lib/handshake/EngineBridgeContext";
import { useDawWorkspace } from "@/lib/workspace/DawWorkspaceContext";
import { cn } from "@/lib/utils";

export function TransportBar(): React.ReactElement {
  const bridge = useEngineBridgeContext();
  const audio = useAudioEngine();
  const { bpm, isTransportPlaying } = useDawWorkspace();

  const [isRecording, setIsRecording] = useState(false);
  const [timecode, setTimecode] = useState("001.01.01.000");

  const phase = audio.status.phase;
  const canEngage =
    phase === "wasm_ready" ||
    phase === "audio_playing" ||
    phase === "audio_starting" ||
    phase === "idle";
  const isBusy = phase === "wasm_compiling" || phase === "audio_starting";
  const engineReady = bridge.status.phase === "engine_ready";

  const telemetry = bridge.telemetry;
  const fillNorm = telemetry.available
    ? Math.min(1, Math.max(0, telemetry.bufferFillLevel / 16384))
    : 0;
  const cpu = telemetry.available
    ? Math.round(20 + fillNorm * 70 + Math.abs(telemetry.resampleRatio - 1) * 8000)
    : 12;
  const drift = telemetry.available
    ? Math.abs(telemetry.resampleRatio - 1) * 1000
    : 0;

  useEffect(() => {
    if (!isTransportPlaying) return;
    const ctxTime = bridge.audioContextTime;
    const origin = bridge.playbackOriginAudioTime;
    const playbackBpm = bridge.playbackBpm;
    if (ctxTime === null || origin === null) return;

    const tick = (): void => {
      const now = bridge.audioContextTime ?? ctxTime;
      const elapsedBeats = ((now - origin) * playbackBpm) / 60;
      const bars = Math.floor(elapsedBeats / 4) + 1;
      const beatsInBar = Math.floor(elapsedBeats % 4) + 1;
      const sixteenth = Math.floor((elapsedBeats % 1) * 16);
      const frames = Math.floor((((elapsedBeats % 1) * 16) % 1) * 100);
      setTimecode(
        [
          String(bars).padStart(3, "0"),
          String(beatsInBar).padStart(2, "0"),
          String(sixteenth).padStart(2, "0"),
          String(frames).padStart(3, "0"),
        ].join(".")
      );
    };

    tick();
    const t = window.setInterval(tick, 50);
    return () => window.clearInterval(t);
  }, [
    isTransportPlaying,
    bridge.audioContextTime,
    bridge.playbackOriginAudioTime,
    bridge.playbackBpm,
  ]);

  const handlePlayPause = useCallback((): void => {
    bridge.unlockParentAudioContext();
    void audio.resumeAudioEngine();
    if (isTransportPlaying) {
      audio.stopTestTone();
      return;
    }
    if (needsBootstrap(phase)) {
      void audio.startAudioEngine().then(() => {
        bridge.sendToEngine({ type: "TRANSPORT_PLAY" });
      });
      return;
    }
    bridge.sendToEngine({ type: "TRANSPORT_PLAY" });
  }, [audio, bridge, isTransportPlaying, phase]);

  const cpuColor =
    cpu > 80 ? "text-sae-alert" : cpu > 60 ? "text-sae-amber-soft" : "text-sae-amber";
  const cpuBg =
    cpu > 80 ? "bg-sae-alert" : cpu > 60 ? "bg-sae-amber-soft" : "bg-sae-amber";

  return (
    <header
      className="flex h-14 shrink-0 items-center gap-6 border-b border-neutral-800 bg-sae-panel px-6"
      aria-label="Transport controls"
    >
      <div className="flex items-center gap-2.5">
        <div className="h-2 w-2 rounded-full bg-sae-amber" />
        <span
          className="tracking-[0.2em] text-neutral-200"
          style={{ fontFamily: "ui-monospace, monospace" }}
        >
          SEMANTIC.AUDIO/ENGINE
        </span>
      </div>

      <div className="h-6 w-px bg-neutral-800" />

      <div className="flex items-center gap-2">
        <TransportButton
          label={isTransportPlaying ? "Pause" : "Play"}
          disabled={!canEngage || isBusy || !engineReady}
          active={isTransportPlaying}
          onClick={handlePlayPause}
        >
          {isTransportPlaying ? (
            <Pause className="h-4 w-4 fill-current" strokeWidth={0} />
          ) : (
            <Play className="h-4 w-4 fill-current" strokeWidth={0} />
          )}
        </TransportButton>

        <TransportButton
          label={isRecording ? "Stop recording" : "Record"}
          disabled={!canEngage}
          active={isRecording}
          activeClass="border-sae-alert bg-sae-alert/5 text-sae-alert"
          onClick={() => {
            setIsRecording((v) => !v);
          }}
        >
          <Circle
            className={cn(
              "h-3.5 w-3.5",
              isRecording ? "fill-sae-alert text-sae-alert" : "fill-none"
            )}
            strokeWidth={1.5}
          />
        </TransportButton>
      </div>

      <div className="h-6 w-px bg-neutral-800" />

      <div className="flex h-9 items-center gap-4 border border-neutral-800/50 bg-neutral-950/30 px-4">
        <span className="text-[11px] tracking-[0.15em] text-neutral-500">BPM</span>
        <span
          className="tabular-nums text-sae-amber"
          style={{ fontFamily: "ui-monospace, monospace" }}
        >
          {bpm.toFixed(2)}
        </span>
        <div className="h-4 w-px bg-neutral-800" />
        <span className="text-[11px] tracking-[0.15em] text-neutral-500">4/4</span>
        <div className="h-4 w-px bg-neutral-800" />
        <span
          className={cn(
            "tabular-nums text-sae-amber transition-opacity",
            isTransportPlaying && "animate-timecode-flash"
          )}
          style={{ fontFamily: "ui-monospace, monospace" }}
        >
          {timecode}
        </span>
      </div>

      <div className="flex-1" />

      <Popover.Root>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label="Engine settings"
            className="flex h-9 w-9 items-center justify-center rounded-sm border border-neutral-700 text-neutral-400 transition-colors hover:border-neutral-600 hover:text-neutral-200"
          >
            <Settings className="h-4 w-4" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="z-50 w-80 rounded border border-neutral-800 bg-sae-panel p-4 shadow-xl"
            sideOffset={8}
            align="end"
          >
            <div className="space-y-4">
              <div className="space-y-2">
                <span className="text-[10px] tracking-[0.2em] text-neutral-500">
                  CPU LOAD
                </span>
                <div className="flex items-center gap-3">
                  <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-900">
                    <div
                      className={cn("h-full transition-all duration-300", cpuBg)}
                      style={{ width: `${cpu}%` }}
                    />
                  </div>
                  <span
                    className={cn("tabular-nums text-sm", cpuColor)}
                    style={{ fontFamily: "ui-monospace, monospace" }}
                  >
                    {cpu.toFixed(0)}%
                  </span>
                </div>
              </div>
              <div className="h-px bg-neutral-800" />
              <div className="space-y-2">
                <span className="text-[10px] tracking-[0.2em] text-neutral-500">
                  CLOCK DRIFT COMPENSATION
                </span>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-neutral-400">Status</span>
                  <span className="text-[11px] text-sae-amber">
                    {telemetry.available ? "ACTIVE" : "STANDBY"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-neutral-400">Offset</span>
                  <span
                    className={cn(
                      "tabular-nums text-sm",
                      drift > 1 ? "text-sae-amber-soft" : "text-sae-amber"
                    )}
                    style={{ fontFamily: "ui-monospace, monospace" }}
                  >
                    ±{drift.toFixed(2)}ms
                  </span>
                </div>
              </div>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </header>
  );
}

function needsBootstrap(phase: string): boolean {
  return (
    phase === "idle" ||
    phase === "wasm_compiling" ||
    phase === "wasm_ready" ||
    phase === "audio_starting"
  );
}

function TransportButton({
  label,
  disabled,
  active,
  activeClass,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly active?: boolean;
  readonly activeClass?: string;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-9 w-9 items-center justify-center rounded-sm border transition-colors",
        "border-neutral-700 text-neutral-300 hover:border-sae-amber/40 hover:text-sae-amber",
        "disabled:cursor-not-allowed disabled:opacity-40",
        active &&
          (activeClass ??
            "border-sae-amber bg-sae-amber/5 text-sae-amber shadow-[0_0_10px_rgba(255,176,32,0.25)]")
      )}
    >
      {children}
    </button>
  );
}

export default TransportBar;
