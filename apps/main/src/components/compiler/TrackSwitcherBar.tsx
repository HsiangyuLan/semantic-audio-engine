"use client";

import type { TrackSwitcherSlot } from "@/lib/compiler/sessionToPianoRoll";
import { cn } from "@/lib/utils";

interface TrackSwitcherBarProps {
  readonly slots: readonly TrackSwitcherSlot[];
  readonly activeTrackIndex: number;
  readonly disabled: boolean;
  readonly onSelectTrack: (trackIndex: number) => void;
}

export function TrackSwitcherBar({
  slots,
  activeTrackIndex,
  disabled,
  onSelectTrack,
}: TrackSwitcherBarProps): React.ReactElement {
  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-neutral-800 px-4 py-1.5"
      role="tablist"
      aria-label="Piano roll track switcher"
    >
      {slots.length === 0 ? (
        <span className="text-[10px] tracking-widest text-neutral-600">
          NO TRACKS
        </span>
      ) : (
        slots.map((slot) => {
          const isActive = slot.trackIndex === activeTrackIndex;
          return (
            <button
              key={slot.trackIndex}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-pressed={isActive}
              aria-label={`${slot.label}${slot.hasNotes ? "" : ", empty"}`}
              disabled={disabled}
              onClick={() => onSelectTrack(slot.trackIndex)}
              className={cn(
                "rounded border px-2 py-0.5 text-[10px] tracking-wide transition-colors",
                "font-mono",
                isActive
                  ? "border-sae-amber/60 bg-sae-amber/20 text-sae-amber"
                  : "border-transparent text-neutral-500 hover:border-neutral-700 hover:text-neutral-300",
                disabled && "pointer-events-none opacity-40",
              )}
            >
              {slot.label}
            </button>
          );
        })
      )}
    </div>
  );
}
