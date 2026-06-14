import type { Metadata } from "next";
import type { ReactNode } from "react";

import "./globals.css";

export const metadata: Metadata = {
  title: "Semantic Audio Engine",
  description: "Web 端全端 AI 數位音訊工作站 — Phase 1 骨架",
};

export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}): React.ReactElement {
  return (
    <html lang="zh-Hant">
      <body
        style={{
          margin: 0,
          background: "#161616",
          color: "#eee",
          minHeight: "100vh",
        }}
      >
        {children}
      </body>
    </html>
  );
}
