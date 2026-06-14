"use client";

import { createContext, useContext } from "react";

import type { BridgeApi } from "./useEngineBridge";

const EngineBridgeContext = createContext<BridgeApi | null>(null);

export function EngineBridgeProvider({
  value,
  children,
}: {
  readonly value: BridgeApi;
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <EngineBridgeContext.Provider value={value}>
      {children}
    </EngineBridgeContext.Provider>
  );
}

export function useEngineBridgeContext(): BridgeApi {
  const ctx = useContext(EngineBridgeContext);
  if (ctx === null) {
    throw new Error(
      "useEngineBridgeContext 必須在 EngineBridgeProvider 內使用"
    );
  }
  return ctx;
}
