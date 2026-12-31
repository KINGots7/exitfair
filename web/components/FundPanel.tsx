"use client";
// Fund screen (#fund, linked from the footer). Without a wallet: read-only round state + the next step. With a wallet:
// only the next valid step can be run. Opening a round is for the fund wallet only. Never shows or guesses the
// leftover budget, who exited or how much was sold.
import { useEffect, useRef, useState } from "react";
import { formatEther } from "viem";
import { EXPLORER, MIN_PARTICIPANTS } from "@/lib/config";
import { formatClaim, formatUsdc, priceLabel, short } from "@/lib/format";
import { liveStatus, countdown } from "@/lib/live-round";
import { durationText, listFile, localTimeText, MINT_AMOUNT, REBUILD_BATCH, SETTLE_BATCH, type NextStep } from "@/lib/fund";
import { fundErrorView, type FundErrorView } from "@/lib/fund-errors";
import { CHECK_AGAIN_TEXT, UPDATING_TEXT } from "@/lib/fund-refresh";
import { useFundFlow } from "@/hooks/useFundFlow";
import type { Wallet } from "@/hooks/useWallet";
import type { CapsuleState } from "@/hooks/useJoinFlow";
import CapsuleStage from "./CapsuleStage";
import ErrorBox from "./ErrorBox";
import { INTENT_MS, isIntentTarget, reveal, revealStep } from "@/lib/scroll";

/** The heading of the step shown: focused and brought to the top when the step changes (lib/scroll.ts). */
const SH = { "data-step-heading": "", tabIndex: -1 } as const;

const CAPS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

function Row({ k, children, testId, value }: { k: string; children: React.ReactNode; testId?: string; value?: string }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd data-testid={testId} data-value={value}>
        {children}
      </dd>
    </div>
  );
}

/** One line about what happens next, in words (also shown without a wallet). */
function nextText(s: NextStep, deadline: string | undefined): string {
  switch (s.key) {
    case "open":
      return `Next: the fund opens Round ${s.nextId}. Only the fund wallet can do it.`;
    case "wait":
      return `Next: close the round after joining ends (${deadline}). Any wallet can do it.`;
    case "close":
      return s.cancels
        ? `Next: close the round. Only ${s.count} ${s.count === 1 ? "person has" : "people have"} joined (at least ${MIN_PARTICIPANTS} are needed), so closing cancels it. Any wallet can do it.`
        : "Next: close the round. Any wallet can do it.";
    case "publish":
      return "Next: publish the price. Any wallet can do it.";
    case "payout":
      return `Next: pay out. ${s.done} of ${s.total} people processed. Any wallet can do it.`;
    case "prepare":
      return `Next: prepare the next round. ${s.done} of ${s.total} people prepared. Any wallet can do it.`;
    default:
      return "The contract reported a state this page does not know.";
  }
}

