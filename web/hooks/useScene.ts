"use client";
// 3D scene for the Replay and Live round screens (the Join capsule has its own, components/CapsuleStage.tsx).
// Same rules as the Join capsule: imported only in the browser after mount and once the page is idle, so words and
// buttons work first; without WebGL (or if the import fails) the caller shows its static fallback; reduced motion
// draws only the frames a change needs. `active` = its tab is shown: while false the render loop is paused, so only
// one 3D scene draws at a time.
import { useEffect, useRef, useState, type RefObject } from "react";
import type { SceneApi, SceneMode } from "@/lib/scene/scene";
import { useIdle } from "./useIdle";

export type SceneStatus = "loading" | "3d" | "fallback";

export function useScene(host: RefObject<HTMLDivElement | null>, kind: SceneMode, active: boolean, setup: (api: SceneApi) => void) {
  const [status, setStatus] = useState<SceneStatus>("loading");
  const [calm, setCalm] = useState(false);
  const [api, setApi] = useState<SceneApi | null>(null);
  const idle = useIdle();
  /** The scene is only created once its tab has been shown. */
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (active) setWanted(true);
  }, [active]);
  const latest = useRef({ active, setup });
  latest.current = { active, setup };

  useEffect(() => {
    if (!idle || !wanted) return;
    let alive = true;
    let made: SceneApi | null = null;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setCalm(reduce);
    (async () => {
      try {
        const mod = await import("@/lib/scene/scene");
        if (!alive) return;
        if (!mod.webglAvailable()) {
          setStatus("fallback");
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
        made.pause(!latest.current.active);
        made.mode(kind);
        latest.current.setup(made);
        made.attach(host.current);
        (host.current as HTMLDivElement & { __scene?: SceneApi }).__scene = made;
        setApi(made);
        setStatus("3d");
      } catch {
        if (alive) setStatus("fallback");
      }
    })();
    return () => {
      alive = false;
      setApi(null);
      made?.dispose();
    };
  }, [idle, wanted, kind, host]);

  useEffect(() => {
    api?.pause(!active);
  }, [api, active]);

  return { api, status, calm };
}
