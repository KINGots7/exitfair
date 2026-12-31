"use client";
// Part 4 Step 1: home page section "Open a real payout. No wallet needed." (docs/part4.md).
// Cole's encrypted Round 6 payout (saved handles, lib/demo-round6.ts) is decrypted live by Zama with a read-only demo
// permit Cole signed (web/public/demo/cole-permit.json, fetched only after a tap). Then the same permit is tried on
// Drew's payout and refused by the on-chain access list. No wallet is used or asked for.
import { useEffect, useRef } from "react";
import { EXITFAIR_ADDRESS, EXPLORER } from "@/lib/config";
import { COLE_HANDLES, DREW_HANDLES, RECORDED, ROUND6_PAYOUT_TX } from "@/lib/demo-round6";
import { demoValueLabels } from "@/lib/demo-permit";
import { clockTime, failText, recordedWhen, secs, shortHandle, slowTitle } from "@/lib/demo-payout";
import { reveal, revealStep } from "@/lib/scroll";
import { usePayoutDemo, type ColeState, type DrewState } from "@/hooks/usePayoutDemo";

export const PAYOUT_HEADING_ID = "payout-h";

/** The top-of-page button: brings this section's heading to the top and focuses it (lib/scroll.ts rules). */
export function goToPayout() {
  revealStep(document.getElementById(PAYOUT_HEADING_ID));
}

const VERIFIED_SOURCE = `https://repo.sourcify.dev/97/${EXITFAIR_ADDRESS}`;
const RECORDED_WHEN = recordedWhen(RECORDED.at);

export default function PayoutDemo() {
  const d = usePayoutDemo();
  const { cole, drew } = d;
  const coleResult = useRef<HTMLHeadingElement>(null);
  const coleError = useRef<HTMLDivElement>(null);
  const drewResult = useRef<HTMLDivElement>(null);

  // Everything here changes only because the user tapped something: bring the outcome into view if it is off screen,
  // and move focus to it (the button that was pressed is gone).
  const coleKey = cole.s === "live" || cole.s === "recorded" ? cole.s : cole.s === "failed" ? `failed-${cole.kind}` : "";
  useEffect(() => {
    if (!coleKey) return;
    const el = coleKey.startsWith("failed") ? coleError.current : coleResult.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    reveal(el.closest("[data-pcard]") ?? el, "nearest");
  }, [coleKey]);
  const drewKey = drew.s === "idle" || drew.s === "checking" ? "" : drew.s === "failed" ? `failed-${drew.kind}` : drew.s;
  useEffect(() => {
    if (!drewKey || !drewResult.current) return;
    drewResult.current.focus({ preventScroll: true });
    reveal(drewResult.current, "nearest");
  }, [drewKey]);

  const opened = cole.s === "live" || cole.s === "recorded";
  const values = cole.s === "live" ? cole.values : cole.s === "recorded" ? RECORDED.cole : null;
  const labels = values ? demoValueLabels(values) : null;
  const rows: { k: string; h: string; testId: string; v?: string }[] = [
    { k: "Received in Round 6", h: COLE_HANDLES.lastPayout, testId: "payout-received", v: labels?.lastPayout },
    { k: "Claim left", h: COLE_HANDLES.remainingClaim, testId: "payout-claim-left", v: labels?.remainingClaim },
    { k: "Lowest price", h: COLE_HANDLES.minBucket, testId: "payout-lowest-price", v: labels?.minBucket },
  ];

  return (
    <section className="pay" aria-labelledby={PAYOUT_HEADING_ID} data-testid="payout-demo">
      <div className="in">
        <h2 id={PAYOUT_HEADING_ID} tabIndex={-1}>
          Open a real payout. No wallet needed.
        </h2>
        <p className="lead2" data-testid="payout-intro">
          This is Cole&apos;s encrypted payout from Round 6, stored on BSC testnet. Outsiders see only this.
        </p>

        <div className="pgrid">
          <div className="pcard" data-pcard data-testid="payout-cole" data-state={cole.s} data-source={cole.s === "live" ? "live" : cole.s === "recorded" ? "recorded" : undefined}>
            <Capsule open={opened} name="Cole" />
            <h3 ref={coleResult} tabIndex={-1} data-testid="payout-cole-title">
              {opened ? "Cole's payout, opened" : "Cole's payout, sealed"}
            </h3>
            <dl>
              {rows.map((r) => (
                <div key={r.k} data-testid={r.testId} data-value={r.v ?? ""}>
                  <dt>{r.k}</dt>
                  <dd>
                    {r.v ? (
                      <span className="rev">{r.v}</span>
                    ) : (
                      <span className="hid" role="img" aria-label="encrypted" />
                    )}
                    <code className="hx" title={r.h} aria-label={`encrypted value ${shortHandle(r.h)}`}>
                      {shortHandle(r.h)}
                    </code>
                  </dd>
                </div>
              ))}
            </dl>
            <ColeStatus state={cole} d={d} errorRef={coleError} />
          </div>

          {opened && (
            <div className="pcard" data-pcard data-testid="payout-drew" data-state={drew.s}>
              <h3>Drew&apos;s payout</h3>
              <dl>
                <div>
                  <dt>Received in Round 6</dt>
                  <dd>
                    <span className="hid" role="img" aria-label="encrypted" />
                    <code className="hx" title={DREW_HANDLES.lastPayout}>{shortHandle(DREW_HANDLES.lastPayout)}</code>
                  </dd>
                </div>
                <div>
                  <dt>Claim left</dt>
                  <dd>
                    <span className="hid" role="img" aria-label="encrypted" />
                    <code className="hx" title={DREW_HANDLES.remainingClaim}>{shortHandle(DREW_HANDLES.remainingClaim)}</code>
                  </dd>
                </div>
              </dl>
              <DrewStatus state={drew} d={d} resultRef={drewResult} />
            </div>
          )}
        </div>

        <p className="note2" data-testid="payout-label">
          Cole and Drew are test wallets with made-up names. Cole signed a read-only permission for this demo. It can&apos;t move money. A real
          person&apos;s values open only with their own wallet.
        </p>
        <ul className="txs" data-testid="payout-links">
          <li>
            <a href={`${EXPLORER}/tx/${ROUND6_PAYOUT_TX}`} target="_blank" rel="noreferrer" data-testid="payout-link-tx">
              Round 6 payout transaction
            </a>
          </li>
          <li>
            <a href={`${EXPLORER}/address/${EXITFAIR_ADDRESS}`} target="_blank" rel="noreferrer" data-testid="payout-link-contract">
              Contract
            </a>
          </li>
          <li>
            <a href={VERIFIED_SOURCE} target="_blank" rel="noreferrer" data-testid="payout-link-source">
              Verified source
            </a>
          </li>
        </ul>
      </div>
    </section>
  );
}

