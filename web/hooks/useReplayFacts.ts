"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { readReplayFacts } from "@/lib/chain";
import { compareFacts, type ReplayFacts } from "@/lib/replay";

export type ReplaySource =
  | { status: "checking" }
  /** Read live from chain and identical to the saved record. */
  | { status: "live"; facts: ReplayFacts; readAt: number }
  /** Read live but different from the saved record (the saved record is shown, labelled as saved). */
  | { status: "differs"; facts: ReplayFacts; diffs: string[]; readAt: number }
  /** Every RPC failed: the saved record is shown, labelled "Saved from chain". */
  | { status: "saved" };

/** Reads the recorded test's public facts live (once, when Replay is first shown). Never asks a wallet to connect. */
export function useReplayFacts(saved: ReplayFacts, active: boolean) {
  const [src, setSrc] = useState<ReplaySource>({ status: "checking" });
  const seq = useRef(0);
  const started = useRef(false);

  const check = useCallback(() => {
    const id = ++seq.current;
    setSrc({ status: "checking" });
    readReplayFacts(saved.participants.length).then(
      (live) => {
        if (id !== seq.current) return;
        const diffs = compareFacts(saved, live);
        setSrc(diffs.length ? { status: "differs", facts: live, diffs, readAt: live.readAt } : { status: "live", facts: live, readAt: live.readAt });
      },
      () => {
        if (id === seq.current) setSrc({ status: "saved" });
      },
    );
  }, [saved]);

  useEffect(() => {
    if (!active || started.current) return;
    started.current = true;
    check();
  }, [active, check]);

  useEffect(
    () => () => {
      seq.current++;
    },
    [],
  );

  return { src, check };
}
