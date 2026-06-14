import type { ReactNode } from "react";

/**
 * /daw/* 子樹的專屬 layout
 *
 * 此 layout 不執行任何 client-side isolation 檢查（那發生在 DspEngineRoot），
 * 但提供 metadata 與最簡 wrapper，便於未來注入 context provider。
 */
export default function DawLayout({
  children,
}: {
  readonly children: ReactNode;
}): React.ReactElement {
  return <>{children}</>;
}