type Demo = ReturnType<typeof usePayoutDemo>;

function ColeStatus({ state, d, errorRef }: { state: ColeState; d: Demo; errorRef: React.RefObject<HTMLDivElement | null> }) {
  if (state.s === "idle" && d.ended) {
    const t = failText("expired", "cole");
    return (
      <div className="err" data-testid="payout-cole-error" data-kind="expired" ref={errorRef} tabIndex={-1}>
        <b>{t.title}</b>
        <span>{t.body}</span>
        <div className="act">
          <button type="button" className="plain" data-testid="payout-cole-recorded" onClick={d.recordedCole}>
            Show the recorded result
          </button>
        </div>
      </div>
    );
  }
  if (state.s === "idle")
    return (
      <div className="act">
        <button type="button" className="go" data-testid="payout-open-cole" onClick={d.openCole}>
          Open Cole&apos;s payout
        </button>
      </div>
    );
  if (state.s === "loading") {
    const t = secs(d.elapsed(state.t0));
    return (
      <>
        <div className="act">
          <button type="button" className="go" data-testid="payout-open-cole" disabled aria-disabled="true">
            Opening…
          </button>
        </div>
        <p className="st" data-testid="payout-cole-progress" data-phase={state.phase}>
          <span role="status">{state.phase === "code" ? "Loading Zama's code…" : "Asking Zama…"}</span>{" "}
          <span data-testid="payout-cole-seconds">{t}</span>
        </p>
        {d.coleSlow && (
          <div className="err soft" data-testid="payout-cole-slow" data-source={d.coleSource} role="status">
            <b>{slowTitle(d.coleSource)}</b>
            <span>Still waiting for an answer. You can try again, or see the result recorded earlier.</span>
            <div className="act">
              <button type="button" className="plain" data-testid="payout-cole-retry" onClick={d.retryCole}>
                Try again
              </button>
              <button type="button" className="plain" data-testid="payout-cole-recorded" onClick={d.recordedCole}>
                Show the recorded result
              </button>
            </div>
          </div>
        )}
      </>
    );
  }
  if (state.s === "failed") {
    const t = failText(state.kind, "cole", state.source);
    return (
      <div className="err" data-testid="payout-cole-error" data-kind={state.kind} data-source={state.source} ref={errorRef} tabIndex={-1} role="alert">
        <b>{t.title}</b>
        <span>{t.body}</span>
        <details className="tech">
          <summary>Technical details</summary>
          <code data-testid="payout-cole-raw">{state.detail}</code>
        </details>
        <div className="act">
          {state.kind !== "expired" && (
            <button type="button" className="plain" data-testid="payout-cole-retry" onClick={d.retryCole}>
              Try again
            </button>
          )}
          <button type="button" className="plain" data-testid="payout-cole-recorded" onClick={d.recordedCole}>
            Show the recorded result
          </button>
        </div>
      </div>
    );
  }
  if (state.s === "live")
    return (
      <p className="live" data-testid="payout-cole-when" role="status">
        <b>Decrypted live by Zama just now</b>
        <span>
          at <time dateTime={new Date(state.at).toISOString()}>{clockTime(state.at)}</time>, in {(state.ms / 1000).toFixed(1)} s.
        </span>
      </p>
    );
  // recorded
  return (
    <div className="recd" data-testid="payout-cole-when" role="status">
      <b>Recorded result, not live.</b>
      <span>
        Decrypted by Zama on <time dateTime={RECORDED.at}>{RECORDED_WHEN}</time>. Not checked again just now.
      </span>
      {!d.ended && (
        <div className="act">
          <button type="button" className="plain" data-testid="payout-cole-retry" onClick={d.retryCole}>
            Try live again
          </button>
        </div>
      )}
    </div>
  );
}

