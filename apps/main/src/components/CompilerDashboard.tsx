"use client";

import { IntentConsole } from "@/components/compiler/IntentConsole";
import { PianoRoll } from "@/components/compiler/PianoRoll";

export function CompilerDashboard(): React.ReactElement {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-r border-neutral-800 bg-sae-canvas">
      <IntentConsole />
      <PianoRoll />
    </div>
  );
}

export default CompilerDashboard;
