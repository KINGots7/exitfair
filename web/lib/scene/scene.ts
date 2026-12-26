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

export type SceneApi = {
  /** Replaces the capsules of row `k`. perRow (round only): capsules per row when there are more than 6. */
  people(k: SceneMode, list: string[], perRow?: number): void;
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

  const words = (text: string, ink: string, size = 150) => {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const x = c.getContext("2d")!;
    x.fillStyle = ink;
    x.textAlign = "center";
    x.textBaseline = "middle";
    const s = text.length > 4 ? 78 : text.length > 3 ? size * 0.66 : size * 0.8;
    x.font = `800 ${s}px ${fontFamily}`;
    x.fillText(text, 128, 138);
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
    const t = new T.Mesh(new T.PlaneGeometry(1.24, 1.24), new T.MeshBasicMaterial({ map: words((i + 1) * 5 + "¢", "#0d0e0f", 158), transparent: true }));
    t.material.depthWrite = false;
    t.position.set(m.position.x, h + 0.42, m.position.z);
    return { m, t, h, lit: spring(0), x: m.position.x };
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

  const api: SceneApi = {
    people(k, list, perRow) {
      // Calling people() again replaces the row: the old capsules are removed and freed.
      for (const c of set[k]) {
        rows[k].remove(c.g);
        freeObject(c.g);
      }
      // One row (design spacing) up to 6 capsules, or when no perRow is given. Bigger live rounds: rows of
      // `perRow`, scaled to fit the same width, the first row in front.
      const many = k === "round" && perRow && list.length > 6;
      const across = many ? Math.min(perRow, list.length) : list.length;
      const gap = many ? Math.min(1.75, 10.4 / across) : k === "round" ? 1.75 : 2.1;
      const scale = many ? Math.min(1, gap / 1.75) : 1;
      set[k] = list.map((p, i) => {
        const c = capsule(p);
        const row = many ? Math.floor(i / across) : 0;
        const inRow = many ? Math.min(across, list.length - row * across) : list.length;
        const col = many ? i % across : i;
        c.g.position.set((col - (inRow - 1) / 2) * gap, 0, many ? 2.1 - row * 1.55 * scale : 1.35);
        c.g.scale.setScalar(scale);
        c.base = scale;
        rows[k].add(c.g);
        return c;
      });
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
