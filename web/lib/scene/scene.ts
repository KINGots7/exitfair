// ExitFair 3D scene, ported from the design's scene.js (ash, black and white). Sealed capsule = encrypted.
// Open capsule = decrypted for its owner. Every capsule uses the same colour, size and motion, because the
// public can't tell people apart.
//
// Changes vs the design file (behaviour of the drawing is unchanged):
// - imports three@0.180.0 from npm, typed;
// - pixel ratio capped at min(devicePixelRatio, 2) (1.5 on narrow screens);
// - the render loop STOPS (no requestAnimationFrame) while off-screen or while the tab is hidden, and in
//   reduced-motion mode it only draws the frames it needs, then stops;
// - dispose() frees renderer, geometries, materials, textures, observers and listeners;
// - the canvas font is passed in (next/font gives Gabarito a generated family name).
import * as T from "three";

export type SceneMode = "replay" | "join" | "round";

type Spring = { v: number; to: number; s: number };
type Capsule = {
  g: T.Group;
  body: T.Group;
  hinge: T.Group;
  coin: T.Group;
  band: T.Mesh;
  open: Spring;
  sq: Spring;
  pop: Spring;
  fall?: number;
  fv?: number;
  /** Size multiplier (smaller capsules in big live rounds). */
  base?: number;
  t: string;
  set(t: string): void;
};

/** A projected box on the canvas, in CSS px from the canvas' top-left corner. */
export type ScreenBox = { x: number; y: number; w: number; h: number };

export type SceneApi = {
  /**
   * Replaces the capsules of `k`. rows (round only): capsules per row, BACK row first (lib/live-round.ts
   * capsuleRows). The round layout is then fitted to the canvas (see fitRound) and fitted again on every resize.
   */
  people(k: SceneMode, list: string[], rows?: number[]): void;
  mode(k: SceneMode): void;
  open(k: SceneMode, i: number, on: boolean, text?: string | null): void;
  stamp(k: SceneMode, i: number): void;
  drop(k: SceneMode): void;
  busy(on: boolean | number): void;
  hop(b: number): void;
  win(b: number): void;
  pay(): void;
  size(): void;
  spots(k: SceneMode): [number, number][];
  attach(el: HTMLElement): void;
  place: (() => void) | null;
  dist: number;
  /** Frames drawn so far (tests use it to check reduced motion stops drawing). */
  frames(): number;
  /** True while a frame is requested and not drawn yet (a loaded browser can hold it back for seconds; tests wait it out). */
  looping(): boolean;
  /** Where the capsules (with their row, 0 = back) and the price labels are drawn right now (tests measure layout). */
  boxes(k: SceneMode): { capsules: (ScreenBox & { row: number })[]; labels: (ScreenBox & { text: string })[] };
  /** Called when the round capsules have landed and stopped moving (true) or start moving again (false). */
  onSettle: ((settled: boolean) => void) | null;
  /** Paused (e.g. its tab is not shown): the render loop stops and draws nothing until unpaused. */
  pause(on: boolean): void;
  dispose(): void;
};

