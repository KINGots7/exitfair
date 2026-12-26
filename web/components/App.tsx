"use client";
import { useEffect, useState } from "react";
import { EXITFAIR_ADDRESS } from "@/lib/config";
import JoinPanel from "./JoinPanel";
import Honesty from "./Honesty";

type View = "replay" | "join" | "round";
const VIEWS: { id: View; label: string }[] = [
  { id: "replay", label: "Replay" },
  { id: "join", label: "Join" },
  { id: "round", label: "Live round" },
];

/** Part 1 ships the real Join screen. Replay and Live round come in the next build. Default view: Join. */
const viewFromHash = (h: string): View => (h === "#replay" ? "replay" : h === "#round" ? "round" : "join");

export default function App() {
  const [view, setView] = useState<View>("join");
  useEffect(() => {
    const route = () => {
      setView(viewFromHash(window.location.hash));
    };
    route();
    window.addEventListener("hashchange", route);
    return () => window.removeEventListener("hashchange", route);
  }, []);
  useEffect(() => {
    document.title = `ExitFair · ${VIEWS.find((v) => v.id === view)!.label}`;
  }, [view]);

  return (
    <>
      <header>
        <div className="in">
          <a className="brand" href="#join" aria-label="ExitFair home">
            <svg viewBox="0 0 28 28" aria-hidden="true">
              <circle cx="14" cy="14" r="13" fill="#3a3c3f" />
              <path d="M1 14a13 13 0 0 0 26 0z" fill="#101112" />
              <path d="M1 14h26" stroke="#fff" strokeWidth="3" />
              <ellipse cx="9.5" cy="7.5" rx="3.6" ry="2" fill="#c9cbcd" transform="rotate(-32 9.5 7.5)" />
            </svg>
            ExitFair
          </a>
          <nav aria-label="Main">
            {VIEWS.map((v) => (
              <a key={v.id} href={`#${v.id}`} aria-current={view === v.id ? "page" : undefined} data-testid={`nav-${v.id}`}>
                {v.label}
              </a>
            ))}
          </nav>
        </div>
      </header>
      <main id="main" data-view={view}>
        {/* JoinPanel stays mounted on every tab so the wallet, round and join state (chosen price, encrypted value,
            pending join, decrypted values) survive tab switches. Off the Join tab it is hidden (display: none, out
            of the accessibility tree, not focusable) and inert, and its 3D scene is paused. */}
        <div data-testid="join-view" hidden={view !== "join"} inert={view !== "join"}>
          <JoinPanel active={view === "join"} />
        </div>
        {view !== "join" && <Placeholder view={view} />}
      </main>
      <Honesty />
      <footer>
        <div className="in">
          <span>Unaudited hackathon project on BSC testnet</span>
          <a href={`https://testnet.bscscan.com/address/${EXITFAIR_ADDRESS}`} target="_blank" rel="noreferrer">
            Contract
          </a>
          <a href={`https://repo.sourcify.dev/97/${EXITFAIR_ADDRESS}`} target="_blank" rel="noreferrer">
            Verified source
          </a>
          <a href="https://github.com/KINGots7/exitfair" target="_blank" rel="noreferrer">
            GitHub
          </a>
        </div>
      </footer>
    </>
  );
}

function Placeholder({ view }: { view: "replay" | "round" }) {
  return (
    <section className="hero" data-testid={`placeholder-${view}`}>
      <div className="in">
        <h1>{view === "replay" ? "Replay" : "Live round"}</h1>
        <p className="lead">Coming in the next build.</p>
        <p className="lead small">
          {view === "replay"
            ? "The recorded two-round test on BSC testnet will be shown here."
            : "The live round, its countdown and its sealed capsules will be shown here."}{" "}
          Joining works now.
        </p>
        <div className="ctl">
          <a className="go lnk" href="#join">
            Go to Join
          </a>
        </div>
      </div>
    </section>
  );
}
