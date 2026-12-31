"use client";
// Part 4 Step 1: state of the home page "Open a real payout" section (components/PayoutDemo.tsx).
// Cole's three Round 6 values are decrypted live with the shipped demo permit; then the same permit is tried on Drew's.
// Rules (docs/part4.md): saved Round 6 handles only; a recorded result is shown only when asked for and always labelled
// as recorded; "refused" only for a real ACL refusal; nothing loads before a tap; no wallet is ever asked for anything.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { COLE_HANDLES, DREW_HANDLES } from "@/lib/demo-round6";
import { classifyDemoError, demoError, errorFacts, failSource, makeWatch, permitEnded, type DemoSource, type DemoWatch, type FailKind } from "@/lib/demo-payout";
import { e2eHooks } from "@/lib/e2e";

export type ColeValues = { lastPayout: bigint; remainingClaim: bigint; minBucket: bigint };

export type ColeState =
  | { s: "idle" }
  | { s: "loading"; t0: number; phase: "code" | "ask" }
  | { s: "live"; values: ColeValues; at: number; ms: number }
  | { s: "failed"; kind: FailKind; source: DemoSource; detail: string }
  | { s: "recorded"; after?: FailKind };

export type DrewState =
  | { s: "idle" }
  | { s: "checking"; t0: number }
  | { s: "refused"; detail: string; at: number; ms: number }
  | { s: "failed"; kind: FailKind; source: DemoSource; detail: string }
  | { s: "opened"; at: number }
  | { s: "recorded"; after?: FailKind };

const SLOW_MS = 15_000;
const TIMEOUT_MS = 60_000;

const detailOf = (e: unknown) => {
  const f = errorFacts(e);
  return `${f.name}: ${f.message}${f.status ? ` (HTTP ${f.status})` : ""}${f.label ? ` [${f.label}]` : ""}`;
};

function withTimeout<T>(p: Promise<T>, ms: number, watch: () => DemoWatch | null): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      const from = failSource(watch()) === "bsc" ? "BSC testnet (access list)" : "Zama";
      reject(demoError("timeout", `No answer from ${from} in ${Math.round(ms / 1000)} s.`));
    }, ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

