"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EXITFAIR_ADDRESS } from "@/lib/config";
import JoinPanel from "./JoinPanel";
import Honesty from "./Honesty";
import Replay from "./Replay";
import LiveRound from "./LiveRound";
import FundPanel from "./FundPanel";
import PayoutDemo from "./PayoutDemo";
import { useWallet } from "@/hooks/useWallet";
import { scrollPageTop } from "@/lib/scroll";

type View = "replay" | "join" | "round" | "fund";
/** The top menu keeps 3 tabs. The Fund screen (#fund) is linked from the footer only. */
const VIEWS: { id: Exclude<View, "fund">; label: string }[] = [
  { id: "replay", label: "Replay" },
  { id: "join", label: "Join" },
  { id: "round", label: "Live round" },
];
const TITLES: Record<View, string> = { replay: "Replay", join: "Join", round: "Live round", fund: "Fund" };

/** Home (no hash, or #replay) is the Replay. #join, #round and #fund open Join, Live round and Fund. */
const viewFromHash = (h: string): View => (h === "#join" ? "join" : h === "#round" ? "round" : h === "#fund" ? "fund" : "replay");

const PAGE_HASHES = ["#replay", "#join", "#round", "#fund"];

export default function App() {
  /** null until the hash has been read in the browser: the server render shows the home page (Replay), but no tab
   *  is active yet, so a direct #join or #round load never starts the Replay's chain check or 3D scene. */
  const [view, setView] = useState<View | null>(null);
  /** Live round mounts the first time it is shown, then stays mounted (hidden + inert) like Join. Replay (home) is
   *  always mounted; its chain check and 3D scene only start once it is shown. */
  const [seen, setSeen] = useState<Record<View, boolean>>({ replay: true, join: true, round: false, fund: false });
  /** One wallet connection for the whole page, shared by Join and Fund. */
  const wallet = useWallet();
  useEffect(() => {
    const route = () => {
      const v = viewFromHash(window.location.hash);
      setView(v);
      setSeen((s) => (s[v] ? s : { ...s, [v]: true }));
    };
    route();
    window.addEventListener("hashchange", route);
    return () => window.removeEventListener("hashchange", route);
  }, []);
  useEffect(() => {
    if (view) document.title = `ExitFair · ${TITLES[view]}`;
  }, [view]);

  // Page change from a link (top menu, logo, footer "Fund", links inside a page): go to the top, instantly. The link
  // of the page already shown also goes to the top. Back / Forward have no click, so the browser keeps its own
  // scroll position; the first load doesn't scroll either.
  const toTop = useRef(false);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest("a[href^='#']") : null;
      if (!a || a.getAttribute("target")) return;
      const href = a.getAttribute("href")!;
      if (!PAGE_HASHES.includes(href)) return; // an in-page anchor, not a page
      if (viewFromHash(href) === viewFromHash(window.location.hash)) {
        e.preventDefault(); // same page: no history entry, no jump to an element; just the top
        scrollPageTop();
        return;
      }
      toTop.current = true;
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  useLayoutEffect(() => {
    if (!toTop.current) return;
    toTop.current = false;
    scrollPageTop();
  }, [view]);

  return (
    <>
      <header>
        <div className="in">
          <a className="brand" href="#replay" aria-label="ExitFair home">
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
          <JoinPanel active={view === "join"} wallet={wallet} />
        </div>
        {/* Replay and Live round follow the same rule once mounted: hidden + inert off their tab, 3D scene paused
            (only the shown tab's scene draws), Live round refreshes only while shown. */}
        {seen.replay && (
          <div data-testid="replay-tab" hidden={view !== null && view !== "replay"} inert={view !== null && view !== "replay"}>
            <Replay active={view === "replay"} />
            {/* Part 4: a real Round 6 payout, decrypted live with a demo permit (no wallet). Loads nothing until a tap. */}
            <PayoutDemo />
          </div>
        )}
        {seen.round && (
          <div data-testid="round-tab" hidden={view !== "round"} inert={view !== "round"}>
            <LiveRound active={view === "round"} />
          </div>
        )}
        {/* Fund mounts the first time it is shown, then stays mounted (hidden + inert) like the other screens. */}
        {seen.fund && (
          <div data-testid="fund-tab" hidden={view !== "fund"} inert={view !== "fund"}>
            <FundPanel active={view === "fund"} wallet={wallet} />
          </div>
        )}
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
          <a href="#fund" data-testid="footer-fund" aria-current={view === "fund" ? "page" : undefined}>
            Fund
          </a>
        </div>
      </footer>
    </>
  );
}