export function makeScene(canvas: HTMLCanvasElement, calm: boolean, fontFamily = "Gabarito, Inter, sans-serif"): SceneApi {
  const gl = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  const cap = window.innerWidth < 600 ? 1.5 : 2;
  gl.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap));
  gl.toneMapping = T.NeutralToneMapping;
  gl.toneMappingExposure = 1.06;
  gl.shadowMap.enabled = true;
  gl.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene(),
    cam = new T.PerspectiveCamera(28, 1, 0.1, 100);

  // Soft studio reflections, drawn in code so no image has to load.
  const env = new T.Scene(),
    glow = (c: string, k: number, x: number, y: number, z: number, w: number, h: number) => {
      const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(c).multiplyScalar(k), side: T.DoubleSide }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
  env.add(new T.Mesh(new T.SphereGeometry(20, 24, 16), new T.MeshBasicMaterial({ color: "#c4c6c8", side: T.BackSide })));
  glow("#ffffff", 7, 0, 9, 3, 9, 3);
  glow("#ffffff", 5, -9, 4, 5, 2.4, 8);
  glow("#eef0f2", 4, 9, 3, 4, 2, 8);
  glow("#8b8e92", 1.2, 0, -8, 0, 20, 20);
  const pm = new T.PMREMGenerator(gl);
  const envRT = pm.fromScene(env, 0.03);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.75;

  const sun = new T.DirectionalLight("#ffffff", 2.5);
  sun.position.set(-4, 10, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 7;
  sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -6 });
  scene.add(sun);
  const floor = new T.Mesh(new T.PlaneGeometry(60, 40), new T.ShadowMaterial({ color: "#0c0d0e", opacity: 0.3 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  /** Text texture (256 px square). `glyph`, if given, receives the drawn text's box in canvas px (+2 px). */
  const words = (text: string, ink: string, size = 150, glyph?: { l: number; r: number; t: number; b: number }) => {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const x = c.getContext("2d")!;
    x.fillStyle = ink;
    x.textAlign = "center";
    x.textBaseline = "middle";
    const s = text.length > 4 ? 78 : text.length > 3 ? size * 0.66 : size * 0.8;
    x.font = `800 ${s}px ${fontFamily}`;
    x.fillText(text, 128, 138);
    if (glyph) {
      const m = x.measureText(text);
      const asc = m.actualBoundingBoxAscent || s * 0.75,
        desc = m.actualBoundingBoxDescent || s * 0.25;
      Object.assign(glyph, {
        l: 128 - (m.actualBoundingBoxLeft || m.width / 2) - 2,
        r: 128 + (m.actualBoundingBoxRight || m.width / 2) + 2,
        t: 138 - asc - 2,
        b: 138 + desc + 2,
      });
    }
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  };
  const shell = new T.MeshPhysicalMaterial({ color: "#141516", roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.04, side: T.DoubleSide });
  const lining = new T.MeshStandardMaterial({ color: "#f3f4f5", roughness: 0.55, side: T.BackSide });
  const gold = new T.MeshPhysicalMaterial({ color: "#f1f2f3", metalness: 0.35, roughness: 0.2, clearcoat: 1, emissive: "#ffffff", emissiveIntensity: 0.1 });
  const lipMat = new T.MeshStandardMaterial({ color: "#f3f4f5", side: T.DoubleSide });
  const R = 0.78,
    half = (low: boolean) => {
      const g = new T.Group(),
        a = low ? Math.PI / 2 : 0;
      const o = new T.Mesh(new T.SphereGeometry(R, 56, 28, 0, 7, a, Math.PI / 2), shell),
        i = new T.Mesh(new T.SphereGeometry(R * 0.93, 40, 20, 0, 7, a, Math.PI / 2), lining),
        lip = new T.Mesh(new T.RingGeometry(R * 0.93, R, 56), lipMat);
      lip.rotation.x = Math.PI / 2;
      o.castShadow = o.receiveShadow = true;
      g.add(o, i, lip);
      return g;
    };

  const spring = (v: number): Spring => ({ v, to: v, s: 0 }),
    step = (p: Spring, dt: number, k = 120, d = 15) => {
      if (calm) {
        p.v = p.to;
        return;
      }
      p.s += ((p.to - p.v) * k - p.s * d) * dt;
      p.v += p.s * dt;
    };
  function capsule(text: string): Capsule {
    const g = new T.Group(),
      body = new T.Group(),
      hinge = new T.Group(),
      lid = half(false);
    body.position.y = R;
    g.add(body);
    body.add(half(true));
    hinge.position.z = -R;
    lid.position.z = R;
    hinge.add(lid);
    body.add(hinge);
    const band = new T.Mesh(new T.TorusGeometry(R * 1.012, 0.045, 16, 72), gold);
    band.rotation.x = Math.PI / 2;
    body.add(band);
    const coin = new T.Group(),
      disc = new T.Mesh(new T.CylinderGeometry(0.5, 0.5, 0.1, 56), gold),
      rim = new T.Mesh(new T.TorusGeometry(0.5, 0.05, 14, 56), gold);
    disc.rotation.x = Math.PI / 2;
    disc.castShadow = true;
    const face = new T.MeshBasicMaterial({ transparent: true, map: words(text, "#0d0e0f") }),
      f = new T.Mesh(new T.PlaneGeometry(0.88, 0.88), face),
      b = f.clone();
    f.position.z = 0.054;
    b.position.z = -0.054;
    b.rotation.y = Math.PI;
    coin.add(disc, rim, f, b);
    body.add(coin);
    return {
      g,
      body,
      hinge,
      coin,
      band,
      open: spring(0),
      sq: spring(0),
      pop: spring(1),
      set(t: string) {
        if (t === this.t) return;
        this.t = t;
        face.map?.dispose();
        face.map = words(t, "#0d0e0f");
        face.needsUpdate = true;
      },
      t: text,
    };
  }
  const pillar = (i: number) => {
    const h = 0.42 + i * 0.3,
      r = 0.54,
      p = [new T.Vector2(0, 0), new T.Vector2(r, 0)];
    for (let a = 0; a <= 8; a++) {
      const q = (a / 8) * (Math.PI / 2);
      p.push(new T.Vector2(r - 0.1 + Math.cos(q) * 0.1, h - 0.1 + Math.sin(q) * 0.1));
    }
    p.push(new T.Vector2(0, h));
    const m = new T.Mesh(
      new T.LatheGeometry(p, 56),
      new T.MeshPhysicalMaterial({ color: "#ffffff", roughness: 0.32, clearcoat: 0.8, side: T.DoubleSide, emissive: "#ffffff", emissiveIntensity: 0.14 }),
    );
    m.castShadow = m.receiveShadow = true;
    m.position.set((i - 3.5) * 1.27, 0, -1.75);
    const g = { l: 0, r: 256, t: 0, b: 256 },
      text = (i + 1) * 5 + "¢";
    const t = new T.Mesh(new T.PlaneGeometry(1.24, 1.24), new T.MeshBasicMaterial({ map: words(text, "#0d0e0f", 158, g), transparent: true }));
    t.material.depthWrite = false;
    t.position.set(m.position.x, h + 0.42, m.position.z);
    // The drawn text inside the label plane, in plane units (1.24 per 256 px; y up), for layout and tests.
    const k = 1.24 / 256;
    const glyph = { l: (g.l - 128) * k, r: (g.r - 128) * k, t: (128 - g.t) * k, b: (128 - g.b) * k };
    return { m, t, h, lit: spring(0), x: m.position.x, glyph, text };
  };

  const rows: Record<SceneMode, T.Group> = { replay: new T.Group(), join: new T.Group(), round: new T.Group() };
  for (const k in rows) scene.add(rows[k as SceneMode]);
  const stairs = new T.Group(),
    P = [...Array(8)].map((_, i) => pillar(i));
  P.forEach((p) => stairs.add(p.m, p.t));
  scene.add(stairs);
  const ball = new T.Mesh(new T.SphereGeometry(0.34, 40, 24), gold);
  ball.castShadow = true;
  stairs.add(ball);
  const set: Record<SceneMode, Capsule[]> = { replay: [], join: [capsule("15¢")], round: [] };
  for (const c of set.join) rows.join.add(c.g);
  const base = new T.Color("#ffffff"),
    hot = new T.Color("#17181a");
  const B: { b: number; from: T.Vector3 | null; to: T.Vector3 | null; t: number; show: boolean } = { b: 0, from: null, to: null, t: 1, show: false };
  const pearls: { m: T.Mesh; a: T.Vector3; z: T.Vector3; t: number; c: Capsule }[] = [],
    pearl = new T.MeshPhysicalMaterial({ color: "#ffffff", roughness: 0.12, clearcoat: 1 });
  const pearlGeo = new T.SphereGeometry(0.2, 24, 16);
  const spot = (b: number) => new T.Vector3(P[b - 1].x, P[b - 1].h + 0.34, -1.75);
  let mode: SceneMode = "replay",
    mx = 0,
    my = 0,
    seen = true,
    W = 1,
    H = 1,
    last = 0,
    busy = 0,
    need = 2,
    frames = 0,
    raf = 0,
    dead = false,
    paused = false;

  /** Frees the geometries, materials and textures used only by `o` (shared materials are kept). */
  const shared = new Set<unknown>([shell, lining, gold, lipMat]);
  const freeObject = (o: T.Object3D) =>
    o.traverse((x) => {
      const m = x as T.Mesh;
      m.geometry?.dispose();
      const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
      for (const mat of mats) {
        if (shared.has(mat)) continue;
        (mat as T.MeshBasicMaterial).map?.dispose();
        mat.dispose();
      }
    });

  /** Start the loop if it should run. Every state change calls this. */
  const wake = () => {
    if (dead || raf || paused || !seen || document.hidden) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  const touch = () => {
    need = 2;
    wake();
  };

  // ------------------------------------------------------------------ Live round layout (balanced rows, fitted)
  // Rows of capsules stand in front of the stairs, the back row first. The camera looks down at ROUND_UP, so each
  // row in front is drawn lower on the screen. fitRound() pushes the rows forward / apart until, as drawn on THIS
  // canvas, no capsule touches another capsule or a price label (lit or not), then moves the camera so capsules,
  // labels and stairs all fit inside the canvas with a margin. It runs again on every resize (phone rotation).
  const ROUND_UP = 0.55;
  /** Capsule silhouette radius (shell + gold band), before scaling. */
  const CAPSULE_RADIUS = R * 1.012 + 0.05;
  const RL = { rows: [] as number[], s: 1, gap: 2, zBack: 0.6, dz: 3, d: 30, ty: 1.2, tz: 2 };
  const tanHalf = () => Math.tan((cam.fov * Math.PI) / 360);
  const roundCamera = (d: number, ty: number, tz: number) => {
    cam.position.set(0, ty + d * Math.sin(ROUND_UP), tz + d * Math.cos(ROUND_UP));
    cam.lookAt(0, ty, tz);
    cam.updateMatrixWorld();
  };
  const pv = new T.Vector3(),
    fwd = new T.Vector3();
  /** Screen box (CSS px) of a sphere at (x, y, z) with radius r, for the current camera. */
  const sphereBox = (x: number, y: number, z: number, r: number): ScreenBox => {
    cam.getWorldDirection(fwd);
    const depth = Math.max(0.01, pv.set(x, y, z).sub(cam.position).dot(fwd));
    pv.set(x, y, z).project(cam);
    const ry = (r / (depth * tanHalf())) * (H / 2) * 1.03,
      rx = ry; // same px radius both ways (square pixels)
    const cx = ((pv.x + 1) / 2) * W,
      cy = ((1 - pv.y) / 2) * H;
    return { x: cx - rx, y: cy - ry, w: 2 * rx, h: 2 * ry };
  };
  /** Screen box of the TEXT on a price label, with the label centre at height y and scale sc. */
  const labelBox = (p: (typeof P)[number], y: number, sc: number): ScreenBox => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const gx of [p.glyph.l, p.glyph.r])
      for (const gy of [p.glyph.t, p.glyph.b]) {
        pv.set(p.x + gx * sc, y + gy * sc, -1.75).project(cam);
        const sx = ((pv.x + 1) / 2) * W,
          sy = ((1 - pv.y) / 2) * H;
        x0 = Math.min(x0, sx);
        x1 = Math.max(x1, sx);
        y0 = Math.min(y0, sy);
        y1 = Math.max(y1, sy);
      }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  const hit = (a: ScreenBox, b: ScreenBox, pad: number) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
  /** Planned capsule centres (x, z) and row, from RL. */
  const plan = () => {
    const out: { x: number; z: number; row: number }[] = [];
    RL.rows.forEach((n, r) => {
      for (let j = 0; j < n; j++) out.push({ x: (j - (n - 1) / 2) * RL.gap, z: RL.zBack + r * RL.dz, row: r });
    });
    return out;
  };
  /** Everything the camera must keep inside the canvas: capsules (with their bob), labels lit and unlit, stair feet. */
  const roundBoxes = () => {
    const r = CAPSULE_RADIUS * RL.s + 0.04,
      cy = R * RL.s + 0.04;
    const caps = plan().map((q) => ({ ...sphereBox(q.x, cy, q.z, r), row: q.row }));
    const labels = P.flatMap((p) => [labelBox(p, p.h + 0.42, 1), labelBox(p, p.h + 1.14, 1.3)]);
    const feet = P.flatMap((p) =>
      [-0.54, 0.54].map((dx) => {
        pv.set(p.x + dx, 0, -1.75 + 0.54).project(cam);
        const sx = ((pv.x + 1) / 2) * W,
          sy = ((1 - pv.y) / 2) * H;
        return { x: sx, y: sy, w: 0, h: 0 };
      }),
    );
    return { caps, labels, feet };
  };
  /** Camera distance + target so every box fits inside the canvas minus the margins. */
  const fitCamera = () => {
    const mx = Math.max(14, W * 0.04),
      my = Math.max(12, H * 0.05);
    const lastZ = RL.zBack + (RL.rows.length - 1) * RL.dz;
    RL.tz = (-1.75 + Math.max(lastZ, 0)) / 2;
    const bounds = () => {
      const b = roundBoxes();
      const all = [...b.caps, ...b.labels, ...b.feet];
      return {
        x0: Math.min(...all.map((q) => q.x)),
        x1: Math.max(...all.map((q) => q.x + q.w)),
        y0: Math.min(...all.map((q) => q.y)),
        y1: Math.max(...all.map((q) => q.y + q.h)),
      };
    };
    const fits = (d: number) => {
      roundCamera(d, RL.ty, RL.tz);
      const b = bounds();
      return b.x0 >= mx && b.x1 <= W - mx && b.y0 >= my && b.y1 <= H - my;
    };
    for (let pass = 0; pass < 4; pass++) {
      let lo = 4,
        hi = 400;
      if (!fits(hi)) hi = 2000;
      for (let i = 0; i < 34; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) hi = mid;
        else lo = mid;
      }
      RL.d = hi;
      roundCamera(RL.d, RL.ty, RL.tz);
      // Centre the content vertically: move the target by the off-centre amount (screen px -> world units).
      const b = bounds();
      const off = (b.y0 + b.y1) / 2 - H / 2;
      if (Math.abs(off) < 1) break;
      RL.ty -= (off / (H / 2)) * RL.d * tanHalf() * 0.9;
    }
    roundCamera(RL.d, RL.ty, RL.tz);
  };
  function fitRound() {
    const n = RL.rows.length;
    // Scale and spacing: the widest row fits the stairs' width; a 3-row layout uses slightly smaller capsules.
    const widest = Math.max(1, ...RL.rows);
    RL.s = Math.min(1, 10.2 / (widest * 2.05), n >= 3 ? 0.82 : 1);
    RL.gap = 2.05 * RL.s;
    const r = CAPSULE_RADIUS * RL.s + 0.04;
    RL.zBack = 0.4;
    RL.dz = (2 * r + 0.1) / Math.sin(ROUND_UP);
    RL.ty = 1.2;
    if (W > 1 && H > 1 && n > 0) {
      for (let i = 0; i < 80; i++) {
        fitCamera();
        const b = roundBoxes();
        const pad = 4;
        const onLabel = b.caps.some((c) => b.labels.some((l) => hit(c, l, pad)));
        const onCapsule = b.caps.some((c, ci) => b.caps.some((o, oi) => oi > ci && o.row !== c.row && hit(c, o, pad)));
        if (!onLabel && !onCapsule) break;
        if (onLabel) RL.zBack += 0.15;
        if (onCapsule) RL.dz += 0.15;
      }
    }
    if (n === 0 || W <= 1 || H <= 1) fitCamera();
    const q = plan();
    set.round.forEach((c, i) => {
      if (!q[i]) return;
      c.g.position.x = q[i].x;
      c.g.position.z = q[i].z;
      c.g.scale.setScalar(RL.s);
      c.base = RL.s;
    });
    if (mode === "round") {
      // Wider shadow box so the front rows keep their shadows.
      Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14 });
      sun.shadow.camera.updateProjectionMatrix();
    }
  }
  let settledNow: boolean | null = null;
  const setSettled = (v: boolean) => {
    if (settledNow === v) return;
    settledNow = v;
    api.onSettle?.(v);
  };

  const api: SceneApi = {
    people(k, list, rowSizes) {
      // Calling people() again replaces the capsules: the old ones are removed and freed.
      for (const c of set[k]) {
        rows[k].remove(c.g);
        freeObject(c.g);
      }
      set[k] = list.map((p, i) => {
        const c = capsule(p);
        c.g.position.set((i - (list.length - 1) / 2) * 2.1, 0, 1.35); // replay / join: one row (design spacing)
        rows[k].add(c.g);
        return c;
      });
      if (k === "round") {
        // Balanced rows (back row first); anything that does not add up falls back to one row per 4.
        const ok = rowSizes && rowSizes.reduce((a, b) => a + b, 0) === list.length && rowSizes.every((r) => r > 0);
        RL.rows = ok ? rowSizes.slice() : Array.from({ length: Math.ceil(list.length / 4) }, (_, r) => Math.min(4, list.length - r * 4));
        fitRound();
        setSettled(false);
      }
      touch();
    },
    mode(k) {
      mode = k;
      for (const r in rows) rows[r as SceneMode].visible = r === k;
      stairs.visible = k !== "join";
      ball.visible = k === "replay" && B.show;
      api.size();
      touch();
    },
    open(k, i, on, text) {
      const c = set[k][i];
      if (text) c.set(text);
      c.open.to = on ? 1 : 0;
      touch();
    },
    stamp(k, i) {
      const c = set[k][i];
      if (!calm) {
        c.sq.s = -5;
        c.pop.v = 1.7;
      }
      touch();
    },
    drop(k) {
      if (!calm)
        set[k].forEach((c, i) => {
          c.fall = 3 + i * 0.9;
          c.fv = 0;
        });
      if (k === "round" && !calm && set[k].length) setSettled(false);
      touch();
    },
    busy(on) {
      busy = on ? 1 : 0;
      touch();
    },
    hop(b) {
      P.forEach((p) => (p.lit.to = 0));
      if (!b) {
        B.show = ball.visible = false;
        B.b = 0;
        touch();
        return;
      }
      B.from = B.b ? spot(B.b) : spot(1).add(new T.Vector3(-1.6, 2.6, 0));
      B.to = spot(b);
      B.b = b;
      B.t = calm ? 1 : 0;
      B.show = true;
      ball.visible = mode === "replay";
      touch();
    },
    win(b) {
      P.forEach((p, i) => (p.lit.to = i === b - 1 ? 1 : 0));
      touch();
    },
    pay() {
      if (calm || !B.b) return;
      const a = spot(B.b);
      set.replay.forEach((c, i) => {
        const m = new T.Mesh(pearlGeo, pearl);
        m.castShadow = true;
        scene.add(m);
        pearls.push({ m, a, z: c.g.position.clone().setY(R * 2), t: -i * 0.07, c });
      });
      touch();
    },
    size() {
      const e = canvas.parentElement;
      W = e?.clientWidth || 1;
      H = e?.clientHeight || 1;
      gl.setSize(W, H, false);
      cam.aspect = W / H;
      if (mode === "round") {
        cam.updateProjectionMatrix();
        fitRound(); // rotate / resize: the rows are fitted to the new shape
        touch();
        return;
      }
      const wide = mode === "join" ? 2.7 : 10.9,
        tall = mode === "join" ? 3.1 : 5.5,
        t = Math.tan((cam.fov * Math.PI) / 360);
      api.dist = Math.max(wide / 2 / (t * cam.aspect), tall / 2 / t) + 1.4;
      cam.updateProjectionMatrix();
      touch();
    },
    spots(k) {
      const v = new T.Vector3();
      return set[k].map((c) => {
        v.copy(c.g.position).setY(-0.12).setZ(c.g.position.z + 0.7).project(cam);
        return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H] as [number, number];
      });
    },
    attach(el) {
      ro.disconnect();
      el.prepend(canvas);
      ro.observe(el);
      io.disconnect();
      io.observe(canvas);
      api.size();
    },
    place: null,
    dist: 10,
    frames: () => frames,
    looping: () => raf !== 0,
    boxes(k) {
      cam.updateMatrixWorld();
      const rowOf: number[] = [];
      RL.rows.forEach((n, r) => {
        for (let j = 0; j < n; j++) rowOf.push(r);
      });
      return {
        capsules: set[k].map((c, i) => {
          const sc = c.base ?? 1;
          return { ...sphereBox(c.g.position.x, c.g.position.y + R * sc, c.g.position.z, CAPSULE_RADIUS * sc), row: k === "round" ? (rowOf[i] ?? 0) : 0 };
        }),
        labels: stairs.visible ? P.map((p) => ({ ...labelBox(p, p.t.position.y, p.t.scale.x), text: p.text })) : [],
      };
    },
    onSettle: null,
    pause(on) {
      if (paused === on) return;
      paused = on;
      if (on) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      } else touch();
    },
    dispose() {
      dead = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      ro.disconnect();
      io.disconnect();
      removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVis);
      const seenObj = new Set<unknown>();
      const free = (o: T.Object3D) =>
        o.traverse((x) => {
          const m = x as T.Mesh;
          if (m.geometry && !seenObj.has(m.geometry)) {
            seenObj.add(m.geometry);
            m.geometry.dispose();
          }
          const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
          for (const mat of mats) {
            if (seenObj.has(mat)) continue;
            seenObj.add(mat);
            const mm = mat as T.MeshBasicMaterial;
            mm.map?.dispose();
            mat.dispose();
          }
        });
      free(scene);
      free(env);
      pearlGeo.dispose();
      pearl.dispose();
      envRT.dispose();
      pm.dispose();
      gl.dispose();
      canvas.remove();
    },
  };
  const eye = () => {
    if (mode === "round") {
      // Fitted camera (fitRound); no pointer parallax, so the fitted layout stays exactly as checked.
      roundCamera(RL.d, RL.ty, RL.tz);
      return;
    }
    const j = mode === "join",
      d = api.dist,
      up = j ? 0.16 : 0.36;
    cam.position.set(mx * (j ? 0.7 : 1.1), (j ? 1.35 : 1) + d * Math.sin(up) - my * 0.5, d * Math.cos(up));
    cam.lookAt(0, j ? 1.2 : 1.25, 0);
  };
  function frame(now: number) {
    raf = 0;
    if (dead || paused || !seen || document.hidden) return; // paused: wake() restarts the loop
    if (calm && need-- <= 0) return; // reduced motion: only the frames a state change needs
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.033, (now - last) / 1000 || 0.016),
      s = now / 1000;
    last = now;
    for (const [i, c] of set[mode].entries()) {
      step(c.open, dt, 90, 12);
      step(c.sq, dt, 190, 11);
      step(c.pop, dt, 160, 13);
      const o = c.open.v,
        q = 1 + c.sq.v * 0.22;
      if (c.fall && c.fall > 0) {
        c.fv = (c.fv ?? 0) + 26 * dt;
        c.fall -= c.fv * dt;
        if (c.fall <= 0) {
          c.fall = 0;
          c.sq.s = -7;
        }
      }
      c.g.position.y = (c.fall || 0) + (calm ? 0 : Math.sin(s * 1.3 + i * 0.9) * 0.035 + 0.04) + (busy && mode === "join" ? Math.abs(Math.sin(s * 5)) * 0.16 : 0);
      const sc = c.base ?? 1;
      c.g.scale.set(sc / Math.sqrt(q), sc * q, sc / Math.sqrt(q));
      c.body.rotation.y = calm ? 0 : Math.sin(s * 0.6 + i) * 0.09 + (busy && mode === "join" ? Math.sin(s * 9) * 0.06 : 0);
      c.hinge.rotation.x = -o * 1.95;
      c.coin.position.y = -0.1 + o * 1.02;
      c.coin.scale.setScalar(0.6 + Math.max(0, o) * 0.62);
      c.coin.rotation.y = calm ? 0 : (1 - Math.min(1, o)) * 3.1 + Math.sin(s * 1.1) * 0.16;
      c.coin.visible = o > 0.02;
      c.band.scale.setScalar(c.pop.v);
    }
    for (const p of P) {
      step(p.lit, dt, 80, 14);
      const l = Math.max(0, Math.min(1, p.lit.v));
      const mat = p.m.material as T.MeshPhysicalMaterial;
      mat.color.lerpColors(base, hot, l);
      mat.emissiveIntensity = 0.14 * (1 - l);
      p.t.position.y = p.h + 0.42 + Math.max(0, p.lit.v) * 0.72;
      p.t.scale.setScalar(1 + Math.max(0, p.lit.v) * 0.3);
      p.t.visible = !(ball.visible && B.t < 1 && P[B.b - 1] === p);
    }
    if (B.to && B.from) {
      B.t = Math.min(1, B.t + dt / 0.3);
      ball.position.lerpVectors(B.from, B.to, B.t);
      ball.position.y += Math.sin(B.t * Math.PI) * 0.75;
      const l = B.t === 1 && !calm ? 1 + Math.sin(s * 3) * 0.02 : 1;
      ball.scale.setScalar(l);
    }
    for (let i = pearls.length; i--; ) {
      const p = pearls[i];
      p.t += dt / 1.05;
      const t = Math.max(0, Math.min(1, p.t));
      p.m.position.lerpVectors(p.a, p.z, t);
      p.m.position.y += Math.sin(t * Math.PI) * 2.1;
      p.m.scale.setScalar(t > 0.9 ? (1 - t) * 10 : Math.min(1, t * 8));
      if (p.t >= 1) {
        scene.remove(p.m);
        pearls.splice(i, 1);
        p.c.sq.s = -5;
        p.c.pop.v = 1.25;
      }
    }
    if (mode === "round") {
      const still = set.round.every((c) => !(c.fall && c.fall > 0) && Math.abs(c.sq.v) < 0.01 && Math.abs(c.sq.s) < 0.1 && Math.abs(c.pop.v - 1) < 0.01);
      setSettled(still);
    }
    eye();
    gl.render(scene, cam);
    frames++;
    if (api.place) api.place();
  }
  const onMove = (e: PointerEvent) => {
    if (calm || e.pointerType === "touch") return;
    mx += ((e.clientX / innerWidth - 0.5) * 2 - mx) * 0.12;
    my += ((e.clientY / innerHeight - 0.5) * 2 - my) * 0.12;
  };
  const onVis = () => (document.hidden ? undefined : touch());
  addEventListener("pointermove", onMove);
  document.addEventListener("visibilitychange", onVis);
  const io = new IntersectionObserver((e) => {
    seen = e[0].isIntersecting;
    if (seen) touch();
  });
  io.observe(canvas);
  const ro = new ResizeObserver(() => api.size());
  wake();
  return api;
}

/** True if this browser can create a WebGL context (checked without three, so no console error on failure). */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    const ctx = (c.getContext("webgl2") || c.getContext("webgl")) as WebGLRenderingContext | null;
    if (!ctx) return false;
    ctx.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
