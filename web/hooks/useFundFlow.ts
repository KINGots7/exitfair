"use client";
// Fund screen flow. Reads the round with no wallet (read-only view); with a wallet it shows and runs ONLY the next
// valid step: Open (fund wallet only), Close, Publish the price, Pay out (10 per tx), Prepare next round (8 per tx).
//
// Every transaction: read the state again -> if the step is no longer the next one (someone else did it), refresh and
// move on with no error -> dry run + gas estimate + tBNB check from the connected account -> the wallet signs -> the
// hash is stored at once (lib/pending-tx.ts, fund key, separate from pending joins) and the step stays locked until
// the chain answers (receipt, or the nonce rule with two confirming "dropped" checks), also across reloads and
// wallet switches. Same session guard as Join: a result that arrives after a wallet switch is dropped.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { EXITFAIR_ADDRESS } from "@/lib/config";
import { e2eHooks } from "@/lib/e2e";
import { errorDetail } from "@/lib/errors";
import { publicDecryptWinner } from "@/lib/fhe";
import { pendingWatchDeps } from "@/lib/chain";
import { createLatestLoader, type LatestLoader, type LoadState } from "@/lib/latest-loader";
import { browserStorage, clearFundPending, fundPendingKey, loadFundPending, saveFundPending, watchPendingTx, type PendingFund } from "@/lib/pending-tx";
import { ROUND_LISTS } from "@/lib/round-leaves";
import { listRoot } from "@/lib/round-lists";
import {
  carryOver,
  localTimeText,
  MAX_DEADLINE_LEAD_SEC,
  MIN_DEADLINE_LEAD_SEC,
  MINT_AMOUNT,
  nextStep,
  originalClaims,
  parseBudget,
  parseDeadline,
  parseFundList,
  publishCheck,
  roundStepDone,
  STEP_ACTION,
  validCap,
  type FundAction,
  type ListProblem,
  type NextStep,
  type ParsedList,
  type PersonRow,
} from "@/lib/fund";
import { fundCall, readFundView, readFundWallet, readJoined, readRoots, sendFundTx, type FundView, type FundWallet } from "@/lib/fund-chain";
import { canCheckAgain, fundScreenParts, IDLE, isUpdating, refreshReducer, UPDATE_SLOW_MS } from "@/lib/fund-refresh";
import { classifyFundError, FundFlowError, type FundErrorKind } from "@/lib/fund-errors";
import type { Wallet } from "./useWallet";

export const FUND_REFRESH_MS = 15_000;
/** Shown when the step has happened on chain (by anyone, also a sped-up copy of our own transaction). */
export const STEP_DONE_TEXT = "This step is already done. The screen shows the next step.";
const DRAFT_KEY = `exitfair:fund-draft:${EXITFAIR_ADDRESS.toLowerCase()}`;

export type FundStage = "list" | "settings" | "review";
/** `action`: the action that failed, so "Ask me again" / "Try again" asks for the same action again. */
export type FundError = { kind: FundErrorKind; detail?: string; txHash?: Hex; action?: FundAction };
/** Neutral notes (never an error): someone else did the step, a tx confirmed, the round was cancelled. */
export type FundNotice = { kind: "moved" | "confirmed"; text: string };
export type Sending = { action: FundAction; phase: "checking" | "decrypting" | "simulating" | "wallet" };
export type ListCheckResult = {
  text: string;
  forId: bigint;
  parsed: ParsedList;
  rows: PersonRow[];
  problems: ListProblem[];
  joinedCount: number;
};

type Draft = { text: string; cap: number | null; deadline: string; budget: string; stage: FundStage };

