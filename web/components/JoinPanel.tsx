"use client";
import { useEffect, useRef, useState } from "react";
import { EXPLORER } from "@/lib/config";
import { errorView, metamaskDeepLink, type ErrorView } from "@/lib/errors";
import {
  BUCKET_CHOICES,
  coinLabel,
  decryptedMinLabel,
  formatClaim,
  hasRoundPrice,
  lastPayoutLabel,
  minimumPayoutText,
  priceLabel,
  roundPriceText,
  roundStateLabel,
  short,
} from "@/lib/format";
import { formatEther } from "viem";
import { receivedLabel, receivedNote } from "@/lib/payout-round";
import { useJoinFlow } from "@/hooks/useJoinFlow";
import type { Wallet } from "@/hooks/useWallet";
import { liveStatus } from "@/lib/live-round";
import CapsuleStage from "./CapsuleStage";
import ErrorBox from "./ErrorBox";
import { INTENT_MS, isIntentTarget, reveal, revealStep } from "@/lib/scroll";

/** Helper under the encryption timer (no progress bar: the real time is unknown). After ENC_SLOW_S it changes. */
export const ENC_HELP_TEXT = "This can take up to a minute on a phone. Keep this page open.";
export const ENC_SLOW_TEXT = "Still working. Your price has not been sent.";
export const ENC_SLOW_S = 60;

/** Phone: mobile user agent or a narrow viewport. */
const isMobile = () =>
  typeof navigator !== "undefined" &&
  (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (typeof window !== "undefined" && window.matchMedia?.("(max-width: 640px)").matches));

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

