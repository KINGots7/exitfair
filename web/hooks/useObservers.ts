"use client";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { readObservers } from "@/lib/chain";
import { createLatestLoader, type LoadState } from "@/lib/latest-loader";

export type ObserverRead = { status: "loading" } | { status: "ok"; count: bigint; token: Address } | { status: "error" };

type Obs = { token: Address; count: bigint };

/**
 * Live cUSDC observerCount(). Never reports a number that did not come from the chain.
 * Polls every 60 s without overlapping reads; the newest read wins (lib/latest-loader.ts).
 */
export function useObservers(): ObserverRead {
  const [s, set] = useState<ObserverRead>({ status: "loading" });
  useEffect(() => {
    // Only settled reads change what is shown: a value -> "ok", an error -> "error".
    const l = createLatestLoader<Obs>(readObservers, (patch: Partial<LoadState<Obs>>) => {
      if (patch.value) set({ status: "ok", ...patch.value });
      else if (patch.error && patch.loading === false) set({ status: "error" });
    });
    l.reload("manual");
    const t = setInterval(() => l.reload("poll"), 60_000);
    return () => {
      l.dispose();
      clearInterval(t);
    };
  }, []);
  return s;
}
