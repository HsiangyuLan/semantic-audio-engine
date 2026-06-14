export default function EngineRootPage(): React.ReactElement {
  return (
    <main
      style={{
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        padding: "2rem",
      }}
    >
      <h1 style={{ fontSize: "1rem" }}>SAE Engine Subdomain</h1>
      <p style={{ fontSize: "0.85rem", opacity: 0.7 }}>
        This origin only serves the DSP engine iframe. Visit{" "}
        <code>/daw/engine</code> from inside the parent app.
      </p>
    </main>
  );
}
