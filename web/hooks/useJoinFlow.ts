"use client";
// The real join flow: connect -> list check (Merkle leaf vs on-chain root) -> choose minimum -> encrypt in the
// browser -> "this is final" -> join() -> EIP-712 user decryption of minBucket, remainingClaim and lastPayout.
// Logic carried over from components/Spike.tsx (77b564e); only the UI around it changed.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isHex, type Address, type Hex } from "viem";
import { ROUND_LEAVES } from "@/lib/round-leaves";
import { leafOf, proofFromList, verifyProof } from "@/lib/merkle";
import { classifySdkError, encryptMinBucket, errorText, loadSdkModules, resetSdk, userDecrypt } from "@/lib/fhe";
import { isZeroHandle, readCapsuleHandles, sendJoin, type JoinPhase } from "@/lib/chain";
import { classifyError, errorDetail, type ErrorKind, type Phase } from "@/lib/errors";
import { useWallet } from "./useWallet";
import { useRound } from "./useRound";
import { useIdle } from "./useIdle";

export type Eligibility =
  | { kind: "loading" }
  | { kind: "no-list" }
  | { kind: "list-mismatch"; listRoot: Hex }
  | { kind: "not-listed"; source: "list" | "query" }
  | { kind: "listed"; claim: bigint; proof: Hex[]; source: "list" | "query" };

export type Encrypted = { handle: Hex; inputProof: Hex; bucket: number; account: Address; ms: number };
export type JoinResult = { hash: Hex; status: "pending" | "success" | "reverted"; gasUsed?: bigint; block?: bigint };
export type Decrypted = { minBucket: bigint | null; remainingClaim: bigint | null; lastPayout: bigint | null };

/**
 * Capsule state, derived ONLY from real data (never from timers):
 * empty    - nothing chosen yet (lid closed, no coin)
 * choosing - a price is picked locally, not yet encrypted (lid open, coin shows the pick; still only in this tab)
 * sealed   - browser encryption finished for this wallet + price (lid closes)
 * joined   - hasEverJoined on chain, or our join receipt confirmed (band pulse fires once on receipt)
 * open     - EIP-712 user decryption succeeded (lid opens, coin shows the decrypted minimum)
 */
export type CapsuleState = "empty" | "choosing" | "sealed" | "joined" | "open";

export type FlowError = { kind: ErrorKind; phase: Phase; detail?: string };

export type Stage = "intro" | "choose" | "final";

const MAX_AUTO_RETRIES = 3;

