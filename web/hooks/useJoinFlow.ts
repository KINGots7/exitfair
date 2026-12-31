"use client";
// The real join flow: connect -> list check (Merkle leaf vs on-chain root) -> choose minimum -> encrypt in the
// browser -> "this is final" -> join() -> EIP-712 user decryption of minBucket, remainingClaim and lastPayout.
// Logic carried over from components/Spike.tsx (77b564e); only the UI around it changed.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Address, type Hex } from "viem";
import { joinListFor } from "@/lib/round-leaves";
import { leafOf, proofFromList, verifyProof } from "@/lib/merkle";
import { classifySdkError, encryptMinBucket, errorText, loadSdkModules, resetSdk, userDecrypt } from "@/lib/fhe";
import { isZeroHandle, pendingWatchDeps, readCapsuleHandles, readPayoutRound, sendJoinTx, type JoinPhase } from "@/lib/chain";
import { classifyError, errorDetail, type ErrorKind, type Phase } from "@/lib/errors";
import { EXITFAIR_ADDRESS } from "@/lib/config";
import { e2eHooks } from "@/lib/e2e";
import { browserStorage, clearPending, findPendingForWallet, savePending, watchPendingJoin, type PendingJoin } from "@/lib/pending-tx";
import type { Wallet } from "./useWallet";
import { useRound } from "./useRound";
import { useIdle } from "./useIdle";

export type Eligibility =
  | { kind: "loading" }
  | { kind: "no-list" }
  | { kind: "list-mismatch"; listRoot: Hex }
  | { kind: "not-listed" }
  | { kind: "listed"; claim: bigint; proof: Hex[] };

export type Encrypted = { handle: Hex; inputProof: Hex; bucket: number; account: Address; ms: number };
/**
 * "replaced": our hash never got a receipt, the wallet nonce moved past it and hasEverJoined(wallet) is true, so a
 * replacement tx (the wallet's "Speed up") joined. `hash` is the ORIGINAL hash (the replacement's is unknown).
 */
export type JoinResult = { hash: Hex; status: "pending" | "success" | "reverted" | "replaced"; gasUsed?: bigint; block?: bigint };
/** payoutRound: the round lastPayout belongs to (lib/payout-round.ts); null = no payout yet. */
export type Decrypted = { minBucket: bigint | null; remainingClaim: bigint | null; lastPayout: bigint | null; payoutRound: bigint | null };

/**
 * Capsule state, derived ONLY from real data (never from timers):
 * empty    - nothing chosen yet (lid closed, no coin)
 * choosing - a price is picked locally, not yet encrypted (lid open, coin shows the pick; still only in this tab)
 * sealed   - browser encryption finished for this wallet + price (lid closes)
 * joined   - hasEverJoined on chain, or our join receipt confirmed (band pulse fires once on receipt), or a
 *            replacement of our join tx joined (nonce moved past it + hasEverJoined read true).
 *            A sent-but-unconfirmed join does NOT count: the capsule keeps its last true state until the receipt.
 * open     - EIP-712 user decryption succeeded (lid opens, coin shows the decrypted minimum)
 */
export type CapsuleState = "empty" | "choosing" | "sealed" | "joined" | "open";

export type FlowError = { kind: ErrorKind; phase: Phase; detail?: string };

export type Stage = "intro" | "choose" | "final";

const MAX_AUTO_RETRIES = 3;

/** Shown while a sent join has no receipt yet and the watcher hit a timeout or an RPC error. */
export type PendingNote = { reason: "timeout" | "rpc"; detail?: string };

/** `wallet` is the page's one useWallet() (components/App.tsx), shared with the Fund screen. `shown`: the Join tab has
 *  been shown at least once. The Zama SDK is loaded only then (never on the home page before a tap: Part 4). */
