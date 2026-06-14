import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "SAE Engine",
  description: "Semantic Audio Engine — DSP isolated context",
  robots: { index: false, follow: false },
};

export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}): React.ReactElement {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          background: "#111",
          color: "#eee",
          minHeight: "100vh",
        }}
      >
        {children}
      </body>
    </html>
  );
}
