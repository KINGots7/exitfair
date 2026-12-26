"use client";
// The join capsule. The 3D scene is imported only in the browser, after mount and once the page is idle, so the
// words and buttons work first. Without WebGL (or if the import fails) a static drawing is shown instead.
// Motion is driven only by the real `state` and `pulse` props (see CapsuleState in hooks/useJoinFlow.ts).
import { useEffect, useRef, useState } from "react";
import type { CapsuleState } from "@/hooks/useJoinFlow";
import type { SceneApi } from "@/lib/scene/scene";
import { useIdle } from "@/hooks/useIdle";

type Props = {
  state: CapsuleState;
  label: string | null;
  pulse: number;
  busy: boolean;
  caption: string;
  paused?: boolean;
  /** data-testid prefix: "capsule" on Join, "fund-capsule" on the Fund screen (both can be mounted at once). */
  testId?: string;
  /** Accessible name prefix. */
  ariaPrefix?: string;
};

export default function CapsuleStage({ state, label, pulse, busy, caption, paused = false, testId = "capsule", ariaPrefix = "Your capsule" }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<SceneApi | null>(null);
  const [mode, setMode] = useState<"loading" | "3d" | "fallback">("loading");
  const [calm, setCalm] = useState(false);
  const idle = useIdle();
  const latest = useRef({ state, label, busy, paused });
  latest.current = { state, label, busy, paused };
  const lastPulse = useRef(pulse);

  useEffect(() => {
    if (!idle) return;
    let alive = true;
    let made: SceneApi | null = null;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setCalm(reduce);
    (async () => {
      try {
        const mod = await import("@/lib/scene/scene");
        if (!alive) return;
        if (!mod.webglAvailable()) {
          setMode("fallback");
          return;
        }
        const font = getComputedStyle(document.body).fontFamily || "sans-serif";
        try {
          await Promise.race([document.fonts.load(`800 80px ${font}`), new Promise((r) => setTimeout(r, 1500))]);
        } catch {
          /* font wait is best effort */
        }
        if (!alive || !host.current) return;
        const canvas = document.createElement("canvas");
        canvas.setAttribute("aria-hidden", "true");
        made = mod.makeScene(canvas, reduce, font);
        made.attach(host.current);
        made.mode("join");
        api.current = made;
        const s = latest.current;
        made.open("join", 0, s.state === "choosing" || s.state === "open", s.label);
        made.busy(s.busy);
        made.pause(s.paused);
        (host.current as HTMLDivElement & { __scene?: SceneApi }).__scene = made;
        setMode("3d");
      } catch {
        if (alive) setMode("fallback");
      }
    })();
    return () => {
      alive = false;
      api.current = null;
      made?.dispose();
    };
  }, [idle]);

  // Lid + coin follow the real state.
  useEffect(() => {
    api.current?.open("join", 0, state === "choosing" || state === "open", label);
  }, [state, label, mode]);

  useEffect(() => {
    api.current?.busy(busy);
  }, [busy, mode]);

  // Not on the Join tab: no frames are drawn (the render loop stops; it resumes when the tab is shown again).
  useEffect(() => {
    api.current?.pause(paused);
  }, [paused, mode]);

  // White band pulse: fires when the join receipt confirms (pulse counter increments), never on a timer.
  useEffect(() => {
    if (pulse !== lastPulse.current) {
      lastPulse.current = pulse;
      api.current?.stamp("join", 0);
    }
  }, [pulse]);

  const lidOpen = state === "choosing" || state === "open";
  return (
    <div>
      <div
        className="scene"
        ref={host}
        data-testid={testId}
        data-capsule-state={state}
        data-capsule-pulses={pulse}
        data-scene={mode}
        data-paused={paused ? "true" : "false"}
        data-calm={calm ? "true" : "false"}
        role="img"
        aria-label={`${ariaPrefix}: ${caption}`}
      >
        {mode !== "3d" && <FallbackCapsule open={lidOpen} label={label} testId={`${testId}-fallback`} />}
      </div>
      <p className="jt" aria-live="polite" data-testid={`${testId}-caption`}>
        {caption}
      </p>
    </div>
  );
}

/** Static, non-animated drawing used while the 3D scene loads and whenever WebGL is unavailable. */
function FallbackCapsule({ open, label, testId }: { open: boolean; label: string | null; testId: string }) {
  return (
    <svg className="flatcap" viewBox="0 0 200 200" aria-hidden="true" data-testid={testId}>
      <ellipse cx="100" cy="186" rx="62" ry="8" fill="#0c0d0e" opacity=".18" />
      {/* bottom half */}
      <path d="M38 118a62 62 0 0 0 124 0z" fill="#141516" />
      <rect x="36" y="113" width="128" height="9" rx="4.5" fill="#f1f2f3" />
      {open ? (
        <>
          {/* lid tipped back */}
          <path d="M44 104a58 58 0 0 1 58-58l4 6a52 52 0 0 0-52 52z" fill="#141516" />
          <circle cx="100" cy="82" r="30" fill="#f1f2f3" stroke="#101112" strokeWidth="2" />
          {label && (
            <text x="100" y="91" textAnchor="middle" fontSize={label.length > 4 ? 15 : 24} fontWeight="800" fill="#0d0e0f" fontFamily="inherit">
              {label}
            </text>
          )}
        </>
      ) : (
        <path d="M38 113a62 62 0 0 1 124 0z" fill="#141516" />
      )}
      <ellipse cx="74" cy="78" rx="14" ry="7" fill="#c9cbcd" opacity={open ? 0 : 0.8} transform="rotate(-32 74 78)" />
    </svg>
  );
}