export function useJoinFlow() {
  const wallet = useWallet();
  const { account, rightChain, joined, balance } = wallet;
  const { round, error: roundErr, now, reload: reloadRound } = useRound();
  const idle = useIdle();

  // --- SDK (loaded in the browser once the page is idle)
  const [sdkStatus, setSdkStatus] = useState<"loading" | "ready" | "error">("loading");
  const [sdkTry, setSdkTry] = useState(0);
  useEffect(() => {
    if (!idle) return;
    let alive = true;
    loadSdkModules()
      .then(() => alive && setSdkStatus("ready"))
      .catch(() => alive && setSdkStatus("error"));
    return () => {
      alive = false;
    };
  }, [idle, sdkTry]);

  // --- flow
  const [stage, setStage] = useState<Stage>("intro");
  const [bucket, setBucket] = useState<number | null>(null);
  const [encrypting, setEncrypting] = useState(false);
  const [encStartedAt, setEncStartedAt] = useState<number | null>(null);
  const [encrypted, setEncrypted] = useState<Encrypted | null>(null);
  const [confirmFinal, setConfirmFinal] = useState(false);
  const [joining, setJoining] = useState<JoinPhase | null>(null);
  const [joinRes, setJoinRes] = useState<JoinResult | null>(null);
  const [pulse, setPulse] = useState(0);

  // --- decrypt
  const [decrypting, setDecrypting] = useState(false);
  const [decryptProgress, setDecryptProgress] = useState("");
  const [decrypted, setDecrypted] = useState<Decrypted | null>(null);
  const [resealed, setResealed] = useState(false);

  const [error, setError] = useState<FlowError | null>(null);
  const fail = (phase: Phase, e: unknown, kind?: ErrorKind) =>
    setError({ kind: kind ?? classifyError(e, phase), phase, detail: errorDetail(e) });

  // --- ?claim=...&proof=0x..,0x.. test override (kept from the spike; still checked against the on-chain root)
  const [override, setOverride] = useState<{ claim: bigint; proof: Hex[] } | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const c = q.get("claim");
    if (c === null) return;
    try {
      const claim = BigInt(c);
      if (claim <= 0n || claim >= 2n ** 64n) throw new Error("claim out of uint64 range");
      const raw = (q.get("proof") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      for (const p of raw) if (!isHex(p) || p.length !== 66) throw new Error(`bad proof element ${p}`);
      setOverride({ claim, proof: raw as Hex[] });
    } catch {
      setOverride(null);
    }
  }, []);

  // Anything bound to the previous account is invalid after a switch.
  const prevAccount = useRef<Address | null>(null);
  useEffect(() => {
    if (prevAccount.current !== account) {
      prevAccount.current = account;
      resetSdk();
      setEncrypted(null);
      setConfirmFinal(false);
      setJoinRes(null);
      setDecrypted(null);
      setResealed(false);
      setStage("intro");
      setError(null);
    }
  }, [account]);

  // --- eligibility (Merkle proof computed in the browser, verified against the on-chain root)
  const eligibility: Eligibility = useMemo(() => {
    if (!account || !round) return { kind: "loading" };
    if (override) {
      const ok = verifyProof(override.proof, round.merkleRoot, leafOf(account, override.claim));
      return ok ? { kind: "listed", claim: override.claim, proof: override.proof, source: "query" } : { kind: "not-listed", source: "query" };
    }
    const r = proofFromList(ROUND_LEAVES, account);
    if (r.status === "no-list") return { kind: "no-list" };
    if (r.listRoot.toLowerCase() !== round.merkleRoot.toLowerCase()) return { kind: "list-mismatch", listRoot: r.listRoot };
    if (r.status === "absent") return { kind: "not-listed", source: "list" };
    if (!verifyProof(r.proof, round.merkleRoot, leafOf(account, r.claim))) return { kind: "not-listed", source: "list" };
    return { kind: "listed", claim: r.claim, proof: r.proof, source: "list" };
  }, [account, round, override]);

  const hasJoined = joined === true || joinRes?.status === "success";
  const deadlinePassed = round ? now >= Number(round.deadline) : false;

  /** Standing problems that block the next step (shown when there is no action error). */
  const blocker: FlowError | null = useMemo(() => {
    if (wallet.hasWallet === false) return { kind: "no-wallet", phase: "connect" };
    if (!account) return null;
    if (!rightChain && wallet.chainId !== null) return { kind: "wrong-network", phase: "switch" };
    if (wallet.readFailed && joined === null) return { kind: "rpc-down", phase: "read" };
    if (hasJoined) return null; // joined people go straight to their capsule
    if (roundErr && !round) return { kind: "rpc-down", phase: "read", detail: roundErr };
    if (round && round.state !== 1) return { kind: "round-closed", phase: "read" };
    if (round && deadlinePassed) return { kind: "deadline-passed", phase: "read" };
    if (eligibility.kind === "not-listed") return { kind: "not-listed", phase: "read" };
    if (eligibility.kind === "list-mismatch" || eligibility.kind === "no-list") return { kind: "list-mismatch", phase: "read" };
    if (balance === 0n) return { kind: "no-gas", phase: "read" };
    return null;
  }, [wallet.hasWallet, wallet.chainId, wallet.readFailed, account, rightChain, joined, hasJoined, roundErr, round, deadlinePassed, eligibility, balance]);

  const encryptionValid = !!encrypted && encrypted.account === account && encrypted.bucket === bucket;

  // --- encrypt in the browser
  const encrypt = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth || !account || bucket === null) return;
    setError(null);
    setEncrypted(null);
    setConfirmFinal(false);
    setEncrypting(true);
    const t0 = performance.now();
    setEncStartedAt(Date.now());
    try {
      const r = await encryptMinBucket(eth, account, bucket);
      setEncrypted({ ...r, bucket, account, ms: Math.round(performance.now() - t0) });
      setStage("final");
    } catch (e) {
      const k = await classifySdkError(e).catch(() => "fatal" as const);
      fail("encrypt", e, k === "rejected" ? "rejected" : k === "retryable" ? "relayer-slow" : undefined);
    } finally {
      setEncrypting(false);
      setEncStartedAt(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, bucket]);

  const chooseBucket = (b: number) => {
    setBucket(b);
    setConfirmFinal(false);
  };

  // --- join
  const join = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth || !account || !encrypted || eligibility.kind !== "listed") return;
    setError(null);
    setJoinRes(null);
    try {
      const r = await sendJoin(
        eth,
        account,
        { claim: eligibility.claim, proof: eligibility.proof, handle: encrypted.handle, inputProof: encrypted.inputProof },
        { phase: setJoining, hash: (hash) => setJoinRes({ hash, status: "pending" }) },
      );
      setJoinRes({ hash: r.hash, status: "success", gasUsed: r.gasUsed, block: r.block });
      setPulse((n) => n + 1); // white band pulse: driven by the confirmed receipt only
      wallet.refreshAccount();
      reloadRound();
    } catch (e) {
      const kind = classifyError(e, "join");
      if (kind === "tx-failed") setJoinRes((j) => (j ? { ...j, status: "reverted" } : j));
      fail("join", e, kind);
      if (kind === "already-joined") wallet.refreshAccount();
    } finally {
      setJoining(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, encrypted, eligibility, reloadRound, wallet.refreshAccount]);

  // --- decrypt own values (EIP-712 user decryption)
  const decrypt = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth || !account) return;
    setError(null);
    setDecrypted(null);
    setResealed(false);
    setDecrypting(true);
    try {
      setDecryptProgress("Reading your encrypted values from the contract");
      const h = await readCapsuleHandles(account).catch((e) => {
        throw Object.assign(e instanceof Error ? e : new Error(String(e)), { phaseOverride: "read" });
      });
      const handles = [h.minBucket, h.remainingClaim, h.lastPayout].filter((x) => !isZeroHandle(x));
      if (isZeroHandle(h.minBucket) && isZeroHandle(h.remainingClaim)) {
        setError({ kind: "unknown", phase: "decrypt", detail: "This wallet has no encrypted values in ExitFair." });
        return;
      }
      for (let attempt = 1; ; attempt++) {
        try {
          setDecryptProgress(attempt === 1 ? "Sign in your wallet, then Zama re-encrypts your values for this browser" : `Asking Zama again (try ${attempt} of ${MAX_AUTO_RETRIES + 1})`);
          const out = await userDecrypt(eth, account, handles);
          const val = (x: Hex): bigint | null => {
            if (isZeroHandle(x)) return null;
            const v = out[x] ?? out[x.toLowerCase()];
            return v === undefined ? null : BigInt(v as bigint | string);
          };
          setDecrypted({ minBucket: val(h.minBucket), remainingClaim: val(h.remainingClaim), lastPayout: val(h.lastPayout) });
          setDecryptProgress("");
          return;
        } catch (e) {
          const kind = await classifySdkError(e).catch(() => "fatal" as const);
          if (kind === "rejected") {
            setDecryptProgress("");
            fail("decrypt", e, "rejected");
            return;
          }
          if (kind === "retryable" && attempt <= MAX_AUTO_RETRIES) {
            const wait = 5 * attempt;
            for (let s = wait; s > 0; s--) {
              setDecryptProgress(`Zama is slow to answer. Trying again in ${s} s`);
              await new Promise((r) => setTimeout(r, 1000));
            }
            continue;
          }
          setDecryptProgress("");
          fail("decrypt", e, kind === "retryable" ? "relayer-slow" : undefined);
          return;
        }
      }
    } catch (e) {
      setDecryptProgress("");
      const phase = (e as { phaseOverride?: Phase })?.phaseOverride ?? "decrypt";
      setError({ kind: classifyError(e, phase), phase: "decrypt", detail: errorText(e) });
    } finally {
      setDecrypting(false);
    }
  }, [account]);

  const capsule: CapsuleState =
    decrypted && !resealed ? "open" : hasJoined ? "joined" : encryptionValid ? "sealed" : bucket !== null && stage !== "intro" ? "choosing" : "empty";

  return {
    wallet,
    round,
    roundErr,
    reloadRound,
    sdkStatus,
    retrySdk: () => {
      setSdkStatus("loading");
      setSdkTry((n) => n + 1);
    },
    eligibility,
    hasJoined,
    deadlinePassed,
    blocker,
    stage,
    setStage,
    bucket,
    chooseBucket,
    encrypting,
    encStartedAt,
    encrypted,
    encryptionValid,
    encrypt,
    confirmFinal,
    setConfirmFinal,
    joining,
    joinRes,
    join,
    pulse,
    decrypting,
    decryptProgress,
    decrypted,
    decrypt,
    reseal: () => setResealed(true),
    /** Throw away the sealed price (it was never sent) and go back to the price ladder. */
    unseal: () => {
      setEncrypted(null);
      setConfirmFinal(false);
      setError(null);
      setStage("choose");
    },
    capsule,
    busy: encrypting || !!joining || decrypting,
    error,
    clearError: () => setError(null),
  };
}

export type JoinFlow = ReturnType<typeof useJoinFlow>;
