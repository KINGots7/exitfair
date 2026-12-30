// Polling loader with two guarantees (used by hooks/useRound.ts and hooks/useObservers.ts):
//  - no overlapping polls: a "poll" (interval tick) is skipped while any read is still running;
//  - latest wins: every read gets a monotonic id and only the newest one may write state, so an older slow read
//    that finishes after a newer one is ignored.
// A "manual" reload (Try again) always starts a new read and shows the loading state at once (synchronously),
// even if an older read is still hanging. After `slowMs` still loading, `slow` turns true (backup notice).
// Pure (no React); unit-tested in test/latest-loader.test.ts.

export type LoadState<T> = { value: T | null; error: string | null; loading: boolean; slow: boolean };

export const SLOW_NOTICE_MS = 5_000;

export type LatestLoader = {
  /** Returns the read id, or null if a poll was skipped because a read is running. */
  reload(kind: "poll" | "manual"): number | null;
  /** Number of reads currently running (for tests). */
  running(): number;
  dispose(): void;
};

export function createLatestLoader<T>(
  read: () => Promise<T>,
  onState: (patch: Partial<LoadState<T>>) => void,
  opts: {
    slowMs?: number;
    errorText?: (e: unknown) => string;
    /** Called when the newest read settles (its id, and whether it succeeded); a superseded read never calls it. */
    onSettle?: (id: number, ok: boolean) => void;
  } = {},
): LatestLoader {
  const slowMs = opts.slowMs ?? SLOW_NOTICE_MS;
  const errorText = opts.errorText ?? ((e: unknown) => (e instanceof Error ? e.message : String(e)));
  let seq = 0;
  let inFlight = 0;
  let disposed = false;
  let slowTimer: ReturnType<typeof setTimeout> | null = null;
  const clearSlow = () => {
    if (slowTimer) clearTimeout(slowTimer);
    slowTimer = null;
  };

  return {
    reload(kind) {
      if (disposed) return null;
      if (kind === "poll" && inFlight > 0) return null;
      const id = ++seq;
      inFlight++;
      clearSlow();
      onState(kind === "manual" ? { loading: true, slow: false, error: null } : { loading: true, slow: false });
      slowTimer = setTimeout(() => {
        if (!disposed && id === seq) onState({ slow: true });
      }, slowMs);
      read().then(
        (value) => {
          inFlight--;
          if (disposed || id !== seq) return; // a newer read exists: this result is stale
          clearSlow();
          onState({ value, error: null, loading: false, slow: false });
          opts.onSettle?.(id, true);
        },
        (e) => {
          inFlight--;
          if (disposed || id !== seq) return;
          clearSlow();
          onState({ error: errorText(e), loading: false, slow: false });
          opts.onSettle?.(id, false);
        },
      );
      return id;
    },
    running: () => inFlight,
    dispose() {
      disposed = true;
      clearSlow();
    },
  };
}
