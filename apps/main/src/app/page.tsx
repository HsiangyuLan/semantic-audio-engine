import Link from "next/link";

export default function LandingPage(): React.ReactElement {
  return (
    <main
      style={{
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        padding: "3rem 2rem",
        maxWidth: 720,
        margin: "0 auto",
      }}
    >
      <h1 style={{ fontSize: "1.5rem", margin: 0 }}>Semantic Audio Engine</h1>
      <p style={{ opacity: 0.7, marginTop: "0.5rem" }}>
        Web 端全端 AI 數位音訊工作站。Phase 1: cross-origin SAB skeleton.
      </p>

      <Link
        href="/workspace"
        style={{
          display: "inline-block",
          marginTop: "2rem",
          padding: "0.5rem 1rem",
          background: "#222",
          color: "#7CFC00",
          textDecoration: "none",
          border: "1px solid #333",
          borderRadius: 4,
        }}
      >
        Open Workspace →
      </Link>
    </main>
  );
}
