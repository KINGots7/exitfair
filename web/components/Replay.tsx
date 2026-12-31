"use client";
// Replay of the recorded two-round test (home page). No wallet: nothing here talks to a wallet.
// Numbers, addresses, blocks and tx links: lib/replay.ts (from reports/bsc-testnet-step2.json). Public facts are
// confirmed live from chain (lib/rpc.ts public RPC fallback); if every RPC fails the saved record is shown, labelled
// "Saved from chain" with its blocks and tx links, and the replay still plays.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EXPLORER } from "@/lib/config";
import { buildReplay, countWord, personCoin, privateRows, publicRows, HIDDEN_KEYS, type Row } from "@/lib/replay";
import { verifyRoundList } from "@/lib/round-lists";
import { formatClaim } from "@/lib/format";
import type { SceneApi } from "@/lib/scene/scene";
import { useScene } from "@/hooks/useScene";
import { goToPayout } from "./PayoutDemo";
import { useReplayFacts } from "@/hooks/useReplayFacts";

const REP = buildReplay();
const PLAY_MS = 4_200;
const blockText = (b: number) => b.toLocaleString("en-US");

export default function Replay({ active }: { active: boolean }) {
  const [step, setStep] = useState(0);
  const [who, setWho] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const pods = useRef<(HTMLButtonElement | null)[]>([]);
  const { src, check } = useReplayFacts(REP.facts, active);
  const facts = src.status === "live" ? src.facts : REP.facts;
  const latest = useRef({ step, who });
  latest.current = { step, who };

  const setup = useCallback((api: SceneApi) => {
    api.people("replay", REP.people.map(personCoin));
    // Pods are moved only in 3D mode. While .scene still has class "flat" (attach() runs before React re-renders
    // the scene as 3D) the pods are position: static, so a transform would draw the labels shifted; iOS Safari /
    // MetaMask then left a ghost copy over "Step 1 of 5". Until then any inline transform is cleared.
    api.place = () => {
      const flat = !host.current || host.current.classList.contains("flat");
      if (flat) {
        pods.current.forEach((el) => {
          if (el && el.style.transform) el.style.transform = "";
        });
        return;
      }
      const spots = api.spots("replay");
      spots.forEach(([x, y], i) => {
        const el = pods.current[i];
        if (el) el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
      });
    };
    // Show the current step at once (no animation), then follow changes below.
    const { step: s, who: w } = latest.current;
    const st = REP.steps[s];
    if (st.bucket) {
      api.hop(st.bucket);
      api.win(st.bucket);
    }
    REP.people.forEach((p, i) => api.open("replay", i, i === w, personCoin(p)));
  }, []);
  const { api, status, calm } = useScene(host, "replay", active, setup);
  // As soon as React has rendered the scene without "flat", place the pods before the browser paints (otherwise they
  // would sit at the top-left corner for a frame; reduced motion may draw no further frame at all).
  useLayoutEffect(() => {
    if (api && status === "3d") api.place?.();
  }, [api, status]);

  // Stairs + ball follow the step (design: hop up the ladder to the round price, then pay out).
  const run = useRef(0);
  const prevStep = useRef(step);
  useEffect(() => {
    if (!api) return;
    const id = ++run.current;
    const from = prevStep.current;
    prevStep.current = step;
    const s = REP.steps[step];
    const wait = (ms: number) => new Promise((r) => setTimeout(r, calm ? 0 : ms));
    (async () => {
      if (!s.bucket) {
        api.hop(0);
        api.win(0);
        if (step < from) return;
        api.drop("replay");
        return;
      }
      if (!s.pay && step > from) {
        api.hop(0);
        for (let b = 1; b <= s.bucket; b++) {
          if (id !== run.current) return;
          api.hop(b);
          await wait(370);
        }
        if (id === run.current) api.win(s.bucket);
      } else {
        api.hop(s.bucket);
        api.win(s.bucket);
        if (s.pay && step > from) {
          await wait(420);
          if (id === run.current) api.pay();
        }
      }
    })();
  }, [api, step, calm]);

  useEffect(() => {
    if (!api) return;
    REP.people.forEach((p, i) => api.open("replay", i, i === who, personCoin(p)));
  }, [api, who]);

  // Play all: one step every 4.2 s, stops at the last step, on Next/Back, and when the tab is left.
  useEffect(() => {
    if (!playing) return;
    if (!active) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => {
      if (step >= REP.steps.length - 1) setPlaying(false);
      else setStep(step + 1);
    }, PLAY_MS);
    return () => clearTimeout(t);
  }, [playing, step, active]);

  const last = REP.steps.length - 1;
  const s = REP.steps[step];
  const togglePlay = () => {
    if (playing) return setPlaying(false);
    if (step === last) setStep(0);
    setPlaying(true);
  };
  const pub = publicRows(REP, step, facts);
  const prv: Row[] = who >= 0 ? privateRows(REP, step, who) : HIDDEN_KEYS.map((k) => ({ k, v: "Encrypted", hidden: true }));
  const person = who >= 0 ? REP.people[who] : null;

  const list = useMemo(() => {
    if (src.status === "live") return { live: true, check: verifyRoundList(1, src.facts.rounds[1].merkleRoot!), check2: verifyRoundList(2, src.facts.rounds[2].merkleRoot!) };
    return { live: false, check: verifyRoundList(1, REP.merkleRoot), check2: verifyRoundList(2, REP.merkleRoot) };
  }, [src]);
  const listOk = list.check.status === "verified" && list.check2.status === "verified";

  return (
    <div data-testid="replay-view" data-step={step} data-source={src.status}>
      <section className="hero">
        <div className="in">
          <h1>Leave early. Keep your lowest price private.</h1>
          <p className="lead">Sell your hack claim at one fair price for everyone. The public record doesn&apos;t show who exited.</p>
          <div className="ctl top">
            <button type="button" className="go" data-testid="open-payout-top" onClick={goToPayout}>
              Open a real payout
            </button>
          </div>
        </div>
        <div
          className={`scene${status === "3d" ? "" : " flat"}${status === "fallback" ? " nogl" : ""}`}
          ref={host}
          data-testid="replay-scene"
          data-scene={status}
          data-paused={active ? "false" : "true"}
          data-calm={calm ? "true" : "false"}
        >
          {REP.people.map((p, i) => (
            <button
              key={p.key}
              type="button"
              className="pod"
              ref={(el) => {
                pods.current[i] = el;
              }}
              data-testid={`replay-person-${p.name.toLowerCase()}`}
              aria-pressed={who === i}
              aria-label={`${p.name}, claim ${formatClaim(p.claim)}, ${who === i ? "open" : "sealed"}`}
              onClick={() => setWho(who === i ? -1 : i)}
            >
              {p.name}
              <small>{formatClaim(p.claim)}</small>
            </button>
          ))}
        </div>
        <div className="cap">
          <div aria-live="polite">
            <h2 data-testid="replay-title">{s.title}</h2>
            <p className="stepn" data-testid="replay-stepn">
              Step {step + 1} of {REP.steps.length}
            </p>
            <p data-testid="replay-text">{s.text}</p>
          </div>
          <div className="dots" aria-hidden="true">
            {REP.steps.map((_, i) => (
              <i key={i} className={i === step ? "on" : undefined} />
            ))}
          </div>
          <div className="ctl">
            <button
              type="button"
              className="plain"
              data-testid="replay-back"
              disabled={step === 0}
              onClick={() => {
                setPlaying(false);
                setStep(Math.max(0, step - 1));
              }}
            >
              Back
            </button>
            <button
              type="button"
              className="go"
              data-testid="replay-next"
              disabled={step === last}
              onClick={() => {
                setPlaying(false);
                setStep(Math.min(last, step + 1));
              }}
            >
              Next
            </button>
            <button type="button" className="plain" data-testid="replay-play" aria-pressed={playing} onClick={togglePlay}>
              {playing ? "Pause" : "Play all"}
            </button>
          </div>
          <p className="src" data-testid="replay-recorded">
            Recorded on BSC testnet on {REP.date}.
          </p>
        </div>
      </section>

      <section className="sees" aria-labelledby="sees-h">
        <div className="in">
          <h2 id="sees-h">Same moment, two views</h2>
          <div className="pick" role="group" aria-label="Choose whose view to see">
            {["Outsider", ...REP.people.map((p) => p.name)].map((n, i) => (
              <button key={n} type="button" data-testid={`replay-pick-${n.toLowerCase()}`} aria-pressed={who === i - 1} onClick={() => setWho(i - 1)}>
                {n}
              </button>
            ))}
          </div>
          <div className="two">
            <div>
              <h3>What everyone sees</h3>
              <Rows rows={pub} testId="replay-public" />
            </div>
            <div>
              <h3 data-testid="replay-private-title">{person ? `What only ${person.name} sees` : "What stays hidden"}</h3>
              <Rows rows={prv} testId="replay-private" reveal={!!person} />
            </div>
          </div>
          <div className="foot">
            <p data-testid="replay-test-wallets">
              Recorded on BSC testnet on {REP.date} with {countWord(REP.people.length)} test wallets. These are test wallets, so their private values can be
              shown here. A real participant&apos;s values stay encrypted. The names are made up.
            </p>
            <p>This step on BscScan:</p>
            <ul className="txs" data-testid="replay-txs">
              {s.txs.map((t) => (
                <li key={t.hash + t.label}>
                  <a href={`${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer" data-tx={t.hash} data-block={t.block}>
                    {t.label} · block {blockText(t.block)}
                  </a>
                </li>
              ))}
            </ul>
            <Source status={src.status} diffs={src.status === "differs" ? src.diffs : []} onCheck={check} />
            <p data-testid="replay-list" data-verified={src.status === "checking" ? "checking" : listOk ? (list.live ? "chain" : "saved") : "no"}>
              {src.status === "checking"
                ? "Checking the live chain…"
                : listOk
                ? list.live
                  ? `Public list: the stored ${REP.people.length}-wallet list for Rounds 1 and 2 matches the on-chain list root, read just now.`
                  : `Public list: the stored ${REP.people.length}-wallet list for Rounds 1 and 2 matches the root saved from chain. It could not be checked live just now, so it is not shown as verified on chain.`
                : "Public list: the stored list does not match the list root on chain, so it is not shown as verified."}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

function Rows({ rows, testId, reveal = false }: { rows: Row[]; testId: string; reveal?: boolean }) {
  return (
    <dl data-testid={testId}>
      {rows.map((r) => (
        <div key={r.k} data-row={r.k}>
          <dt>{r.k}</dt>
          <dd>{r.hidden ? <span className="hid" role="img" aria-label="encrypted" /> : reveal ? <span className="rev" key={r.v}>{r.v}</span> : r.v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Source({ status, diffs, onCheck }: { status: string; diffs: string[]; onCheck: () => void }) {
  const range = `blocks ${blockText(REP.firstBlock)} to ${blockText(REP.lastBlock)}`;
  if (status === "live")
    return (
      <p data-testid="replay-source" data-status="live">
        Checked live on BSC testnet just now: the public facts on chain match this record.
      </p>
    );
  if (status === "checking")
    return (
      <p data-testid="replay-source" data-status="checking">
        Saved from chain ({range}). Checking the live chain…
      </p>
    );
  return (
    <div className="err soft" data-testid="replay-source" data-status={status} role="status">
      <b>Saved from chain</b>
      <span>
        {status === "differs"
          ? `The live chain does not match this record (${diffs.join(", ")}). Showing the record saved from chain, ${range}, with its tx links.`
          : `The live chain could not be reached just now. Showing the record saved from chain, ${range}, with its tx links. The replay still plays.`}
      </span>
      <div className="act" style={{ marginTop: 12 }}>
        <button type="button" className="plain" data-testid="replay-recheck" onClick={onCheck}>
          Check the chain again
        </button>
      </div>
    </div>
  );
}