export function usePayoutDemo() {
  const [cole, setCole] = useState<ColeState>({ s: "idle" });
  const [drew, setDrew] = useState<DrewState>({ s: "idle" });
  const [now, setNow] = useState(0);
  /** Which call the running attempt waits for (for the "slow" banner): the ACL read on BSC testnet, or Zama. */
  const [coleSource, setColeSource] = useState<DemoSource>("zama");
  const [drewSource, setDrewSource] = useState<DemoSource>("bsc");
  /** Set after mount (no server/client mismatch): the demo permission has ended. */
  const [ended, setEnded] = useState(false);
  const coleRun = useRef(0);
  const drewRun = useRef(0);
  /** Synchronous double-tap guard (state updates land a frame later). */
  const busy = useRef({ cole: false, drew: false });

  useEffect(() => setEnded(permitEnded(Date.now())), []);

  const running = cole.s === "loading" || drew.s === "checking";
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [running]);

  const slowMs = () => e2eHooks()?.demoSlowMs ?? SLOW_MS;
  const timeoutMs = () => e2eHooks()?.demoTimeoutMs ?? TIMEOUT_MS;

  const openCole = useCallback(async () => {
    if (busy.current.cole) return;
    busy.current.cole = true;
    const id = ++coleRun.current;
    const t0 = Date.now();
    setCole({ s: "loading", t0, phase: "code" });
    setDrew({ s: "idle" });
    drewRun.current++;
    // Zama's code / the permit load first (Zama wording); the SDK's ACL read on BSC testnet switches it to "bsc".
    const watch = makeWatch("zama", (src) => id === coleRun.current && setColeSource(src));
    setColeSource("zama");
    try {
      if (permitEnded(t0)) throw demoError("expired", "The demo permission ended on 1 Mar 2027.");
      const values = await withTimeout(
        (async () => {
          // Zama's code and the permit file load only now, after the tap.
          const { loadDemoPermit, demoDecrypt } = await import("@/lib/demo-decrypt");
          const file = await loadDemoPermit(Date.now());
          const { loadSdkModules } = await import("@/lib/fhe");
          await loadSdkModules();
          if (id === coleRun.current) setCole({ s: "loading", t0, phase: "ask" });
          return demoDecrypt(file, [COLE_HANDLES.lastPayout, COLE_HANDLES.remainingClaim, COLE_HANDLES.minBucket], watch);
        })(),
        timeoutMs(),
        () => watch,
      );
      if (id !== coleRun.current) return;
      const v: ColeValues = { lastPayout: values[COLE_HANDLES.lastPayout], remainingClaim: values[COLE_HANDLES.remainingClaim], minBucket: values[COLE_HANDLES.minBucket] };
      if ([v.lastPayout, v.remainingClaim, v.minBucket].some((x) => typeof x !== "bigint")) throw demoError("other", "Zama returned no value for one of Cole's handles.");
      const at = Date.now();
      setCole({ s: "live", values: v, at, ms: at - t0 });
    } catch (e) {
      if (id !== coleRun.current) return;
      const kind = classifyDemoError(e);
      if (kind === "expired") setEnded(true);
      setCole({ s: "failed", kind, source: failSource(watch), detail: detailOf(e) });
    } finally {
      if (id === coleRun.current) busy.current.cole = false;
    }
  }, []);

  /** Abandons a running attempt (its late answer is ignored) and starts a new one. */
  const retryCole = useCallback(() => {
    coleRun.current++;
    busy.current.cole = false;
    void openCole();
  }, [openCole]);

  const recordedCole = useCallback(() => {
    coleRun.current++;
    busy.current.cole = false;
    setCole((c) => ({ s: "recorded", after: c.s === "failed" ? c.kind : c.s === "loading" ? "timeout" : undefined }));
  }, []);

  const tryDrew = useCallback(async () => {
    if (busy.current.drew) return;
    busy.current.drew = true;
    const id = ++drewRun.current;
    const t0 = Date.now();
    setDrew({ s: "checking", t0 });
    // The first thing checked is the access list on BSC testnet; Zama is asked only if that allows it.
    const watch = makeWatch("bsc", (src) => id === drewRun.current && setDrewSource(src));
    setDrewSource("bsc");
    try {
      if (permitEnded(t0)) throw demoError("expired", "The demo permission ended on 1 Mar 2027.");
      const handles: Hex[] = [DREW_HANDLES.lastPayout, DREW_HANDLES.remainingClaim];
      await withTimeout(
        (async () => {
          const { loadDemoPermit, demoDecrypt } = await import("@/lib/demo-decrypt");
          const file = await loadDemoPermit(Date.now());
          return demoDecrypt(file, handles, watch);
        })(),
        timeoutMs(),
        () => watch,
      );
      // Decrypted: Cole's permission opened Drew's values. Must never happen; said plainly if it does.
      if (id === drewRun.current) setDrew({ s: "opened", at: Date.now() });
    } catch (e) {
      if (id !== drewRun.current) return;
      const kind = classifyDemoError(e);
      const at = Date.now();
      if (kind === "expired") setEnded(true);
      if (kind === "refused") setDrew({ s: "refused", detail: detailOf(e), at, ms: at - t0 });
      else setDrew({ s: "failed", kind, source: failSource(watch), detail: detailOf(e) });
    } finally {
      if (id === drewRun.current) busy.current.drew = false;
    }
  }, []);

  const retryDrew = useCallback(() => {
    drewRun.current++;
    busy.current.drew = false;
    void tryDrew();
  }, [tryDrew]);

  const recordedDrew = useCallback(() => {
    drewRun.current++;
    busy.current.drew = false;
    setDrew((d) => ({ s: "recorded", after: d.s === "failed" ? d.kind : d.s === "checking" ? "timeout" : undefined }));
  }, []);

  const elapsed = (t0: number) => Math.max(0, (now || t0) - t0);
  const coleSlow = cole.s === "loading" && elapsed(cole.t0) >= slowMs();
  const drewSlow = drew.s === "checking" && elapsed(drew.t0) >= slowMs();

  return { cole, drew, ended, elapsed, coleSlow, drewSlow, coleSource, drewSource, openCole, retryCole, recordedCole, tryDrew, retryDrew, recordedDrew };
}
