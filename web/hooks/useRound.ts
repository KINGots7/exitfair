"use client";
import { useCallback, useEffect, useState } from "react";
import { readRound, type RoundView } from "@/lib/chain";
import { errorDetail } from "@/lib/errors";

/** Public round panel: read from chain every 15 s, no wallet needed. `now` ticks for the deadline check. */
export function useRound() {
  const [round, setRound] = useState<RoundView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const reload = useCallback(async () => {
    try {
      setRound(await readRound());
      setError(null);
    } catch (e) {
      setError(errorDetail(e));
    }
  }, []);

  useEffect(() => {
    reload();
    const t = setInterval(reload, 15_000);
    const c = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 5_000);
    return () => {
      clearInterval(t);
      clearInterval(c);
    };
  }, [reload]);

  return { round, error, now, reload };
}
