"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { readLiveRound, type LiveRoundView } from "@/lib/chain";
import { errorDetail } from "@/lib/errors";
import { createLatestLoader, type LatestLoader } from "@/lib/latest-loader";
import { e2eHooks } from "@/lib/e2e";

export const LIVE_REFRESH_MS = 15_000;

export type LiveRoundState = {
  /** Last good read (kept when a later refresh fails). */
  value: LiveRoundView | null;
  /** Error of the latest finished read, null once a read succeeds. */
  error: string | null;
  /** A read is running (only used for the very first load and for "Try now"; refreshes never blank the screen). */
  loading: boolean;
};

/**
 * Live round, read from chain with no wallet. Refreshes every 15 s while its tab is shown (no overlapping reads, the
 * newest read wins: lib/latest-loader.ts). A failed refresh keeps the last good data; the screen shows its age.
 */
export function useLiveRound(active: boolean) {
  const [s, setS] = useState<LiveRoundState>({ value: null, error: null, loading: true });
  const loader = useRef<LatestLoader | null>(null);

  useEffect(() => {
    const l = createLatestLoader(
      () => readLiveRound(),
      (patch) =>
        setS((prev) => ({
          value: patch.value ?? prev.value,
          error: patch.value ? null : patch.error !== undefined && patch.loading === false ? patch.error : prev.error,
          loading: patch.loading ?? prev.loading,
        })),
      { errorText: errorDetail },
    );
    loader.current = l;
    return () => {
      l.dispose();
      loader.current = null;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const l = loader.current;
    if (!l) return;
    l.reload("poll"); // on (re)opening the tab; skipped if a read is still running
    const t = setInterval(() => l.reload("poll"), e2eHooks()?.liveRefreshMs ?? LIVE_REFRESH_MS);
    return () => clearInterval(t);
  }, [active]);

  const retry = useCallback(() => {
    loader.current?.reload("manual");
  }, []);

  return { ...s, retry };
}
