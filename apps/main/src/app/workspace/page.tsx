import MainAppWorkspace from "@/components/MainAppWorkspace";

export const dynamic = "force-static";

/**
 * Workspace — 1920×1080 Semantic Audio Engine 主控台
 * 五大面板：Transport · Cloud Arsenal · Elastic Quantization · Semantic Brain · Diagnostic
 */
export default function WorkspacePage(): React.ReactElement {
  return (
    <div className="min-h-screen bg-sae-canvas">
      <MainAppWorkspace />
    </div>
  );
}
