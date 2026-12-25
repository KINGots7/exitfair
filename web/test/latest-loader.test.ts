import { afterEach, describe, expect, it, vi } from "vitest";
import { createLatestLoader, SLOW_NOTICE_MS, type LoadState } from "@/lib/latest-loader";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

function harness() {
  const reads: ReturnType<typeof deferred<string>>[] = [];
  let state: LoadState<string> = { value: null, error: null, loading: false, slow: false };
  const l = createLatestLoader(
    () => {
      const d = deferred<string>();
      reads.push(d);
      return d.promise;
    },
    (p) => (state = { ...state, ...p }),
  );
  return { l, reads, get: () => state };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.useRealTimers());

describe("createLatestLoader", () => {
  it("interval polls never overlap a running read", async () => {
    const h = harness();
    expect(h.l.reload("manual")).toBe(1);
    expect(h.l.reload("poll")).toBeNull();
    expect(h.l.reload("poll")).toBeNull();
    expect(h.reads).toHaveLength(1);
    h.reads[0].resolve("r1");
    await flush();
    expect(h.l.reload("poll")).toBe(2);
    expect(h.reads).toHaveLength(2);
  });

  it("an older slow read finishing after a newer one is ignored (newer state kept)", async () => {
    const h = harness();
    h.l.reload("manual"); // #1, slow
    h.l.reload("manual"); // #2 (Try again)
    h.reads[1].resolve("new");
    await flush();
    expect(h.get().value).toBe("new");
    h.reads[0].resolve("old");
    await flush();
    expect(h.get().value).toBe("new");
    // and an old failure cannot overwrite either
    h.l.reload("manual"); // #3
    h.l.reload("manual"); // #4
    h.reads[3].resolve("newest");
    await flush();
    h.reads[2].reject(new Error("old failure"));
    await flush();
    expect(h.get()).toMatchObject({ value: "newest", error: null, loading: false });
  });

  it("an older read finishing first does not end the newer read's loading state", async () => {
    const h = harness();
    h.l.reload("manual");
    h.l.reload("manual");
    h.reads[0].resolve("old");
    await flush();
    expect(h.get()).toMatchObject({ value: null, loading: true });
  });

  it("Try again shows loading at once (synchronously) and clears the old error", async () => {
    const h = harness();
    h.l.reload("manual");
    h.reads[0].reject(new Error("RPC down"));
    await flush();
    expect(h.get()).toMatchObject({ error: "RPC down", loading: false });
    h.l.reload("manual");
    expect(h.get()).toMatchObject({ error: null, loading: true, slow: false }); // no await needed
  });

  it("after 5 s still loading, slow turns true; it is reset when the read settles", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.l.reload("manual");
    await vi.advanceTimersByTimeAsync(SLOW_NOTICE_MS - 10);
    expect(h.get().slow).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(h.get().slow).toBe(true);
    h.reads[0].resolve("ok");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.get()).toMatchObject({ value: "ok", slow: false, loading: false });
  });

  it("nothing is written after dispose", async () => {
    const h = harness();
    h.l.reload("manual");
    h.l.dispose();
    h.reads[0].resolve("late");
    await flush();
    expect(h.get().value).toBeNull();
    expect(h.l.reload("manual")).toBeNull();
  });
});