function fmtDeadline(ts: bigint) {
  return new Date(Number(ts) * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** `active` = the Join tab is shown. While false the panel is hidden by App (state kept) and the 3D scene is paused. */
export default function JoinPanel({ active = true, wallet: w }: { active?: boolean; wallet: Wallet }) {
  // The Zama SDK loads only once Join has been shown (the home page loads it only after a tap on "Open Cole's payout").
  const [shown, setShown] = useState(active);
  useEffect(() => {
    if (active) setShown(true);
  }, [active]);
  const f = useJoinFlow(w, shown);
  const { wallet, round, eligibility } = f;
  const roundId = round?.id.toString();
  const [copied, setCopied] = useState(false);

  // Elapsed seconds while the real encryption promise is pending (text only; no capsule motion).
  const [, force] = useState(0);
  useEffect(() => {
    if (!f.encrypting) return;
    const t = setInterval(() => force((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [f.encrypting]);

  // ---------------------------------------------------------------- error to show (action error first)
  const raw = f.error ?? wallet.error ?? f.blocker;
  const mobile = raw?.kind === "no-wallet" && isMobile();
  const txHash = raw?.kind === "tx-unconfirmed" ? f.pending?.hash : raw?.kind === "tx-failed" ? f.joinRes?.hash : undefined;
  let view: ErrorView | null = raw
    ? errorView(raw.kind, {
        phase: raw.phase,
        mobile,
        roundId,
        chainId: wallet.chainId,
        detail: raw.detail,
        txHash,
        metamaskUrl: mobile ? metamaskDeepLink(window.location) : undefined,
      })
    : null;
  if (view && view.action === "copy-link" && copied) view = { ...view, actionLabel: "Link copied" };

  const onErrorAction = async () => {
    if (!raw || !view) return;
    switch (view.action) {
      case "reload":
        window.location.reload();
        return;
      case "copy-link":
        try {
          await navigator.clipboard.writeText(window.location.href);
          setCopied(true);
        } catch {
          setCopied(false);
        }
        return;
      case "switch-network":
        f.clearError();
        wallet.switchChain();
        return;
      case "check-again":
        if (raw.kind === "tx-unconfirmed") {
          f.recheckPending(); // polls the receipt now; Join stays locked until the chain answers
          return;
        }
        f.clearError();
        wallet.clearError();
        wallet.refreshAccount();
        f.reloadRound();
        return;
      case "open-capsule":
        f.clearError();
        f.decrypt();
        return;
      case "reseal":
        f.unseal();
        return;
      case "connect":
        wallet.connect();
        return;
      case "retry":
        f.clearError();
        if (raw.phase === "encrypt") f.encrypt();
        else if (raw.phase === "join") f.join();
        else if (raw.phase === "decrypt") f.decrypt();
        else if (raw.phase === "connect") wallet.connect();
        else {
          wallet.refreshAccount();
          f.reloadRound();
        }
        return;
      case "request-spot":
        return; // ships with the keeper backend (Part 4); the button is disabled and says so
    }
  };

  // ---------------------------------------------------------------- which pane
  type Pane = "connect" | "checking" | "intro" | "choose" | "final" | "pending" | "joined" | "opened" | "none";
  let pane: Pane;
  if (!wallet.account) pane = "connect";
  else if (f.hasJoined) pane = f.capsule === "open" ? "opened" : "joined";
  else if (f.pending) pane = "pending";
  else if (wallet.joined === null || eligibility.kind === "loading") pane = raw ? "none" : "checking";
  else if (eligibility.kind === "listed" && (!f.blocker || f.blocker.kind === "no-gas")) pane = f.stage;
  else pane = "none";
  const barStep = { connect: 0, checking: 0, none: 0, intro: 1, choose: 2, final: 3, pending: 3, joined: 4, opened: 5 }[pane];
  const blocked = !!f.blocker;

  // ---------------------------------------------------------------- capsule caption (words, never shade alone)
  const caption = f.pending && !f.hasJoined
    ? "Joining the round"
    : f.encrypting
    ? "Encrypting in this browser"
    : f.joining === "simulating"
      ? "Checking the round"
      : f.joining === "wallet"
        ? "Confirm in your wallet"
        : f.joining === "mining"
          ? "Joining the round"
          : f.decrypting
            ? "Opening your capsule"
            : {
                empty: eligibility.kind === "listed" && !f.hasJoined ? "Reserved for you" : "Your capsule is empty",
                choosing: "Only you can see this price",
                sealed: "Sealed in this browser",
                joined: "Sealed and joined",
                open: "Opened for you only",
              }[f.capsule];
  const coin =
    f.capsule === "open" && f.decrypted ? (f.decrypted.minBucket === null ? null : coinLabel(Number(f.decrypted.minBucket) === 255 ? 0 : Number(f.decrypted.minBucket))) : f.bucket !== null ? coinLabel(f.bucket) : null;

  const listedClaim = eligibility.kind === "listed" ? eligibility.claim : null;
  const encState = f.encrypting ? "running" : f.encryptionValid ? "done" : f.encrypted ? "stale" : "idle";
  const encSecs = f.encStartedAt ? Math.max(0, Math.floor((Date.now() - f.encStartedAt) / 1000)) : 0;
  const joinState = f.joining ?? (f.pending ? "pending" : f.joinRes?.status) ?? "idle";

  // ---------------------------------------------------------------- auto-scroll (lib/scroll.ts)
  // A new step (choose price, sealed, sent, finished...) brings its heading to the top and focuses it; a new error that
  // is off screen is brought into view. Only after something the user started (a button or link pressed here just
  // before, or a connect / seal / join / open that is running). Never on a refresh, the first load or while hidden.
  const rootRef = useRef<HTMLElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const intent = useRef(0);
  const actionError = f.error ?? wallet.error;
  const snap = { active, pane, error: actionError, busy: f.busy || !!f.pending || wallet.connecting };
  const prevSnap = useRef<typeof snap | null>(null);
  useEffect(() => {
    const p = prevSnap.current;
    prevSnap.current = snap;
    if (!active || !p || !p.active) return;
    if (!(Date.now() - intent.current < INTENT_MS || p.busy)) return;
    const newError = !!snap.error && snap.error !== p.error;
    const alert = alertRef.current?.firstElementChild;
    // "checking" only shows for a moment (reading the list after connecting): wait for the step that follows it.
    if (p.pane !== snap.pane && snap.pane !== "none" && snap.pane !== "checking") {
      intent.current = p.pane === "pending" ? Date.now() : 0; // a stale step can show for a moment after the receipt
      revealStep(paneRef.current?.querySelector("h2"), [newError ? alert : null]);
    } else if (newError) {
      intent.current = 0;
      reveal(alert, "nearest");
    }
  });

  const txHashShown = f.pending?.hash ?? f.joinRes?.hash;
  const txLink = txHashShown && (
    <a data-testid="join-tx-link" className="plain lnk" href={`${EXPLORER}/tx/${txHashShown}`} target="_blank" rel="noreferrer">
      See the transaction {short(txHashShown, 6)} on BscScan
    </a>
  );

  return (
    <section
      ref={rootRef}
      className="jv"
      aria-labelledby="join-h"
      onClickCapture={(e) => {
        if (isIntentTarget(e.target)) intent.current = Date.now();
      }}
    >
      <div className="in jg">
        <CapsuleStage state={f.capsule} label={coin} pulse={f.pulse} busy={f.busy} caption={caption} paused={!active} />
        <div className="jp">
          <h1 id="join-h" className="sr">
            Join ExitFair
          </h1>
          <p className="rnd" aria-live="polite">
            {round ? (
              <>
                Round <span data-testid="round-id">{round.id.toString()}</span> ·{" "}
                {round.state === 1 && f.deadlinePassed ? (
                  // Still "Open" on chain, but the deadline passed: nobody can join any more, so don't say "Open".
                  <>
                    <span data-testid="round-state" data-state={round.state} data-deadline-passed="true">
                      Joining closed
                    </span>
                    {" · "}
                    <span data-testid="round-deadline">{fmtDeadline(round.deadline)}</span>
                  </>
                ) : (
                  <>
                    <span data-testid="round-state" data-state={round.state}>
                      {/* Same words as Live round (lib/live-round.ts): a Settled round with a price is "Finished". */}
                      {round.state === 1 ? roundStateLabel(round.state) : liveStatus({ ...round, settleCursor: 0n }, 0).label}
                    </span>
                    {round.state === 1 && (
                      <>
                        {" · Closes "}
                        <span data-testid="round-deadline">{fmtDeadline(round.deadline)}</span>
                      </>
                    )}
                  </>
                )}
                {hasRoundPrice(round.state) && (
                  <span className="rp" data-testid="round-price">
                    {roundPriceText(round.winningBucket)}
                  </span>
                )}
              </>
            ) : f.roundErr && !f.roundLoading ? (
              <>
                <span data-testid="round-state" data-state="error">
                  The round could not be read from the chain.
                </span>
                {view?.kind !== "rpc-down" && (
                  <span className="act rr">
                    <button type="button" className="plain" data-testid="round-retry" onClick={f.reloadRound}>
                      Try again
                    </button>
                  </span>
                )}
              </>
            ) : (
              <>
                <span data-testid="round-state" data-state="loading">
                  Reading the round from the chain…
                </span>
                {f.roundSlow && (
                  <span className="slow" data-testid="round-slow">
                    Still trying. Switching to a backup connection.
                  </span>
                )}
              </>
            )}
          </p>
          <div className="bar" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <i key={i} className={i <= Math.min(barStep, 4) ? "on" : undefined} />
            ))}
          </div>
          <p className="sr">Step {Math.min(barStep + 1, 5)} of 5</p>

          {wallet.account && (
            <p className="who">
              <span data-testid="wallet-address" data-address={wallet.account} title={wallet.account}>
                {short(wallet.account)}
              </span>
              {" · "}
              <span data-testid="chain-status" data-ok={wallet.rightChain ? "true" : "false"}>
                {wallet.chainId === null ? "Network unknown" : wallet.rightChain ? "BSC testnet" : `Wrong network (chain ${wallet.chainId})`}
              </span>
              {" · "}
              <span data-testid="eligibility">
                <span data-state={eligibility.kind}>
                  {f.hasJoined
                    ? "Joined"
                    : {
                        loading: "Checking the list",
                        listed: `On the Round ${roundId ?? ""} list`,
                        "not-listed": `Not on the Round ${roundId ?? ""} list`,
                        "no-list": "List not loaded",
                        "list-mismatch": "List does not match the chain",
                      }[eligibility.kind]}
                </span>
              </span>
            </p>
          )}

          <div role="alert" aria-live="assertive" ref={alertRef}>
            {view && <ErrorBox view={view} onAction={onErrorAction} testId={raw?.phase === "decrypt" && view.action === "retry" ? "decrypt-retry-button" : undefined} />}
          </div>

          <div className="pane" key={pane} ref={paneRef} aria-busy={f.busy ? "true" : "false"}>
            {pane === "connect" && (
              <>
                <h2>Connect the wallet that was hacked</h2>
                <p>ExitFair checks if it is on this round&apos;s list. Connecting costs nothing.</p>
                <div className="act">
                  <button type="button" className="go" data-testid="connect-button" onClick={wallet.connect} disabled={wallet.connecting}>
                    {wallet.connecting ? "Waiting for your wallet" : "Connect wallet"}
                  </button>
                </div>
              </>
            )}

            {pane === "checking" && (
              <>
                <h2>Checking the list</h2>
                <p>Reading this round&apos;s list and your wallet from the chain.</p>
              </>
            )}

            {pane === "intro" && listedClaim !== null && (
              <>
                <h2>You have a spot in Round {roundId}</h2>
                <dl>
                  <Row k="Your claim" value={listedClaim.toString()}>
                    {formatClaim(listedClaim)}
                  </Row>
                  <Row k="Network fee balance">{wallet.balance === null ? "Reading…" : `${Number(formatEther(wallet.balance)).toFixed(4)} test BNB`}</Row>
                </dl>
                <div className="act">
                  <button type="button" className="go" data-testid="choose-button" disabled={blocked} onClick={() => f.setStage("choose")}>
                    Choose my lowest price
                  </button>
                </div>
              </>
            )}

            {pane === "choose" && listedClaim !== null && (
              <>
                <h2>What is the least you would accept?</h2>
                <p>For each $1 of your claim. If the round price is higher, you get the higher price.</p>
                <fieldset className="rungs" data-testid="bucket-select" disabled={f.encrypting}>
                  <legend className="sr">Lowest price per $1</legend>
                  {BUCKET_CHOICES.map((b) => (
                    <label key={b} className={b ? undefined : "nv"}>
                      <input
                        type="radio"
                        name="min-price"
                        value={b}
                        data-testid={`bucket-option-${b}`}
                        checked={f.bucket === b}
                        onChange={() => f.chooseBucket(b)}
                      />
                      <span>{priceLabel(b)}</span>
                    </label>
                  ))}
                </fieldset>
                <p aria-live="polite">{f.bucket === null ? "Pick a price to see what you would receive." : minimumPayoutText(listedClaim, f.bucket)}</p>
                <div className="act">
                  <button
                    type="button"
                    className="go"
                    data-testid="encrypt-button"
                    onClick={f.encrypt}
                    disabled={f.bucket === null || f.encrypting || f.sdkStatus !== "ready" || blocked}
                  >
                    {f.encrypting ? "Encrypting in this browser" : "Seal my price"}
                  </button>
                </div>
                <p className="st" data-testid="encrypt-status" data-state={encState} aria-live="polite">
                  {encState === "running" && `Encrypting in this browser… ${encSecs} s`}
                  {encState === "done" && f.encrypted && `Sealed in this browser in ${(f.encrypted.ms / 1000).toFixed(1)} s.`}
                  {encState === "stale" && "Your price or wallet changed. Seal again."}
                  {encState === "idle" && (f.sdkStatus === "ready" ? "Not sealed yet." : f.sdkStatus === "loading" ? "Getting the encryption tools ready…" : "The encryption tools did not load.")}
                </p>
                {encState === "running" && (
                  <p className="st" data-testid="encrypt-help" data-slow={encSecs >= ENC_SLOW_S ? "true" : "false"} aria-live="polite">
                    {encSecs >= ENC_SLOW_S ? ENC_SLOW_TEXT : ENC_HELP_TEXT}
                  </p>
                )}
              </>
            )}

            {pane === "final" && (
              <>
                <h2>This is final</h2>
                <p>
                  You can join once, and your{" "}
                  {f.bucket ? `${priceLabel(f.bucket)} minimum` : "choice to never exit"} carries into every later round. You can&apos;t change it.
                </p>
                <p className="st" data-testid="encrypt-status" data-state={encState}>
                  {encState === "done" && f.encrypted ? `Sealed in this browser in ${(f.encrypted.ms / 1000).toFixed(1)} s.` : "Not sealed."}
                </p>
                <label className="ok">
                  <input
                    type="checkbox"
                    data-testid="final-checkbox"
                    checked={f.confirmFinal}
                    disabled={!f.encryptionValid || !!f.joining}
                    onChange={(e) => f.setConfirmFinal(e.target.checked)}
                  />
                  <span className="box" aria-hidden="true" />
                  <span>I understand that I can&apos;t change this</span>
                </label>
                <div className="act">
                  <button
                    type="button"
                    className="go"
                    data-testid="join-button"
                    onClick={f.join}
                    disabled={!f.confirmFinal || !f.encryptionValid || !!f.joining || !!f.pending || blocked || eligibility.kind !== "listed"}
                  >
                    {f.joining === "simulating"
                      ? "Checking the round"
                      : f.joining === "wallet"
                        ? "Confirm in your wallet"
                        : f.joining === "mining"
                          ? "Joining the round"
                          : `Join Round ${roundId ?? ""}`}
                  </button>
                  <button type="button" className="plain" data-testid="change-price-button" onClick={f.unseal} disabled={!!f.joining}>
                    Change my price
                  </button>
                </div>
                <div className="st" data-testid="join-status" data-state={joinState} aria-live="polite">
                  {joinState === "idle" && "Not sent."}
                  {joinState === "simulating" && "Checking the round before your wallet is asked."}
                  {joinState === "wallet" && "Waiting for you to confirm in your wallet."}
                  {(joinState === "mining" || joinState === "pending") && "Sent. Waiting for the receipt."}
                  {joinState === "reverted" && "The transaction was reverted."}
                  {txLink}
                </div>
              </>
            )}

            {pane === "pending" && f.pending && (
              <>
                <h2>Your join was sent</h2>
                <p>
                  BSC testnet has not confirmed it yet. Join stays locked until it does, so you can&apos;t join twice. You can close this page: it
                  picks the transaction up again when you come back with this wallet.
                </p>
                <div className="act">
                  <button type="button" className="go" data-testid="join-button" disabled>
                    Waiting for the receipt
                  </button>
                </div>
                <div className="st" data-testid="join-status" data-state="pending" data-hash={f.pending.hash} aria-live="polite">
                  {f.pendingNote ? "Sent, not confirmed yet." : "Sent. Waiting for the receipt."} {txLink}
                </div>
              </>
            )}

            {pane === "joined" && (
              <>
                {f.joinRes?.status === "success" ? (
                  <>
                    <h2>You&apos;re in Round {roundId}</h2>
                    <p>You don&apos;t need to come back for later rounds. Any payout is sent to your wallet.</p>
                    <p>Open your capsule whenever you like. Your wallet signs a message to prove it&apos;s yours.</p>
                    <div className="st" data-testid="join-status" data-state="success">
                      Joined in block {f.joinRes.block?.toString()}. {txLink}
                    </div>
                  </>
                ) : f.joinRes?.status === "replaced" ? (
                  <>
                    <h2>You&apos;re in Round {roundId}</h2>
                    <p>You don&apos;t need to come back for later rounds. Any payout is sent to your wallet.</p>
                    <p>Open your capsule whenever you like. Your wallet signs a message to prove it&apos;s yours.</p>
                    <div className="st" data-testid="join-status" data-state="replaced">
                      Joined (your wallet replaced the original transaction). The contract confirms this wallet has joined.
                    </div>
                  </>
                ) : (
                  <>
                    <h2 data-testid="already-joined">This wallet has already joined</h2>
                    <p>You can join once. Open your capsule to see your own values. Your wallet signs a message to prove it&apos;s yours.</p>
                  </>
                )}
                <div className="act">
                  <button
                    type="button"
                    className="go"
                    data-testid="decrypt-button"
                    onClick={f.decrypt}
                    disabled={f.decrypting || f.sdkStatus !== "ready" || !wallet.rightChain}
                  >
                    {f.decrypting ? "Opening your capsule" : f.sdkStatus === "loading" ? "Getting ready…" : f.decrypted ? "Open it again" : "Open my capsule"}
                  </button>
                </div>
                <p className="st" data-testid="decrypt-progress" aria-live="polite">
                  {f.decryptProgress || (f.sdkStatus === "loading" ? "Getting the decryption tools ready…" : f.sdkStatus === "error" ? "The decryption tools did not load." : "")}
                </p>
              </>
            )}

            {pane === "opened" && f.decrypted && (
              <>
                <h2>Only you can see this</h2>
                <dl>
                  <Row k="Lowest price" testId="decrypted-min-bucket" value={f.decrypted.minBucket?.toString() ?? ""}>
                    <span className="rev">{decryptedMinLabel(f.decrypted.minBucket)}</span>
                  </Row>
                  <Row k="Claim left" testId="decrypted-remaining-claim" value={f.decrypted.remainingClaim?.toString() ?? ""}>
                    <span className="rev">{f.decrypted.remainingClaim === null ? "Not set" : formatClaim(f.decrypted.remainingClaim)}</span>
                  </Row>
                  <Row
                    k={receivedLabel(f.decrypted.payoutRound)}
                    testId="decrypted-last-payout"
                    value={f.decrypted.lastPayout?.toString() ?? ""}
                  >
                    <span className="rev" data-testid="decrypted-payout-round" data-round={f.decrypted.payoutRound?.toString() ?? ""}>
                      {lastPayoutLabel(f.decrypted.lastPayout)}
                    </span>
                  </Row>
                </dl>
                {receivedNote({ round: f.decrypted.payoutRound, received: f.decrypted.lastPayout, remainingClaim: f.decrypted.remainingClaim }) && (
                  <p className="st" data-testid="received-note">
                    {receivedNote({ round: f.decrypted.payoutRound, received: f.decrypted.lastPayout, remainingClaim: f.decrypted.remainingClaim })}
                  </p>
                )}
                <div className="act">
                  <button type="button" className="go" data-testid="reseal-button" onClick={f.reseal}>
                    Seal it again
                  </button>
                  <a className="plain lnk" href="#round">
                    See the live round
                  </a>
                </div>
              </>
            )}
          </div>

          <p className="sdk" data-testid="sdk-status" data-status={f.sdkStatus}>
            {f.sdkStatus === "loading" && "Encryption runs in this browser. Loading the tools…"}
            {f.sdkStatus === "ready" && "Encryption runs in this browser. Tools ready."}
            {f.sdkStatus === "error" && (
              <>
                The encryption tools did not load.{" "}
                <button type="button" className="plain" onClick={f.retrySdk}>
                  Load again
                </button>
              </>
            )}
          </p>
        </div>
      </div>
    </section>
  );
}