export default function FundPanel({ active, wallet }: { active: boolean; wallet: Wallet }) {
  const f = useFundFlow(wallet, active);
  const { view, step } = f;
  const [copied, setCopied] = useState(false);
  const st = view ? liveStatus(view, f.nowSec) : null;
  const roundId = view?.id.toString();
  const nextId = view ? (view.id + 1n).toString() : "";
  const locked = !!f.pending || !!f.sending || f.updating;

  // ------------------------------------------------------------------ error box
  const raw = f.error ?? f.blocker;
  const errView: FundErrorView | null = raw
    ? fundErrorView(raw.kind, { fund: view?.fund, deadlineText: f.deadlineText, detail: raw.detail, txHash: raw.txHash, chainId: wallet.chainId, roundId })
    : null;
  const onErrorAction = () => {
    if (!errView) return;
    switch (errView.action) {
      case "reload":
        window.location.reload();
        return;
      case "switch-network":
        f.clearError();
        wallet.switchChain();
        return;
      case "edit-settings":
        f.clearError();
        f.setStage("settings");
        return;
      case "retry":
        f.clearError();
        // Ask for the same action again (approve, mint, open or a round step): the wallet is asked again.
        if (raw?.action) {
          f.run(raw.action);
          return;
        }
        if (step && step.key !== "open" && step.key !== "wait" && step.key !== "unknown") f.run(step.key === "close" ? "close" : step.key === "publish" ? "publish" : step.key === "payout" ? "payout" : "prepare");
        return;
      default:
        if (raw?.kind === "tx-unconfirmed") {
          f.recheckPending();
          return;
        }
        f.clearError();
        f.reloadView();
        f.refreshWallet();
        wallet.refreshAccount();
    }
  };

  // ------------------------------------------------------------------ capsule (the round's sealed price)
  const pricePublic = !!view && (view.state === 3 || view.state === 4) && view.winningBucket > 0;
  // The Open form is for the NEXT round: the latest round's cap, budget and price are then the last round's.
  const openForm = !!wallet.account && !!view && step?.key === "open" && f.isFund && !f.pending && !f.updating;
  const capsule: CapsuleState = !view || view.id === 0n ? "empty" : pricePublic ? "open" : view.state === 1 || view.state === 2 ? "joined" : "sealed";
  const caption = !view
    ? "Reading the round"
    : f.sending?.phase === "decrypting"
      ? "Asking Zama for the price"
      : f.sending?.phase === "wallet"
        ? "Confirm in your wallet"
        : f.pending
          ? "Waiting for the chain"
          : f.updating
            ? "Reading the round"
            : pricePublic
            ? step?.key === "open"
              ? `Last round: ${priceLabel(view.winningBucket)}`
              : `Round price ${priceLabel(view.winningBucket)}`
            : view.state === 2
              ? "Price found, still sealed"
              : view.state === 1
                ? "Sealed prices inside"
                : "Ready for the next round";

  const txHash = f.pending?.hash ?? f.lastTx?.hash;
  const txState = f.sending?.phase ?? (f.pending ? "pending" : f.lastTx ? "confirmed" : "idle");

  const download = f.check?.parsed.root ? listFile(f.check.forId, f.check.parsed.leaves, f.check.parsed.root) : null;

  // ------------------------------------------------------------------ auto-scroll (lib/scroll.ts)
  // Only after something the user started: a button or link pressed in this screen just before, or a transaction,
  // check or send that is running. Never on the refresh, the countdown, the first load or while the screen is hidden.
  const rootRef = useRef<HTMLElement>(null);
  const intent = useRef(0);
  const wantCheck = useRef(false);
  const stepKey =
    wallet.account && view && step
      ? f.pending
        ? `pending:${f.pending.hash}`
        : f.updating
          ? "updating"
          : step.key === "open" && f.isFund
            ? `open:${f.stage}`
            : step.key
      : null;
  const snap = { active, key: stepKey, error: f.error, notice: f.notice, busy: !!f.sending || !!f.pending || f.checking || f.updating };
  const prevSnap = useRef<typeof snap | null>(null);
  useEffect(() => {
    const p = prevSnap.current;
    prevSnap.current = snap;
    const root = rootRef.current;
    if (!root || !active || !p || !p.active) return;
    const q = (sel: string) => root.querySelector<HTMLElement>(sel);
    // "Check the list": the result (People / Total claims), or the first error.
    if (wantCheck.current && !f.checking) {
      wantCheck.current = false;
      reveal(q('[data-testid="fund-list-errors"] li, [data-testid="fund-list-read-error"]'), "nearest") ||
        reveal(q('[data-testid="fund-list-summary"]'), "top");
      return;
    }
    if (!(Date.now() - intent.current < INTENT_MS || p.busy)) return;
    const newError = !!snap.error && snap.error !== p.error;
    const newNotice = !!snap.notice && snap.notice !== p.notice;
    if (snap.key === "updating" && p.key !== "updating") {
      // The transaction confirmed: "Updating the round" (a status, like the other messages) until the fresh read
      // lands; the step that follows it is shown too.
      intent.current = Date.now();
      reveal(q('[data-testid="fund-updating"]'), "nearest", [newNotice ? q('[data-testid="fund-notice"]') : null]);
    } else if (p.key !== null && snap.key !== null && p.key !== snap.key) {
      // Right after our transaction's receipt (or the fresh read after it) the next step is shown.
      intent.current = p.key.startsWith("pending:") || p.key === "updating" ? Date.now() : 0;
      revealStep(q("[data-step-heading]"), [newNotice ? q('[data-testid="fund-notice"]') : null, newError ? q('[data-testid="fund-error"]') : null]);
    } else if (newError) {
      intent.current = 0;
      reveal(q('[data-testid="fund-error"]'), "nearest");
    } else if (newNotice) {
      intent.current = 0;
      reveal(q('[data-testid="fund-notice"]'), "nearest");
    }
  });
  const checkList = () => {
    wantCheck.current = true;
    f.checkList();
  };

  return (
    <section
      ref={rootRef}
      onClickCapture={(e) => {
        if (isIntentTarget(e.target)) intent.current = Date.now();
      }}
      className="jv fund"
      aria-labelledby="fund-h" data-testid="fund-view" data-loaded={view ? "true" : "false"}>
      <div className="in jg">
        <CapsuleStage state={capsule} label={pricePublic ? priceLabel(view!.winningBucket) : null} pulse={0} busy={locked} caption={caption} paused={!active} testId="fund-capsule" ariaPrefix="Round capsule" />
        <div className="jp">
          <h1 id="fund-h" className="fh" data-testid="fund-title">
            Fund
          </h1>
          <p className="rnd" aria-live="polite">
            {view && st ? (
              <>
                Round <span data-testid="fund-round">{roundId}</span> ·{" "}
                <span data-testid="fund-state" data-state={st.key}>
                  {st.label}
                </span>
                {st.price && <span className="rp">{st.price}</span>}
              </>
            ) : f.viewError && !f.viewLoading ? (
              <>
                <span data-testid="fund-state" data-state="error">
                  The round could not be read from the chain.
                </span>
                <span className="act rr">
                  <button type="button" className="plain" data-testid="fund-retry" onClick={f.reloadView}>
                    Try again
                  </button>
                </span>
              </>
            ) : (
              <span data-testid="fund-state" data-state="loading">
                Reading the round from the chain…
              </span>
            )}
          </p>

          {view && step && f.parts.next && (
            <p className="nx" data-testid="fund-next" data-step={step.key}>
              {nextText(step, f.deadlineText)}
            </p>
          )}

          {wallet.account ? (
            <p className="who">
              <span data-testid="fund-wallet" data-address={wallet.account} title={wallet.account}>
                {short(wallet.account)}
              </span>
              {" · "}
              <span data-testid="fund-chain" data-ok={wallet.rightChain ? "true" : "false"}>
                {wallet.chainId === null ? "Network unknown" : wallet.rightChain ? "BSC testnet" : `Wrong network (chain ${wallet.chainId})`}
              </span>
              {view && (
                <>
                  {" · "}
                  <span data-testid="fund-role" data-fund={f.isFund ? "true" : "false"}>
                    {f.isFund ? "Fund wallet" : "Not the fund wallet"}
                  </span>
                </>
              )}
              {wallet.balance !== null && (
                <>
                  {" · "}
                  <span data-testid="fund-tbnb">{Number(formatEther(wallet.balance)).toFixed(4)} tBNB</span>
                </>
              )}
            </p>
          ) : (
            <div className="pane" data-testid="fund-readonly">
              <p>
                Read-only. Connect a wallet to run the next step. Opening a round needs the fund wallet{view ? ` (${short(view.fund, 6)})` : ""}; any
                wallet can run the other steps.
              </p>
              <div className="act">
                <button type="button" className="go" data-testid="fund-connect" onClick={wallet.connect} disabled={wallet.connecting}>
                  {wallet.connecting ? "Waiting for your wallet" : "Connect wallet"}
                </button>
              </div>
            </div>
          )}

          <div role="alert" aria-live="assertive">
            {errView && <ErrorBox view={errView} onAction={onErrorAction} boxTestId="fund-error" testId="fund-error-action" />}
          </div>
          <div role="status" aria-live="polite">
            {f.notice && (
              <p className="note" data-testid="fund-notice" data-kind={f.notice.kind}>
                {f.notice.text}
              </p>
            )}
          </div>

          {view && step && view.state === 5 && f.parts.roundDetails && (
            <p className="note" data-testid="fund-cancelled">
              Too few people joined Round {roundId} (fewer than {MIN_PARTICIPANTS}), so it was cancelled. No price was set. Every sealed price carries over to
              the next round.
            </p>
          )}

          {wallet.account && view && step && (
            <div
              className="pane"
              key={f.pending ? "pending" : f.updating ? "updating" : step.key}
              data-testid="fund-step"
              data-step={f.pending ? "pending" : f.updating ? "updating" : step.key}
              aria-busy={locked ? "true" : "false"}
            >
              {f.pending ? (
                <PendingPane f={f} />
              ) : f.updating ? (
                <div data-testid="fund-updating" data-problem={f.canCheckAgain ? "true" : "false"}>
                  <p className="st" role="status" data-testid="fund-updating-text">
                    {UPDATING_TEXT}
                  </p>
                  {f.canCheckAgain && (
                    <div className="act">
                      <button type="button" className="plain" data-testid="fund-check-again" onClick={f.checkAgain}>
                        {CHECK_AGAIN_TEXT}
                      </button>
                    </div>
                  )}
                </div>
              ) : step.key === "wait" ? (
                <>
                  <h2 {...SH}>Waiting for the deadline</h2>
                  <p>
                    Joining is open until <b data-testid="fund-deadline">{f.deadlineText}</b>. Then any wallet can close the round.
                  </p>
                  <p className="clock sm" data-testid="fund-countdown" role="timer">
                    {countdown(view.deadline, f.nowSec)}
                  </p>
                  <p>{Number(view.participantCount)} people have joined so far.</p>
                </>
              ) : step.key === "close" ? (
                <>
                  <h2 {...SH}>Close Round {roundId}</h2>
                  <p>
                    Joining closed {localTimeText(view.deadline)}. {step.count} {step.count === 1 ? "person" : "people"} joined.
                  </p>
                  {step.cancels && (
                    <p className="note" data-testid="fund-cancel-warning">
                      Only {step.count} {step.count === 1 ? "person has" : "people have"} joined. At least {MIN_PARTICIPANTS} are needed, so closing cancels Round{" "}
                      {roundId}. Every sealed price carries over to the next round.
                    </p>
                  )}
                  <div className="act">
                    <button type="button" className="go" data-testid="fund-close-button" disabled={locked || !!f.blocker} onClick={() => f.run("close")}>
                      {sendLabel(f.sending?.action === "close" ? f.sending.phase : null, `Close Round ${roundId}`)}
                    </button>
                  </div>
                </>
              ) : step.key === "publish" ? (
                <>
                  <h2 {...SH}>Publish the price</h2>
                  <p>
                    The contract has worked out the price without opening any capsule. This gets the public decryption and its proof from Zama, then publishes
                    it on chain. Nobody can type a price: the contract checks Zama&apos;s proof.
                  </p>
                  <div className="act">
                    <button type="button" className="go" data-testid="fund-publish-button" disabled={locked || !!f.blocker} onClick={() => f.run("publish")}>
                      {sendLabel(f.sending?.action === "publish" ? f.sending.phase : null, "Publish the price")}
                    </button>
                  </div>
                </>
              ) : step.key === "payout" ? (
                <>
                  <h2 {...SH}>Pay out</h2>
                  <Progress done={step.done} total={step.total} word="processed" />
                  <p data-testid="fund-payout-text">
                    Each transaction processes up to {SETTLE_BATCH} people. Every wallet that isn&apos;t blocked gets the same kind of transfer, so the transfers
                    alone don&apos;t show who exited.
                  </p>
                  <div className="act">
                    <button type="button" className="go" data-testid="fund-payout-button" disabled={locked || !!f.blocker} onClick={() => f.run("payout")}>
                      {sendLabel(f.sending?.action === "payout" ? f.sending.phase : null, `Pay out the next ${Math.min(SETTLE_BATCH, step.total - step.done)}`)}
                    </button>
                  </div>
                </>
              ) : step.key === "prepare" ? (
                <>
                  <h2 {...SH}>Prepare next round</h2>
                  <Progress done={step.done} total={step.total} word={`prepared for Round ${nextId}`} />
                  <p>Each transaction carries up to {REBUILD_BATCH} people into the next round.</p>
                  <div className="act">
                    <button type="button" className="go" data-testid="fund-prepare-button" disabled={locked || !!f.blocker} onClick={() => f.run("prepare")}>
                      {sendLabel(f.sending?.action === "prepare" ? f.sending.phase : null, `Prepare the next ${Math.min(REBUILD_BATCH, step.total - step.done)}`)}
                    </button>
                  </div>
                </>
              ) : step.key === "open" ? (
                f.isFund ? (
                  <OpenForm f={f} checkList={checkList} nextId={nextId} download={download} copied={copied} setCopied={setCopied} />
                ) : (
                  <>
                    <h2 {...SH}>Waiting for the fund</h2>
                    <p>{view.id === 0n ? "No round has been opened yet." : `Round ${roundId} is done.`} Only the fund wallet can open Round {nextId}.</p>
                  </>
                )
              ) : (
                <p>The contract reported a state this page does not know.</p>
              )}
            </div>
          )}

          {wallet.account && (
            <div className="st" data-testid="fund-tx-status" data-state={txState} aria-live="polite">
              {txState === "checking" && "Reading the round again before your wallet is asked."}
              {txState === "decrypting" && "Asking Zama for the public decryption and its proof…"}
              {txState === "simulating" && "Checking the transaction before your wallet is asked."}
              {txState === "wallet" && "Waiting for you to confirm in your wallet."}
              {txState === "pending" && "Sent. Waiting for the receipt."}
              {txHash && (
                <a data-testid="fund-tx-link" className="plain lnk" href={`${EXPLORER}/tx/${txHash}`} target="_blank" rel="noreferrer">
                  See the transaction {short(txHash, 6)} on BscScan
                </a>
              )}
            </div>
          )}

          {view && f.parts.roundDetails && (
            <dl className="facts" data-testid="fund-facts">
              <Row k="Fund wallet" testId="fund-address" value={view.fund}>
                <code>{short(view.fund, 6)}</code>
              </Row>
              <Row k="People joined (all rounds)" testId="fund-count">
                {Number(view.participantCount)}
              </Row>
              {view.id > 0n && !openForm && (
                <>
                  <Row k="Price cap">{priceLabel(view.priceCapBucket)} per $1</Row>
                  <Row k="Budget added this round" testId="fund-added">
                    {formatUsdc(view.addedBudget)}
                  </Row>
                </>
              )}
            </dl>
          )}
          <p className="sdk">Sales volume, the leftover budget and who exited stay private. This screen never shows them.</p>
        </div>
      </div>
    </section>
  );
}

