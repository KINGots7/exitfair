"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { readRound, type RoundView } from "@/lib/chain";
import { errorDetail } from "@/lib/errors";
import { createLatestLoader, type LatestLoader, type LoadState } from "@/lib/latest-loader";

/**
 * Public round panel: read from chain every 15 s, no wallet needed. `now` ticks for the deadline check.
 * Interval ticks never overlap a running read, and an older slow read can never overwrite a newer one
 * (lib/latest-loader.ts). reload() ("Try again") shows the loading state at once; `slow` turns true after 5 s.
 */
export function useRound() {
  const [s, setS] = useState<LoadState<RoundView>>({ value: null, error: null, loading: true, slow: false });
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const loader = useRef<LatestLoader | null>(null);

  useEffect(() => {
    const l = createLatestLoader(() => readRound(), (patch) => setS((prev) => ({ ...prev, ...patch })), { errorText: errorDetail });
    loader.current = l;
    l.reload("manual");
    const t = setInterval(() => l.reload("poll"), 15_000);
    const c = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 5_000);
    return () => {
      l.dispose();
      loader.current = null;
      clearInterval(t);
      clearInterval(c);
    };
  }, []);

  const reload = useCallback(() => {
    loader.current?.reload("manual");
  }, []);

  return { round: s.value, error: s.error, loading: s.loading, slow: s.slow, now, reload };
}