const readDraft = (): Draft | null => {
  try {
    const raw = typeof window !== "undefined" ? window.sessionStorage.getItem(DRAFT_KEY) : null;
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
};
const writeDraft = (d: Draft | null) => {
  try {
    if (d) window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    else window.sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    /* storage can be blocked */
  }
};

const ACTION_WORDS: Record<FundAction, string> = {
  approve: "Approval",
  mint: "Test USDC mint",
  open: "Opening the round",
  close: "Closing the round",
  publish: "Publishing the price",
  payout: "Payout batch",
  prepare: "Preparing batch",
};

export function useFundFlow(wallet: Wallet, active: boolean) {
  const { account } = wallet;

  // ------------------------------------------------------------------ round view (no wallet needed)
  const [vs, setVs] = useState<LoadState<FundView>>({ value: null, error: null, loading: true, slow: false });
  const loader = useRef<LatestLoader | null>(null);
  /** Waiters for a round read by loader id: settled by that read or any newer one (latest wins). */
  const viewWaiters = useRef(new Map<number, (ok: boolean) => void>());
  useEffect(() => {
    const l = createLatestLoader(
      () => readFundView(),
      (patch) =>
        setVs((prev) => ({
          value: patch.value ?? prev.value,
          error: patch.value ? null : patch.error !== undefined ? patch.error : prev.error,
          loading: patch.loading ?? prev.loading,
          slow: patch.slow ?? prev.slow,
        })),
      {
        errorText: errorDetail,
        onSettle: (id, ok) => {
          for (const [k, done] of viewWaiters.current) {
            if (k > id) continue;
            viewWaiters.current.delete(k);
            done(ok);
          }
        },
      },
    );
    loader.current = l;
    return () => {
      l.dispose();
      loader.current = null;
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    loader.current?.reload("poll");
    const t = setInterval(() => loader.current?.reload("poll"), e2eHooks()?.fundRefreshMs ?? FUND_REFRESH_MS);
    return () => clearInterval(t);
  }, [active]);
  const reloadView = useCallback(() => loader.current?.reload("manual"), []);
  const view = vs.value;

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  const nowSec = Math.floor(now / 1000);

  // ------------------------------------------------------------------ connected wallet facts (session-bound)
  const [wf, setWf] = useState<FundWallet | null>(null);
  const [wfErr, setWfErr] = useState(false);
  const usdc = view?.usdc;
  /** Reads the wallet's test USDC facts again. Resolves true when they were read (or there is nothing to read). */
  const refreshWallet = useCallback(async (): Promise<boolean> => {
    const t = wallet.token();
    if (!account || !usdc) return true;
    try {
      const r = await readFundWallet(account, usdc);
      if (wallet.isLive(t)) {
        setWf(r);
        setWfErr(false);
      }
      return true;
    } catch {
      if (wallet.isLive(t)) setWfErr(true);
      return false;
    }
  }, [account, usdc, wallet]);
  useEffect(() => {
    setWf(null);
    if (!active) return;
    refreshWallet();
  }, [refreshWallet, active, wallet.session]);

  const isFund = !!account && !!view && account.toLowerCase() === view.fund.toLowerCase();
  const step: NextStep | null = view ? nextStep(view, nowSec) : null;

  // ------------------------------------------------------------------ messages
  const [error, setError] = useState<FundError | null>(null);
  const [notice, setNotice] = useState<FundNotice | null>(null);
  const [seenSession, setSeenSession] = useState(wallet.session);
  if (seenSession !== wallet.session) {
    setSeenSession(wallet.session);
    setError(null);
  }

  // ------------------------------------------------------------------ open-round form (fund wallet)
  const draft0 = useRef<Draft | null>(null);
  const [text, setText] = useState("");
  const [cap, setCap] = useState<number | null>(null);
  const [deadlineInput, setDeadlineInput] = useState("");
  const [budgetInput, setBudgetInput] = useState("0");
  const [stage, setStage] = useState<FundStage>("list");
  const [ack, setAck] = useState(false);
  const [check, setCheck] = useState<ListCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const [preParse, setPreParse] = useState<ParsedList | null>(null);

  // Draft survives a reload (e.g. during the approve), never the private parts of anything: it is the public list.
  useEffect(() => {
    draft0.current = readDraft();
    const d = draft0.current;
    if (!d) return;
    setText(d.text);
    setCap(d.cap);
    setDeadlineInput(d.deadline);
    setBudgetInput(d.budget);
  }, []);
  useEffect(() => {
    if (!text && cap === null && !deadlineInput && budgetInput === "0" && stage === "list") return;
    writeDraft({ text, cap, deadline: deadlineInput, budget: budgetInput, stage });
  }, [text, cap, deadlineInput, budgetInput, stage]);

  const checkList = useCallback(
    async (t: string, then?: FundStage) => {
      if (!view) return;
      const parsed = parseFundList(t);
      setPreParse(parsed);
      setCheck(null);
      setCheckErr(null);
      if (parsed.problems.length) return;
      setChecking(true);
      try {
        const ids = Object.keys(ROUND_LISTS)
          .map((k) => BigInt(k))
          .filter((id) => id >= 1n && id <= view.id);
        const [joined, roots] = await Promise.all([readJoined(parsed.leaves.map((l) => l.address)), ids.length ? readRoots(ids) : Promise.resolve({} as Record<string, Hex>)]);
        const verified = ids.map(String).filter((id) => roots[id] && listRoot(ROUND_LISTS[id]).toLowerCase() === roots[id].toLowerCase());
        const co = carryOver(parsed.leaves, joined, originalClaims(verified));
        setCheck({ text: t, forId: view.id + 1n, parsed, rows: co.rows, problems: co.problems, joinedCount: co.joinedCount });
        if (then && !co.problems.length) setStage(then);
      } catch (e) {
        setCheckErr(errorDetail(e));
      } finally {
        setChecking(false);
      }
    },
    [view],
  );

  // Restore a draft that was past the list step (reload during the approve): check the list again, then go back.
  const restored = useRef(false);
  useEffect(() => {
    const d = draft0.current;
    if (restored.current || !view || !d || !isFund) return;
    restored.current = true;
    if (d.stage !== "list" && d.text) checkList(d.text, d.stage);
  }, [view, isFund, checkList]);

  const listOk = !!check && check.text === text && check.problems.length === 0 && !!check.parsed.root && !!view && check.forId === view.id + 1n;
  const publish = listOk && check?.parsed.root ? publishCheck(check.forId, check.parsed.root) : null;
  const budget = parseBudget(budgetInput);
  const deadline = parseDeadline(deadlineInput, now);
  const budgetProblem =
    budget.ok && wf && budget.value > wf.usdcBalance ? "This wallet holds less test USDC than that. Mint test USDC (testnet only) or add less." : null;
  const settingsOk = validCap(cap ?? 0) && deadline.ok && budget.ok && !budgetProblem;
  const needsApprove = budget.ok && budget.value > 0n && (!wf || wf.allowance !== budget.value);

  const resetForm = () => {
    setText("");
    setCap(null);
    setDeadlineInput("");
    setBudgetInput("0");
    setStage("list");
    setAck(false);
    setCheck(null);
    setPreParse(null);
    writeDraft(null);
    draft0.current = null;
  };

  // ------------------------------------------------------------------ pending fund tx (browser-wide lock)
  const [pending, setPendingState] = useState<PendingFund | null>(null);
  const pendingRef = useRef<PendingFund | null>(null);
  const setPending = (p: PendingFund | null) => {
    pendingRef.current = p;
    setPendingState(p);
  };
  const [pendingNote, setPendingNote] = useState<string | null>(null);
  const [kick, setKick] = useState(0);
  useEffect(() => {
    setPending(loadFundPending(browserStorage(), EXITFAIR_ADDRESS));
  }, []);
  /**
   * The lock is browser-wide (localStorage): a fund tx sent from another tab is picked up here and shown as pending
   * (its hash, its receipt, then the next step). Returns true when there is a pending tx (ours or adopted).
   */
  const adoptPending = useCallback((): boolean => {
    if (pendingRef.current) return true;
    const rec = loadFundPending(browserStorage(), EXITFAIR_ADDRESS);
    if (!rec) return false;
    setPendingNote(null);
    setPending(rec);
    return true;
  }, []);
  useEffect(() => {
    const key = fundPendingKey(EXITFAIR_ADDRESS);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === key) adoptPending();
    };
    window.addEventListener("storage", onStorage);
    // Also on the screen's refresh (a storage event can be missed, e.g. while the tab was frozen).
    const t = active ? setInterval(adoptPending, e2eHooks()?.fundRefreshMs ?? FUND_REFRESH_MS) : undefined;
    if (active) adoptPending();
    return () => {
      window.removeEventListener("storage", onStorage);
      if (t) clearInterval(t);
    };
  }, [adoptPending, active]);
  const [sending, setSending] = useState<Sending | null>(null);
  const updatingRef = useRef(false);
  const sendLock = useRef(false);
  const [lastTx, setLastTx] = useState<{ hash: Hex; action: FundAction } | null>(null);

  /** Has the step of this record happened on chain (by this tx, a replacement or anyone)? Throws on a failed read. */
  const isDone = useCallback(async (rec: PendingFund): Promise<boolean> => {
    if (rec.action === "approve" || rec.action === "mint") {
      const v = await readFundView();
      const w = await readFundWallet(rec.wallet as Address, v.usdc);
      return rec.action === "approve" ? w.allowance === BigInt(rec.target ?? "-1") : w.usdcBalance >= BigInt(rec.target ?? "0");
    }
    const v = await readFundView();
    return roundStepDone(rec.action as FundAction, { roundId: BigInt(rec.roundId), cursor: rec.cursor ? BigInt(rec.cursor) : undefined }, v);
  }, []);

  // ------------------------------------------------------------------ "Updating the round" (lib/fund-refresh.ts)
  // After a confirmation the round read is stale: the step is hidden until a read started after it has landed.
  const [refresh, dispatchRefresh] = useReducer(refreshReducer, IDLE);
  const attemptSeq = useRef(0);
  /** A fresh read: the round view (a new loader read; older ones can no longer write) and the wallet facts. */
  const freshRead = useCallback(() => {
    const attempt = ++attemptSeq.current;
    dispatchRefresh({ type: "started", attempt, at: Date.now() });
    const id = loader.current?.reload("manual");
    const viewOk = id == null ? Promise.resolve(false) : new Promise<boolean>((r) => viewWaiters.current.set(id, r));
    Promise.all([viewOk, refreshWallet()]).then(([a, b]) => dispatchRefresh({ type: a && b ? "landed" : "failed", attempt }));
  }, [refreshWallet]);
  const updating = isUpdating(refresh);
  updatingRef.current = updating;
  useEffect(() => {
    if (updating) dispatchRefresh({ type: "tick", at: Date.now(), slowMs: e2eHooks()?.fundUpdateSlowMs ?? UPDATE_SLOW_MS });
  }, [now, updating]);
  // A wallet switch starts over (the new session reads everything itself).
  const [refreshSession, setRefreshSession] = useState(wallet.session);
  if (refreshSession !== wallet.session) {
    setRefreshSession(wallet.session);
    dispatchRefresh({ type: "reset" });
  }

  /** Latest reload functions for the receipt watcher (it can start before the round view has loaded). */
  const after = useRef({ reloadView, refreshWallet, freshRead });
  after.current = { reloadView, refreshWallet, freshRead };
  const pendingHash = pending?.hash;
  useEffect(() => {
    const rec = pendingRef.current;
    if (!rec || rec.hash !== pendingHash) return;
    const ac = new AbortController();
    const hooks = e2eHooks();
    const storage = browserStorage();
    watchPendingTx(
      rec,
      { ...pendingWatchDeps(wallet.getProvider()), isDone: () => isDone(rec) },
      { pollMs: hooks?.receiptPollMs, timeoutMs: hooks?.receiptTimeoutMs, signal: ac.signal },
      {
        onTimeout: () => !ac.signal.aborted && setPendingNote((n) => n ?? "timeout"),
        onRpcError: (e) => !ac.signal.aborted && setPendingNote(errorDetail(e)),
        onNonce: (nonce) => {
          const cur = loadFundPending(storage, EXITFAIR_ADDRESS);
          if (cur && cur.hash === rec.hash) saveFundPending(storage, EXITFAIR_ADDRESS, { ...cur, nonce });
        },
      },
    ).then(async (r) => {
      if (r.outcome === "aborted" || ac.signal.aborted) return;
      clearFundPending(storage, EXITFAIR_ADDRESS, rec.hash); // the chain answered: the lock is released
      let done = r.outcome === "success" || r.outcome === "replaced-done";
      if (!done && r.outcome === "reverted") done = await isDone(rec).catch(() => false); // someone else did it first
      if (ac.signal.aborted) return;
      setPending(null);
      setPendingNote(null);
      if (done) {
        // The step on screen is stale now: "Updating the round" until a read started from here on has landed.
        dispatchRefresh({ type: "confirmed", at: Date.now() });
        after.current.freshRead();
      }
      if (r.outcome === "success") {
        setLastTx({ hash: rec.hash, action: rec.action as FundAction });
        setNotice({ kind: "confirmed", text: `${ACTION_WORDS[rec.action as FundAction]} confirmed.` });
        if (rec.action === "open") resetForm();
      } else if (done) {
        setNotice({ kind: "moved", text: STEP_DONE_TEXT });
        if (rec.action === "open") resetForm();
      } else if (r.outcome === "reverted") {
        setError({ kind: "tx-failed", detail: `reverted in block ${r.receipt?.blockNumber}`, txHash: rec.hash });
      } else {
        setError({ kind: "tx-dropped", detail: `no receipt for ${rec.hash}; the nonce moved past it and the step has not happened` });
      }
      if (!done) {
        after.current.reloadView();
        after.current.refreshWallet();
      }
    });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingHash, kick]);

  // ------------------------------------------------------------------ run one action
  const run = useCallback(
    async (action: FundAction) => {
      const eth = wallet.getProvider();
      const t = wallet.token();
      if (!eth || !account) return;
      if (sendLock.current) return; // locked: no double send
      if (adoptPending()) return; // a fund tx is pending (maybe sent from another tab): show it, never send a second one
      if (updatingRef.current) return; // the round on screen is stale until the fresh read lands
      sendLock.current = true;
      const live = () => wallet.isLive(t);
      setError(null);
      setNotice(null);
      let phase: "send" | "publish" = "send";
      /** True once the wallet was asked to sign: from then on a failure may still have sent the transaction. */
      let asked = false;
      let fresh: FundView | null = null;
      let snap: Partial<PendingFund> = {};
      let hash: Hex;
      try {
        setSending({ action, phase: "checking" });
        // 1. Read the state again.
        fresh = await readFundView();
        if (!live()) return;
        const ns = nextStep(fresh, Math.floor(Date.now() / 1000));
        const roundAction = action !== "approve" && action !== "mint";
        if (roundAction && STEP_ACTION[ns.key] !== action) {
          reloadView();
          setNotice({ kind: "moved", text: STEP_DONE_TEXT });
          return;
        }
        let call;
        if (action === "approve" || action === "mint") {
          const w = await readFundWallet(account, fresh.usdc);
          if (!live()) return;
          setWf(w);
          if (action === "approve") {
            if (!budget.ok || budget.value === 0n) return;
            if (w.allowance === budget.value) return; // already exactly enough: nothing to send
            call = fundCall("approve", { usdc: fresh.usdc, amount: budget.value });
            snap = { target: budget.value.toString() };
          } else {
            call = fundCall("mint", { usdc: fresh.usdc, account, amount: MINT_AMOUNT });
            snap = { target: (w.usdcBalance + MINT_AMOUNT).toString() };
          }
        } else if (action === "open") {
          if (account.toLowerCase() !== fresh.fund.toLowerCase()) throw new FundFlowError("not-fund");
          if (ns.key !== "open" || !check?.parsed.root || check.forId !== ns.nextId) {
            reloadView();
            setNotice({ kind: "moved", text: "The round changed since the list was checked. Check the list again." });
            setStage("list");
            return;
          }
          if (publishCheck(ns.nextId, check.parsed.root).status !== "ok") return; // blocked in the UI too
          if (!validCap(cap ?? 0) || !budget.ok) return;
          // Checked again with the time now: a draft can have become too soon (< 10 min) or too late (> 7 days).
          const dl = parseDeadline(deadlineInput, Date.now());
          if (!dl.ok) {
            setError({ kind: dl.code === "too-late" ? "deadline-too-late" : "deadline-too-soon", detail: dl.text });
            return;
          }
          if (budget.value > 0n) {
            const w = await readFundWallet(account, fresh.usdc);
            if (!live()) return;
            setWf(w);
            if (w.allowance !== budget.value || w.usdcBalance < budget.value) throw new FundFlowError("usdc-short", `allowance ${w.allowance}, balance ${w.usdcBalance}, budget ${budget.value}`);
          }
          call = fundCall("open", { open: { root: check.parsed.root, cap: cap!, deadline: dl.value, budget: budget.value } });
          snap = { roundId: ns.nextId.toString(), root: check.parsed.root };
        } else if (action === "publish") {
          phase = "publish";
          setSending({ action, phase: "decrypting" });
          const { cleartext, proof } = await publicDecryptWinner(eth, account, fresh.winnerHandle);
          if (!live()) return;
          phase = "send";
          call = fundCall("publish", { cleartext, proof });
        } else {
          if (action === "payout" && fresh.paused) throw new FundFlowError("token-paused");
          if (action === "payout" && fresh.blocked) throw new FundFlowError("contract-blocked");
          call = fundCall(action, {});
          if (action === "payout") snap = { cursor: fresh.settleCursor.toString() };
          if (action === "prepare") snap = { cursor: fresh.rebuildCursor.toString() };
        }
        // 2. Dry run + gas + tBNB check, then the wallet.
        hash = await sendFundTx(eth, account, call, (p) => {
          if (p === "wallet") asked = true;
          if (live()) setSending({ action, phase: p });
        });
      } catch (e) {
        if (!live()) return;
        let kind = classifyFundError(e, phase);
        // The wallet was asked and failed without a refusal: it may have sent the transaction anyway.
        if (asked && kind !== "rejected" && kind !== "wrong-network") kind = "send-unknown";
        if (kind === "step-moved") {
          reloadView();
          setNotice({ kind: "moved", text: STEP_DONE_TEXT });
          return;
        }
        if (action === "approve" && kind === "unknown" && wf && wf.allowance > 0n) {
          // Some tokens refuse changing a non-zero allowance: the user can approve $0 first (never unlimited).
          setError({ kind: "unknown", detail: `${errorDetail(e)} (this token may need the allowance set to $0 first)`, action });
          return;
        }
        setError({ kind, detail: errorDetail(e), action });
        return;
      } finally {
        sendLock.current = false;
        setSending((s) => (s?.action === action ? null : s));
      }
      // A transaction exists from here on: store it before anything else (even if the wallet changed meanwhile).
      const rec: PendingFund = {
        hash,
        roundId: (snap.roundId ?? fresh!.id.toString()) as string,
        wallet: account.toLowerCase(),
        sentAt: Date.now(),
        action,
        ...(snap.cursor ? { cursor: snap.cursor } : {}),
        ...(snap.target ? { target: snap.target } : {}),
        ...(snap.root ? { root: snap.root } : {}),
      };
      saveFundPending(browserStorage(), EXITFAIR_ADDRESS, rec);
      setPendingNote(null);
      setPending(rec);
    },
    [account, wallet, budget, check, cap, deadlineInput, wf, reloadView, adoptPending],
  );

  // ------------------------------------------------------------------ standing blockers (no action error)
  const blocker: FundError | null = useMemo(() => {
    if (wallet.hasWallet === false && account === null) return null; // read-only view, no error
    if (!account) return null;
    if (!wallet.rightChain && wallet.chainId !== null) return { kind: "wrong-network" };
    if (!view || !step) return null;
    if (step.key === "open" && !isFund) return { kind: "not-fund" };
    if (step.key === "payout" && view.paused) return { kind: "token-paused" };
    if (step.key === "payout" && view.blocked) return { kind: "contract-blocked" };
    return null;
  }, [wallet.hasWallet, wallet.rightChain, wallet.chainId, account, view, step, isFund]);

  const deadlineText = view ? localTimeText(view.deadline) : undefined;

  return {
    wallet,
    view,
    viewError: vs.error,
    viewLoading: vs.loading,
    viewSlow: vs.slow,
    reloadView,
    nowSec,
    step,
    isFund,
    wf,
    wfErr,
    refreshWallet,
    // form
    text,
    setText: (v: string) => {
      setText(v);
      setPreParse(null);
    },
    checkList: () => checkList(text),
    checking,
    checkErr,
    preParse,
    check,
    listOk,
    publish,
    stage,
    setStage,
    cap,
    setCap,
    deadlineInput,
    setDeadlineInput,
    deadline,
    budgetInput,
    setBudgetInput,
    budget,
    budgetProblem,
    settingsOk,
    needsApprove,
    ack,
    setAck,
    minDeadlineSec: nowSec + MIN_DEADLINE_LEAD_SEC,
    maxDeadlineSec: nowSec + MAX_DEADLINE_LEAD_SEC,
    now,
    // tx
    run,
    sending,
    pending,
    pendingNote,
    recheckPending: () => setKick((n) => n + 1),
    /** "Updating the round": the step and its button are hidden until a fresh read lands. */
    updating,
    /** The fresh read is slow or failed: offer "Check again". */
    canCheckAgain: canCheckAgain(refresh),
    /** Which parts of the screen show (while updating: no "Next:" line, no old step, only the updating state). */
    parts: fundScreenParts(refresh),
    checkAgain: freshRead,
    lastTx,
    error: error ?? (pending && pendingNote ? { kind: "tx-unconfirmed" as const, txHash: pending.hash, detail: pendingNote === "timeout" ? undefined : pendingNote } : null),
    blocker,
    clearError: () => setError(null),
    notice,
    clearNotice: () => setNotice(null),
    deadlineText,
  };
}

export type FundFlow = ReturnType<typeof useFundFlow>;