function sendLabel(phase: string | null, idle: string) {
  if (phase === "checking" || phase === "simulating") return "Checking the round";
  if (phase === "decrypting") return "Asking Zama";
  if (phase === "wallet") return "Confirm in your wallet";
  return idle;
}

function Progress({ done, total, word }: { done: number; total: number; word: string }) {
  return (
    <div data-testid="fund-progress" data-done={done} data-total={total}>
      <div
        className="prog l"
        role="progressbar"
        aria-label={`People ${word}`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={`${done} of ${total} people ${word}`}
      >
        <i style={{ width: `${total ? (100 * done) / total : 0}%` }} />
      </div>
      <p>
        {done} of {total} people {word}
      </p>
    </div>
  );
}

const ACTION_SENT: Record<string, string> = {
  approve: "Your approval was sent",
  mint: "Your test USDC mint was sent",
  open: "Opening the round was sent",
  close: "Closing the round was sent",
  publish: "Publishing the price was sent",
  payout: "A payout batch was sent",
  prepare: "A preparing batch was sent",
};

function PendingPane({ f }: { f: ReturnType<typeof useFundFlow> }) {
  const p = f.pending!;
  return (
    <div data-testid="fund-pending" data-action={p.action} data-hash={p.hash}>
      <h2 {...SH}>{ACTION_SENT[p.action] ?? "A transaction was sent"}</h2>
      <p>
        BSC testnet has not confirmed it yet. This step stays locked until it does, so it can&apos;t be sent twice. You can close this page: it picks the
        transaction up again when you come back.
      </p>
      <p className="st">
        Sent by {short(p.wallet, 6)}. {f.pendingNote ? "Sent, not confirmed yet." : "Waiting for the receipt."}
      </p>
    </div>
  );
}

function OpenForm({
  f,
  checkList,
  nextId,
  download,
  copied,
  setCopied,
}: {
  f: ReturnType<typeof useFundFlow>;
  checkList: () => void;
  nextId: string;
  download: { name: string; text: string } | null;
  copied: boolean;
  setCopied: (b: boolean) => void;
}) {
  const locked = !!f.pending || !!f.sending || f.updating;
  const c = f.check;
  const budgetUnits = f.budget.ok ? f.budget.value : 0n;
  const problems = f.preParse?.problems.length ? f.preParse.problems : c && c.text === f.text ? c.problems : [];
  return (
    <div data-testid="fund-open" data-stage={f.stage}>
      <h2 {...(f.stage === "list" ? SH : {})}>Open Round {nextId}</h2>
      {f.stage === "list" && (
        <>
          <label className="fl" htmlFor="fund-list">
            <b>1. The list</b>
            <span>One person per line: address, claim in $ (up to 4 decimals). Example: 0x4692…3E1d, 1500</span>
          </label>
          <textarea
            id="fund-list"
            className="ta"
            data-testid="fund-list-input"
            rows={6}
            spellCheck={false}
            autoComplete="off"
            value={f.text}
            onChange={(e) => f.setText(e.target.value)}
            placeholder={"0x…, 1500\n0x…, 250.5"}
          />
          <div className="act">
            <button type="button" className="go" data-testid="fund-list-check" disabled={f.checking || !f.text.trim()} onClick={checkList}>
              {f.checking ? "Checking the list" : "Check the list"}
            </button>
          </div>
          {problems.length > 0 && (
            <ul className="probs" data-testid="fund-list-errors">
              {problems.map((p) => (
                <li key={`${p.line}-${p.text}`} data-line={p.line}>
                  {p.text}
                </li>
              ))}
            </ul>
          )}
          {f.checkErr && (
            <p className="note" data-testid="fund-list-read-error">
              Could not check who already joined ({f.checkErr}). Try again.
            </p>
          )}
          {c && c.text === f.text && (
            <>
              <dl data-testid="fund-list-summary">
                <Row k="People" testId="fund-list-count">
                  {c.parsed.leaves.length}
                </Row>
                <Row k="Total claims" testId="fund-list-total" value={c.parsed.total.toString()}>
                  {formatClaim(c.parsed.total)}
                </Row>
                <Row k="List root" testId="fund-list-root" value={c.parsed.root ?? ""}>
                  <code className="root">{c.parsed.root}</code>
                </Row>
                <Row k="Already joined" testId="fund-list-joined">
                  {c.joinedCount}
                </Row>
              </dl>
              <ol className="plist" data-testid="fund-list-people">
                {c.rows.map((r) => (
                  <li key={r.address} data-testid="fund-person" data-joined={r.joined ? "true" : "false"} data-address={r.address}>
                    <code>{r.address}</code>
                    <span>
                      {formatClaim(r.claim)} ·{" "}
                      {r.joined
                        ? r.original !== null
                          ? `Already joined: carries over. Joined with a ${formatClaim(r.original)} claim. What's left is private.`
                          : "Already joined: carries over. Their claim isn't in this app's stored lists, so it's not checked here."
                        : "New"}
                    </span>
                  </li>
                ))}
              </ol>
              {f.listOk && f.publish && (
                <div className="pub" data-testid="fund-publish" data-status={f.publish.status}>
                  {f.publish.status === "ok" ? (
                    <p>Published: this app already stores this list for Round {nextId}, with the same root.</p>
                  ) : (
                    <>
                      <p>
                        <b>Publish the list first.</b>{" "}
                        {f.publish.status === "missing"
                          ? `This app does not store a list for Round ${nextId} yet.`
                          : `This app stores a different Round ${nextId} list (root ${short(f.publish.storedRoot, 6)}).`}{" "}
                        Opening is blocked so that everyone can check their spot. Add this file to web/lib/round-leaves.ts, deploy the app, then come back.
                      </p>
                      {download && (
                        <div className="act">
                          <a
                            className="plain lnk"
                            data-testid="fund-list-download"
                            download={download.name}
                            href={`data:text/plain;charset=utf-8,${encodeURIComponent(download.text)}`}
                          >
                            Download {download.name}
                          </a>
                          <button
                            type="button"
                            className="plain"
                            data-testid="fund-list-copy"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(download.text);
                                setCopied(true);
                              } catch {
                                setCopied(false);
                              }
                            }}
                          >
                            {copied ? "Copied" : "Copy it"}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
              <div className="act">
                <button type="button" className="go" data-testid="fund-list-next" disabled={!f.listOk || f.publish?.status !== "ok"} onClick={() => f.setStage("settings")}>
                  Next: settings
                </button>
              </div>
            </>
          )}
        </>
      )}

      {f.stage === "settings" && (
        <div data-testid="fund-settings">
          <fieldset className="rungs" data-testid="fund-cap">
            <legend className="fl" {...SH}>
              <b>2. Price cap</b>
              <span>The most the fund will pay per $1 of claim.</span>
            </legend>
            {CAPS.map((b) => (
              <label key={b}>
                <input type="radio" name="fund-cap" value={b} data-testid={`fund-cap-option-${b}`} checked={f.cap === b} onChange={() => f.setCap(b)} />
                <span>{priceLabel(b)}</span>
              </label>
            ))}
          </fieldset>
          <label className="fl" htmlFor="fund-deadline">
            <b>3. Deadline</b>
            <span>Your local time. At least 10 minutes and at most 7 days from now.</span>
          </label>
          <input
            id="fund-deadline"
            className="tx dt"
            type="datetime-local"
            data-testid="fund-deadline-input"
            value={f.deadlineInput}
            min={toMin(f.minDeadlineSec)}
            max={toMin(f.maxDeadlineSec)}
            onChange={(e) => f.setDeadlineInput(e.target.value)}
          />
          <p className="st" data-testid={f.deadline.ok ? "fund-deadline-local" : "fund-deadline-error"}>
            {f.deadline.ok ? `Joining closes ${localTimeText(f.deadline.value)} (your local time).` : f.deadlineInput ? f.deadline.text : "Pick a date and time."}
          </p>
          <label className="fl" htmlFor="fund-budget">
            <b>4. Budget to add (test USDC)</b>
            <span>$0 is allowed: the budget left from earlier rounds stays in the contract.</span>
          </label>
          <input
            id="fund-budget"
            className="tx"
            inputMode="decimal"
            autoComplete="off"
            data-testid="fund-budget-input"
            value={f.budgetInput}
            onChange={(e) => f.setBudgetInput(e.target.value)}
          />
          {(!f.budget.ok || f.budgetProblem) && (
            <p className="st bad" data-testid="fund-budget-error">
              {!f.budget.ok ? f.budget.text : f.budgetProblem}
            </p>
          )}
          <p className="st" data-testid="fund-usdc">
            {f.wf ? `This wallet holds ${formatUsdc(f.wf.usdcBalance)} test USDC. Approved for ExitFair: ${formatUsdc(f.wf.allowance)}.` : f.wfErr ? "Could not read the test USDC balance." : "Reading the test USDC balance…"}
          </p>
          <div className="act">
            <button type="button" className="plain" data-testid="fund-mint-button" disabled={locked} onClick={() => f.run("mint")}>
              {f.sending?.action === "mint" ? sendLabel(f.sending.phase, "") : `Mint ${formatUsdc(MINT_AMOUNT)} test USDC (testnet only)`}
            </button>
          </div>
          <p className="warn" data-testid="fund-warning">
            Money you add can&apos;t be withdrawn, even if it isn&apos;t used.
          </p>
          <div className="act">
            <button type="button" className="plain" data-testid="fund-back" onClick={() => f.setStage("list")}>
              Back
            </button>
            <button type="button" className="go" data-testid="fund-settings-next" disabled={!f.settingsOk} onClick={() => f.setStage("review")}>
              Next: review
            </button>
          </div>
        </div>
      )}

      {f.stage === "review" && c && c.parsed.root && (
        <div data-testid="fund-review">
          <h3 {...SH}>Review</h3>
          <dl>
            <Row k="Round" testId="fund-review-round">
              {nextId}
            </Row>
            <Row k="People" testId="fund-review-people">
              {c.parsed.leaves.length}
            </Row>
            <Row k="Total claims" testId="fund-review-total">
              {formatClaim(c.parsed.total)}
            </Row>
            <Row k="List root" testId="fund-review-root" value={c.parsed.root}>
              <code className="root">{c.parsed.root}</code>
            </Row>
            <Row k="Price cap" testId="fund-review-cap" value={String(f.cap)}>
              {f.cap ? `${priceLabel(f.cap)} per $1` : "Not set"}
            </Row>
            <Row k="Deadline" testId="fund-review-deadline" value={f.deadline.ok ? f.deadline.value.toString() : ""}>
              {f.deadline.ok ? localTimeText(f.deadline.value) : f.deadline.text}
            </Row>
            {f.deadline.ok && (
              <Row k="Open for" testId="fund-review-duration">
                {durationText(Number(f.deadline.value) - f.now / 1000)}
              </Row>
            )}
            <Row k="Budget to add" testId="fund-review-budget" value={budgetUnits.toString()}>
              {formatUsdc(budgetUnits)}
            </Row>
          </dl>
          <p className="warn" data-testid="fund-deadline-warning">
            The deadline can&apos;t be changed, and the round can&apos;t be closed before it.
          </p>
          <p className="warn" data-testid="fund-warning">
            Money you add can&apos;t be withdrawn, even if it isn&apos;t used.
          </p>
          {budgetUnits > 0n && (
            <>
              <label className="ok">
                <input type="checkbox" data-testid="fund-ack" checked={f.ack} onChange={(e) => f.setAck(e.target.checked)} />
                <span className="box" aria-hidden="true" />
                <span>I understand that the {formatUsdc(budgetUnits)} can&apos;t be withdrawn</span>
              </label>
              <p className="st" data-testid="fund-approve-status" data-needed={f.needsApprove ? "true" : "false"}>
                {f.needsApprove
                  ? `First approve exactly ${formatUsdc(budgetUnits)} test USDC for ExitFair (never more).`
                  : `Approved: exactly ${formatUsdc(budgetUnits)} test USDC.`}
              </p>
            </>
          )}
          <div className="act">
            <button type="button" className="plain" data-testid="fund-review-back" disabled={locked} onClick={() => f.setStage("settings")}>
              Back
            </button>
            {f.needsApprove ? (
              <button type="button" className="go" data-testid="fund-approve-button" disabled={locked || !f.ack} onClick={() => f.run("approve")}>
                {f.sending?.action === "approve" ? sendLabel(f.sending.phase, "") : `1. Approve ${formatUsdc(budgetUnits)}`}
              </button>
            ) : (
              budgetUnits > 0n && (
                <span className="st done" data-testid="fund-approve-done">
                  1. Approved {formatUsdc(budgetUnits)} ✓
                </span>
              )
            )}
            <button
              type="button"
              className="go"
              data-testid="fund-open-button"
              disabled={locked || f.needsApprove || (budgetUnits > 0n && !f.ack) || !f.settingsOk || f.publish?.status !== "ok"}
              onClick={() => f.run("open")}
            >
              {f.sending?.action === "open" ? sendLabel(f.sending.phase, "") : `${budgetUnits > 0n ? "2. " : ""}Open Round ${nextId}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const toMin = (sec: number) => {
  const d = new Date(sec * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
