"use client";
import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { demoDecrypt, type DemoDecryptResult } from "@/lib/demo-decrypt";
import { checkDemoPermit, demoValueLabels, type DemoPermitFile } from "@/lib/demo-permit";
import { COLE_HANDLES, DREW_HANDLES } from "@/lib/demo-round6";

type Who = "cole" | "drew";
type Outcome = { who: Who; check: ReturnType<typeof checkDemoPermit>; result?: DemoDecryptResult; labels?: Record<string, string> };

declare global {
  interface Window {
    __exitfairDemoDecrypt?: (file: DemoPermitFile, who: Who) => Promise<Outcome>;
  }
}

/** Wallet-free decrypt of Cole's Round 6 values (and the refused Drew attempt) with the demo permit. */
export default function DemoDecryptCheck() {
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    window.__exitfairDemoDecrypt = async (file, who) => {
      const check = checkDemoPermit(file, Math.floor(Date.now() / 1000));
      const outcome: Outcome = { who, check };
      if (check.ok) {
        const handles: Hex[] = who === "cole" ? [COLE_HANDLES.lastPayout, COLE_HANDLES.remainingClaim, COLE_HANDLES.minBucket] : [DREW_HANDLES.lastPayout, DREW_HANDLES.remainingClaim];
        outcome.result = await demoDecrypt(file, handles);
        if (who === "cole" && outcome.result.ok) {
          const v = outcome.result.values;
          outcome.labels = demoValueLabels({ lastPayout: BigInt(v[COLE_HANDLES.lastPayout]), remainingClaim: BigInt(v[COLE_HANDLES.remainingClaim]), minBucket: BigInt(v[COLE_HANDLES.minBucket]) });
        }
      }
      setOutcomes((o) => [...o, outcome]);
      return outcome;
    };
    setReady(true);
    return () => void delete window.__exitfairDemoDecrypt;
  }, []);
  return (
    <main style={{ padding: 24, fontFamily: "monospace" }}>
      <h1>Demo decrypt check (Round 6)</h1>
      <p data-testid="demo-ready" data-ready={ready ? "1" : "0"}>{ready ? "Ready" : "Loading"}</p>
      {outcomes.map((o, i) => (
        <pre key={i} data-testid={`demo-outcome-${o.who}`}>
          {JSON.stringify(o, null, 1)}
        </pre>
      ))}
    </main>
  );
}
