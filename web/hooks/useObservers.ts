"use client";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { readObservers } from "@/lib/chain";

export type ObserverRead = { status: "loading" } | { status: "ok"; count: bigint; token: Address } | { status: "error" };

/** Live cUSDC observerCount(). Never reports a number that did not come from the chain. */
export function useObservers(): ObserverRead {
  const [s, set] = useState<ObserverRead>({ status: "loading" });
  useEffect(() => {
    let alive = true;
    const go = () =>
      readObservers()
        .then((r) => alive && set({ status: "ok", ...r }))
        .catch(() => alive && set({ status: "error" }));
    go();
    const t = setInterval(go, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return s;
}