export function useJoinFlow(wallet: Wallet, shown = true) {
  const { account, rightChain, joined, balance } = wallet;
  const { round, error: roundErr, loading: roundLoading, slow: roundSlow, now, reload: reloadRound } = useRound();
  const idle = useIdle();

  // --- SDK (loaded in the browser once the Join tab has been shown and the page is idle)
  const [sdkStatus, setSdkStatus] = useState<"loading" | "ready" | "error">("loading");
  const [sdkTry, setSdkTry] = useState(0);
  useEffect(() => {
    if (!idle || !shown) return;
    let alive = true;
    loadSdkModules()
      .then(() => alive && setSdkStatus("ready"))
      .catch(() => alive && setSdkStatus("error"));
    return () => {
      alive = false;
    };
  }, [idle, shown, sdkTry]);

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

  // --- pending join tx (persisted in localStorage, see lib/pending-tx.ts)
  const [pending, setPendingState] = useState<PendingJoin | null>(null);
  const [pendingNote, setPendingNote] = useState<PendingNote | null>(null);
  const [kick, setKick] = useState(0);
  const pendingRef = useRef<PendingJoin | null>(null);
  const setPending = (p: PendingJoin | null) => {
    pendingRef.current = p;
    setPendingState(p);
  };

  // --- decrypt
  const [decrypting, setDecrypting] = useState(false);
  const [decryptProgress, setDecryptProgress] = useState("");
  const [decrypted, setDecrypted] = useState<Decrypted | null>(null);
  const [resealed, setResealed] = useState(false);

  const [error, setError] = useState<FlowError | null>(null);

  // --- new wallet session (accountsChanged / disconnect / first connect): reset everything bound to the old
  // wallet DURING render, so not a single frame shows wallet A's values under wallet B. Late async results of the
  // old session are dropped by the isLive() checks below.
  const [seenSession, setSeenSession] = useState(wallet.session);
  if (seenSession !== wallet.session) {
    setSeenSession(wallet.session);
    setStage("intro");
    setBucket(null);
    setEncrypting(false);
    setEncStartedAt(null);
    setEncrypted(null);
    setConfirmFinal(false);
    setJoining(null);
    setJoinRes(null);
    setDecrypting(false);
    setDecryptProgress("");
    setDecrypted(null);
    setResealed(false);
    setError(null);
    setPendingNote(null);
    // Restore this wallet's pending join (if any): Join stays locked until it resolves.
    setPending(account ? findPendingForWallet(browserStorage(), EXITFAIR_ADDRESS, account) : null);
  }
  useEffect(() => {
    resetSdk(); // the SDK instance is bound to one account
  }, [wallet.session]);

  // --- eligibility (Merkle proof computed in the browser, verified against the on-chain root)
  const eligibility: Eligibility = useMemo(() => {
    if (!account || !round) return { kind: "loading" };
    // The list stored for THIS round id (lib/round-leaves.ts ROUND_LISTS); none stored -> "no-list" (never guessed).
    const r = proofFromList(joinListFor(round.id), account);
    if (r.status === "no-list") return { kind: "no-list" };
    if (r.listRoot.toLowerCase() !== round.merkleRoot.toLowerCase()) return { kind: "list-mismatch", listRoot: r.listRoot };
    if (r.status === "absent") return { kind: "not-listed" };
    if (!verifyProof(r.proof, round.merkleRoot, leafOf(account, r.claim))) return { kind: "not-listed" };
    return { kind: "listed", claim: r.claim, proof: r.proof };
  }, [account, round]);

  const hasJoined = joined === true || joinRes?.status === "success" || joinRes?.status === "replaced";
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
    // No gas matters only for a wallet that can join: never before the round has loaded and the list check says
    // "listed" (until then the UI shows "Checking the list"; an unlisted wallet never sees "You need test BNB").
    if (round && eligibility.kind === "listed" && balance === 0n) return { kind: "no-gas", phase: "read" };
    return null;
  }, [wallet.hasWallet, wallet.chainId, wallet.readFailed, account, rightChain, joined, hasJoined, roundErr, round, deadlinePassed, eligibility, balance]);

  const encryptionValid = !!encrypted && encrypted.account === account && encrypted.bucket === bucket;

  // --- encrypt in the browser
  const encrypt = useCallback(async () => {
    const eth = wallet.getProvider();
    const t = wallet.token();
    if (!eth || !account || bucket === null) return;
    setError(null);
    setEncrypted(null);
    setConfirmFinal(false);
    setEncrypting(true);
    const t0 = performance.now();
    setEncStartedAt(Date.now());
    try {
      const r = await encryptMinBucket(eth, account, bucket);
      if (!wallet.isLive(t)) return;
      setEncrypted({ ...r, bucket, account, ms: Math.round(performance.now() - t0) });
      setStage("final");
    } catch (e) {
      const k = await classifySdkError(e).catch(() => "fatal" as const);
      if (!wallet.isLive(t)) return;
      setError({ kind: k === "rejected" ? "rejected" : k === "retryable" ? "relayer-slow" : classifyError(e, "encrypt"), phase: "encrypt", detail: errorDetail(e) });
    } finally {
      if (wallet.isLive(t)) {
        setEncrypting(false);
        setEncStartedAt(null);
      }
    }
  }, [account, bucket, wallet]);

  const chooseBucket = (b: number) => {
    setBucket(b);
    setConfirmFinal(false);
  };

  // --- join: everything up to the wallet returning a hash. After that the tx is "pending" (persisted) and only
  // the receipt watcher below can resolve it.
  const join = useCallback(async () => {
    const eth = wallet.getProvider();
    const t = wallet.token();
    if (!eth || !account || !round || !encrypted || eligibility.kind !== "listed") return;
    if (pendingRef.current || findPendingForWallet(browserStorage(), EXITFAIR_ADDRESS, account)) return; // locked
    setError(null);
    setJoinRes(null);
    const roundId = round.id.toString();
    let hash: Hex;
    try {
      hash = await sendJoinTx(
        eth,
        account,
        { claim: eligibility.claim, proof: eligibility.proof, handle: encrypted.handle, inputProof: encrypted.inputProof },
        (p) => {
          if (wallet.isLive(t)) setJoining(p);
        },
      );
    } catch (e) {
      // No hash: nothing was sent (dry-run revert, refusal, RPC down before sending).
      if (!wallet.isLive(t)) return;
      setJoining(null);
      const kind = classifyError(e, "join");
      setError({ kind, phase: "join", detail: errorDetail(e) });
      if (kind === "already-joined") wallet.refreshAccount();
      return;
    }
    // A transaction exists from here on. Persist it for the wallet that SENT it, even if the user switched away
    // while the wallet popup was open - switching back restores the lock.
    const rec: PendingJoin = { hash, roundId, wallet: account.toLowerCase(), sentAt: Date.now() };
    savePending(browserStorage(), EXITFAIR_ADDRESS, rec);
    if (!wallet.isLive(t)) return;
    setJoining(null);
    setPendingNote(null);
    setPending(rec);
  }, [account, round, encrypted, eligibility, wallet]);

  // --- receipt watcher for the current wallet's pending join (also after a reload or a switch back)
  const pendingHash = pending?.hash;
  useEffect(() => {
    const rec = pendingRef.current;
    if (!rec || rec.hash !== pendingHash) return;
    const t = wallet.token();
    if (t.account !== rec.wallet) return;
    const ac = new AbortController();
    const hooks = e2eHooks();
    const storage = browserStorage();
    watchPendingJoin(
      rec,
      pendingWatchDeps(wallet.getProvider()),
      { pollMs: hooks?.receiptPollMs, timeoutMs: hooks?.receiptTimeoutMs, signal: ac.signal },
      {
        onTimeout: () => {
          if (wallet.isLive(t) && !ac.signal.aborted) setPendingNote((n) => n ?? { reason: "timeout" });
        },
        onRpcError: (e) => {
          if (wallet.isLive(t) && !ac.signal.aborted) setPendingNote({ reason: "rpc", detail: errorDetail(e) });
        },
        onNonce: (nonce) => {
          const cur = findPendingForWallet(storage, EXITFAIR_ADDRESS, rec.wallet);
          if (cur && cur.hash === rec.hash) savePending(storage, EXITFAIR_ADDRESS, { ...cur, nonce });
        },
      },
    ).then((r) => {
      if (r.outcome === "aborted") return;
      clearPending(storage, EXITFAIR_ADDRESS, rec); // the chain answered: the lock is released for good
      if (!wallet.isLive(t) || ac.signal.aborted) return; // another wallet is shown now: say nothing
      setPending(null);
      setPendingNote(null);
      if (r.outcome === "joined") {
        setJoinRes({ hash: rec.hash, status: "success", gasUsed: r.receipt?.gasUsed, block: r.receipt?.blockNumber });
        setPulse((n) => n + 1); // white band pulse: driven by the confirmed receipt only
        reloadRound();
      } else if (r.outcome === "replaced-joined") {
        // No receipt for our hash, but the contract says this wallet joined: a replacement tx did it.
        setJoinRes({ hash: rec.hash, status: "replaced" });
        reloadRound();
      } else if (r.outcome === "reverted") {
        setJoinRes({ hash: rec.hash, status: "reverted", block: r.receipt?.blockNumber });
        setError({ kind: "tx-failed", phase: "join", detail: `join reverted in block ${r.receipt?.blockNumber}` });
      } else {
        setJoinRes(null);
        setError({ kind: "tx-dropped", phase: "join", detail: `no receipt for ${rec.hash}; the account nonce moved past it and hasEverJoined is false` });
      }
      wallet.refreshAccount();
    });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingHash, wallet.session, kick]);

  // --- decrypt own values (EIP-712 user decryption)
  const decrypt = useCallback(async () => {
    const eth = wallet.getProvider();
    const t = wallet.token();
    if (!eth || !account) return;
    const live = () => wallet.isLive(t);
    const progress = (m: string) => {
      if (live()) setDecryptProgress(m);
    };
    const fail = (kind: ErrorKind, detail?: string) => {
      if (live()) setError({ kind, phase: "decrypt", detail });
    };
    setError(null);
    setDecrypted(null);
    setResealed(false);
    setDecrypting(true);
    try {
      progress("Reading your encrypted values from the contract");
      // A zero lastPayout handle = never settled: no round reads needed ("No payout yet").
      const [h, payoutRound] = await (async () => {
        const handles = await readCapsuleHandles(account);
        return [handles, isZeroHandle(handles.lastPayout) ? null : await readPayoutRound(account)] as const;
      })().catch((e) => {
        throw Object.assign(e instanceof Error ? e : new Error(String(e)), { phaseOverride: "read" });
      });
      if (!live()) return;
      const handles = [h.minBucket, h.remainingClaim, h.lastPayout].filter((x) => !isZeroHandle(x));
      if (isZeroHandle(h.minBucket) && isZeroHandle(h.remainingClaim)) {
        progress("");
        fail("unknown", "This wallet has no encrypted values in ExitFair.");
        return;
      }
      for (let attempt = 1; ; attempt++) {
        try {
          progress(attempt === 1 ? "Sign in your wallet, then Zama re-encrypts your values for this browser" : `Asking Zama again (try ${attempt} of ${MAX_AUTO_RETRIES + 1})`);
          const out = await userDecrypt(eth, account, handles);
          if (!live()) return; // wallet A's values never show under wallet B
          const val = (x: Hex): bigint | null => {
            if (isZeroHandle(x)) return null;
            const v = out[x] ?? out[x.toLowerCase()];
            return v === undefined ? null : BigInt(v as bigint | string);
          };
          // No round included them -> no payout to show, whatever the handle holds.
          setDecrypted({ minBucket: val(h.minBucket), remainingClaim: val(h.remainingClaim), lastPayout: payoutRound === null ? null : val(h.lastPayout), payoutRound });
          setDecryptProgress("");
          return;
        } catch (e) {
          const kind = await classifySdkError(e).catch(() => "fatal" as const);
          if (!live()) return;
          if (kind === "rejected") {
            progress("");
            fail("rejected", errorDetail(e));
            return;
          }
          if (kind === "retryable" && attempt <= MAX_AUTO_RETRIES) {
            const wait = 5 * attempt;
            for (let s = wait; s > 0; s--) {
              progress(`Zama is slow to answer. Trying again in ${s} s`);
              await new Promise((r) => setTimeout(r, 1000));
              if (!live()) return;
            }
            continue;
          }
          progress("");
          fail(kind === "retryable" ? "relayer-slow" : classifyError(e, "decrypt"), errorDetail(e));
          return;
        }
      }
    } catch (e) {
      progress("");
      const phase = (e as { phaseOverride?: Phase })?.phaseOverride ?? "decrypt";
      fail(classifyError(e, phase), errorText(e));
    } finally {
      if (live()) setDecrypting(false);
    }
  }, [account, wallet]);

  const capsule: CapsuleState =
    decrypted && !resealed ? "open" : hasJoined ? "joined" : encryptionValid ? "sealed" : bucket !== null && stage !== "intro" ? "choosing" : "empty";

  // While a join is pending, the only join-phase message allowed is "Transaction sent, not confirmed yet":
  // nothing that says "nothing was sent / changed" can appear once a hash exists.
  const pendingError: FlowError | null =
    pending && pendingNote && !hasJoined ? { kind: "tx-unconfirmed", phase: "join", detail: pendingNote.detail } : null;
  const shownError: FlowError | null = pending ? pendingError ?? (error && error.phase !== "join" ? error : null) : error;

  return {
    wallet,
    round,
    roundErr,
    roundLoading,
    /** Still loading the round after 5 s (shows the backup-connection notice). */
    roundSlow,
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
    /** The connected wallet's sent-but-unresolved join (Join is locked while this is set). */
    pending,
    pendingNote,
    /** Poll the receipt now ("Check again"). Never unlocks Join by itself. */
    recheckPending: () => setKick((n) => n + 1),
    pulse,
    decrypting,
    decryptProgress,
    decrypted,
    decrypt,
    reseal: () => setResealed(true),
    /** Throw away the sealed price (it was never sent) and go back to the price ladder. */
    unseal: () => {
      if (pendingRef.current) return;
      setEncrypted(null);
      setConfirmFinal(false);
      setError(null);
      setStage("choose");
    },
    capsule,
    busy: encrypting || !!joining || decrypting,
    error: shownError,
    clearError: () => setError(null),
  };
}

export type JoinFlow = ReturnType<typeof useJoinFlow>;
