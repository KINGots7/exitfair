"use client";
// Live round: public facts only, no wallet. Round number, state in words, countdown, price cap, people joined and one
// sealed capsule per participant (participantCount() + participantList(i); no logs). Refreshes every 15 s without
// blanking: the last good data stays on screen with its age, also when a refresh fails.
// Never reads or shows a private value (no encrypted-value getter, no decryption, no wallet).
import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveRound } from "@/hooks/useLiveRound";
import { useScene } from "@/hooks/useScene";
import { ageText, capsuleRows, capsuleSplit, countdown, liveStatus } from "@/lib/live-round";
import { verifiedClaim, verifyRoundList } from "@/lib/round-lists";
import { formatClaim, formatUsdc, priceLabel } from "@/lib/format";
import { countWord } from "@/lib/replay";
import type { SceneApi } from "@/lib/scene/scene";
import type { LiveRoundView } from "@/lib/chain";

function usePhone() {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 600px)");
    const on = () => setPhone(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return phone;
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

const capsWord = (n: number) => (n === 0 ? "No sealed capsules yet" : `${n <= 10 ? countWord(n).replace(/^./, (c) => c.toUpperCase()) : n} sealed capsule${n === 1 ? "" : "s"}`);
const dateText = (sec: bigint) => new Date(Number(sec) * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

export default function LiveRound({ active }: { active: boolean }) {
  const { value: r, error, loading, retry } = useLiveRound(active);
  const now = useNow(active);
  const phone = usePhone();

  return (
    <div data-testid="live-view" data-loaded={r ? "true" : "false"}>
      {r ? (
        <RoundScreen r={r} now={now} phone={phone} active={active} error={error} loading={loading} retry={retry} />
      ) : (
        <section className="hero">
          <div className="in">
            <h1 className="rt">Live round</h1>
            {error ? (
              <div className="err" data-testid="live-error" role="alert" style={{ maxWidth: 560, margin: "20px auto 0", textAlign: "left" }}>
                <b>We couldn&apos;t read the round from the chain</b>
                <span>No BSC testnet connection answered. Nothing is wrong with the round. Try again in a moment.</span>
                <small className="errd">Details: {error}</small>
                <div className="act" style={{ marginTop: 12 }}>
                  <button type="button" className="plain" data-testid="live-retry" onClick={retry} disabled={loading}>
                    {loading ? "Trying…" : "Try again"}
                  </button>
                </div>
              </div>
            ) : (
              <p className="lead" data-testid="live-loading" aria-live="polite">
                Reading the round from the chain…
              </p>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function RoundScreen({ r, now, phone, active, error, loading, retry }: { r: LiveRoundView; now: number; phone: boolean; active: boolean; error: string | null; loading: boolean; retry: () => void }) {
  const st = liveStatus(r, Math.floor(now / 1000));
  const count = r.participants.length;
  const { drawn, more } = capsuleSplit(count, phone);
  // Balanced rows, back row first (7 = 4 + 3). Recomputed when the screen turns (phone <-> wide rule) and the scene
  // refits the rows to the canvas on every resize.
  const rows = capsuleRows(drawn, phone);
  const rowsKey = rows.join(",");
  const list = verifyRoundList(r.id, r.merkleRoot);
  const host = useRef<HTMLDivElement>(null);
  const priceBucket = st.price ? r.winningBucket : 0;
  const latest = useRef({ drawn, rows, priceBucket });
  latest.current = { drawn, rows, priceBucket };
  const [settled, setSettled] = useState(false);

  const setup = useCallback((api: SceneApi) => {
    const l = latest.current;
    api.onSettle = setSettled;
    api.people("round", Array.from({ length: l.drawn }, () => "?"), l.rows);
    api.win(l.priceBucket);
  }, []);
  const { api, status, calm } = useScene(host, "round", active, setup);

  // Capsules change only when the number drawn or the row arrangement changes (a refresh with the same people
  // redraws nothing).
  const shown = useRef("");
  useEffect(() => {
    if (!api) return;
    const key = `${drawn}|${rowsKey}`;
    if (shown.current === "") {
      shown.current = key;
      api.drop("round");
      return;
    }
    if (shown.current === key) return;
    shown.current = key;
    api.people("round", Array.from({ length: drawn }, () => "?"), latest.current.rows);
  }, [api, drawn, rowsKey]);
  useEffect(() => {
    api?.win(priceBucket);
  }, [api, priceBucket]);

  const open = st.key === "open";
  const age = ageText(r.readAt, now);
  return (
    <>
      <section className="hero" data-testid="live-round" data-state={st.key}>
        <div className="in">
          <h1 className="rt" data-testid="live-title">
            {st.title}
          </h1>
          {open && (
            <div className="clock" data-testid="live-countdown" role="timer" aria-label={`Time left to join: ${countdown(r.deadline, now / 1000)}`}>
              {countdown(r.deadline, now / 1000)}
            </div>
          )}
          <p data-testid="live-deadline">
            {open ? `Left to join. Closes ${dateText(r.deadline)}` : r.deadline > 0n ? `Joining closed ${dateText(r.deadline)}` : ""}
          </p>
          <p>
            <span className="lstate" data-testid="live-state" data-state={st.key}>
              State: {st.label}
            </span>
          </p>
          {st.price && (
            <p className="lead" data-testid="live-price">
              {st.price}
            </p>
          )}
          {st.key === "no-price" && (
            <p className="lead" data-testid="live-price">
              No round price this round. Sales volume is private.
            </p>
          )}
          {st.progress && (
            <div data-testid="live-progress" data-done={st.progress.done} data-total={st.progress.total}>
              <div
                className="prog"
                role="progressbar"
                aria-label="People processed"
                aria-valuemin={0}
                aria-valuemax={st.progress.total}
                aria-valuenow={st.progress.done}
                aria-valuetext={`${st.progress.done} of ${st.progress.total} people processed`}
              >
                <i style={{ width: `${st.progress.total ? (100 * st.progress.done) / st.progress.total : 0}%` }} />
              </div>
              <p>
                {st.progress.done} of {st.progress.total} people processed
              </p>
            </div>
          )}
        </div>
        <div
          className={`scene live${status === "3d" ? "" : " flat"}${status === "fallback" ? " nogl" : ""}`}
          ref={host}
          data-testid="live-scene"
          data-scene={status}
          data-paused={active ? "false" : "true"}
          data-calm={calm ? "true" : "false"}
          data-drawn={drawn}
          data-rows={rowsKey}
          data-settled={status === "3d" ? (settled || drawn === 0 ? "true" : "false") : status === "fallback" ? "true" : "false"}
          role="img"
          aria-label={`${capsWord(count)}. Every capsule looks the same.`}
        >
          {status !== "3d" && drawn > 0 && (
            <div className="mini" aria-hidden="true">
              {rows.map((n, ri) => (
                <ul key={ri} data-row={ri}>
                  {Array.from({ length: n }, (_, i) => (
                    <li key={i}>
                      <MiniCapsule />
                    </li>
                  ))}
                </ul>
              ))}
            </div>
          )}
        </div>
        <p className="more" data-testid="live-more">
          {more > 0 ? `+${more} more` : ""}
        </p>
        <div className="cap">
          <h2 data-testid="live-capsules">{capsWord(count)}</h2>
          <p>
            {st.price || st.key === "no-price" || st.key === "cancelled" ? (
              <span data-testid="live-limit">The fund&apos;s limit was {priceLabel(r.priceCapBucket)} per $1. </span>
            ) : (
              <span data-testid="live-limit">The fund will pay up to {priceLabel(r.priceCapBucket)} per $1. </span>
            )}
            {st.price || st.key === "no-price" ? "Sales volume stays private." : "The price appears after the round closes. Sales volume stays private."}
          </p>
          <p className="stepn" data-testid="live-age" aria-live="off">
            {age}. Refreshes every 15 seconds.
          </p>
          {error && (
            <div className="err" data-testid="live-refresh-error" role="status" style={{ textAlign: "left", marginTop: 14 }}>
              <b>Couldn&apos;t refresh the round</b>
              <span>Showing the last data read from the chain ({age.replace(/^Updated /, "updated ")}). We keep trying every 15 seconds.</span>
              <div className="act" style={{ marginTop: 12 }}>
                <button type="button" className="plain" data-testid="live-retry" onClick={retry} disabled={loading}>
                  {loading ? "Trying…" : "Try now"}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="rinfo" aria-labelledby="rinfo-h">
        <div className="in">
          <div className="two">
            <div>
              <h2 id="rinfo-h" style={{ marginBottom: 12 }}>
                Round {r.id.toString()} in numbers
              </h2>
              <dl data-testid="live-facts">
                <div data-row="Round">
                  <dt>Round</dt>
                  <dd data-testid="live-round-id">{r.id.toString()}</dd>
                </div>
                <div data-row="State">
                  <dt>State</dt>
                  <dd>{st.label}</dd>
                </div>
                <div data-row="Price cap">
                  <dt>Price cap</dt>
                  <dd>{priceLabel(r.priceCapBucket)} per $1</dd>
                </div>
                <div data-row="People joined">
                  <dt>People joined</dt>
                  <dd data-testid="live-count">{count}</dd>
                </div>
                <div data-row="Joined in this round">
                  <dt>Joined in this round</dt>
                  <dd>{r.joins}</dd>
                </div>
                <div data-row="Added by the fund">
                  <dt>Added by the fund this round</dt>
                  <dd>{formatUsdc(r.addedBudget)}</dd>
                </div>
                <div data-row="Round price">
                  <dt>Round price</dt>
                  <dd>{st.price ? priceLabel(r.winningBucket) : st.key === "no-price" ? "No price" : "Not set yet"}</dd>
                </div>
              </dl>
              <p className="note2">{st.detail}</p>
            </div>
            <div>
              <h2 style={{ marginBottom: 12 }}>Everyone in this round</h2>
              {count === 0 ? (
                <p data-testid="live-participants" data-count={0}>
                  Nobody has joined yet.
                </p>
              ) : (
                <ol className="plist" data-testid="live-participants" data-count={count}>
                  {r.participants.map((a, i) => {
                    const c = verifiedClaim(list, a);
                    return (
                      <li key={`${a}-${i}`}>
                        <code>{a}</code>
                        <span>{c !== null ? `Claim ${formatClaim(c)} · Sealed` : "Sealed"}</span>
                      </li>
                    );
                  })}
                </ol>
              )}
              <p className="note2" data-testid="live-list" data-status={list.status}>
                {list.status === "verified"
                  ? `Claims checked: the stored Round ${r.id.toString()} list matches the on-chain list root.`
                  : list.status === "mismatch"
                    ? `The stored Round ${r.id.toString()} list does not match the on-chain list root, so claims are not shown as verified.`
                    : `No public list is stored for Round ${r.id.toString()} in this app, so claims are not shown.`}
              </p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

/** Static sealed capsule (no WebGL / while the 3D scene loads). Every capsule looks the same. */
function MiniCapsule() {
  return (
    <svg viewBox="0 0 40 40">
      <ellipse cx="20" cy="37" rx="12" ry="2" fill="#0c0d0e" opacity=".18" />
      <path d="M7 22a13 13 0 0 0 26 0z" fill="#141516" />
      <path d="M7 21a13 13 0 0 1 26 0z" fill="#141516" />
      <rect x="6.5" y="20" width="27" height="2.4" rx="1.2" fill="#f1f2f3" />
      <ellipse cx="14" cy="14" rx="3" ry="1.5" fill="#c9cbcd" opacity=".8" transform="rotate(-32 14 14)" />
    </svg>
  );
}