function DrewStatus({ state, d, resultRef }: { state: DrewState; d: Demo; resultRef: React.RefObject<HTMLDivElement | null> }) {
  if (state.s === "idle" && d.ended) {
    const t = failText("expired", "drew");
    return (
      <div className="err" data-testid="payout-drew-result" data-result="failed" data-kind="expired">
        <b>{t.title}</b>
        <span>{t.body}</span>
        <div className="act">
          <button type="button" className="plain" data-testid="payout-drew-recorded" onClick={d.recordedDrew}>
            Show the recorded result
          </button>
        </div>
      </div>
    );
  }
  if (state.s === "idle")
    return (
      <div className="act">
        <button type="button" className="go" data-testid="payout-try-drew" onClick={d.tryDrew}>
          Now try Drew&apos;s
        </button>
      </div>
    );
  if (state.s === "checking")
    return (
      <>
        <div className="act">
          <button type="button" className="go" data-testid="payout-try-drew" disabled aria-disabled="true">
            Checking…
          </button>
        </div>
        <p className="st" data-testid="payout-drew-progress">
          <span role="status">Checking Cole&apos;s permission on BSC testnet…</span> <span data-testid="payout-drew-seconds">{secs(d.elapsed(state.t0))}</span>
        </p>
        {d.drewSlow && (
          <div className="err soft" data-testid="payout-drew-slow" data-source={d.drewSource} role="status">
            <b>{slowTitle(d.drewSource)}</b>
            <span>Still waiting for an answer. You can try again, or see the result recorded earlier.</span>
            <div className="act">
              <button type="button" className="plain" data-testid="payout-drew-retry" onClick={d.retryDrew}>
                Try again
              </button>
              <button type="button" className="plain" data-testid="payout-drew-recorded" onClick={d.recordedDrew}>
                Show the recorded result
              </button>
            </div>
          </div>
        )}
      </>
    );
  if (state.s === "refused" || state.s === "recorded") {
    const t = failText("refused", "drew");
    const recorded = state.s === "recorded";
    return (
      <div className="err" data-testid="payout-drew-result" data-result="refused" data-source={recorded ? "recorded" : "live"} ref={resultRef} tabIndex={-1} role="alert">
        {recorded && <small className="tag">Recorded result, not live ({RECORDED_WHEN})</small>}
        <b>{t.title}</b>
        <span>{t.body}</span>
        <small className="fine">
          Checked against the access list on BSC testnet
          {recorded ? (
            " when this was recorded."
          ) : (
            <>
              {" "}
              just now, at <time dateTime={new Date(state.at).toISOString()}>{clockTime(state.at)}</time> ({(state.ms / 1000).toFixed(1)} s).
            </>
          )}
        </small>
        <details className="tech">
          <summary>Technical details</summary>
          <code data-testid="payout-drew-raw">{recorded ? `${RECORDED.drew.name}: ${RECORDED.drew.message}` : state.detail}</code>
        </details>
        {recorded && !d.ended && (
          <div className="act">
            <button type="button" className="plain" data-testid="payout-drew-retry" onClick={d.retryDrew}>
              Try live again
            </button>
          </div>
        )}
      </div>
    );
  }
  if (state.s === "opened")
    return (
      <div className="err" data-testid="payout-drew-result" data-result="opened" ref={resultRef} tabIndex={-1} role="alert">
        <b>Not refused.</b>
        <span>Zama opened Drew&apos;s payout with Cole&apos;s permission. This should never happen; please report it.</span>
      </div>
    );
  // failed: never called a refusal
  const t = failText(state.kind, "drew", state.source);
  return (
    <div className="err" data-testid="payout-drew-result" data-result="failed" data-kind={state.kind} data-source={state.source} ref={resultRef} tabIndex={-1} role="alert">
      <b>{t.title}</b>
      <span>{t.body}</span>
      <details className="tech">
        <summary>Technical details</summary>
        <code data-testid="payout-drew-raw">{state.detail}</code>
      </details>
      <div className="act">
        {state.kind !== "expired" && (
          <button type="button" className="plain" data-testid="payout-drew-retry" onClick={d.retryDrew}>
            Try again
          </button>
        )}
        <button type="button" className="plain" data-testid="payout-drew-recorded" onClick={d.recordedDrew}>
          Show the recorded result
        </button>
      </div>
    </div>
  );
}

/** Ash, black and white capsule: two halves that part when it opens (static with reduced motion). */
function Capsule({ open, name }: { open: boolean; name: string }) {
  return (
    <div className={`pcap${open ? " open" : ""}`} data-testid="payout-capsule" data-open={open ? "true" : "false"} role="img" aria-label={`${name}'s capsule, ${open ? "open" : "sealed"}`}>
      <i className="l" />
      <i className="r" />
      <span>{open ? "Open" : "Sealed"}</span>
    </div>
  );
}
