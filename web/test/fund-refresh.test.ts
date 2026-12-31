import { describe, expect, it } from "vitest";
import { canCheckAgain, CHECK_AGAIN_TEXT, fundScreenParts, IDLE, isUpdating, refreshReducer, UPDATE_SLOW_MS, UPDATING_TEXT, type RefreshEvent, type RoundRefresh } from "@/lib/fund-refresh";
import { createLatestLoader } from "@/lib/latest-loader";

const run = (events: RefreshEvent[], s: RoundRefresh = IDLE) => events.reduce(refreshReducer, s);

describe("fund-refresh: 'Updating the round' after a Fund tx confirms", () => {
  it("texts are exact", () => {
    expect(UPDATING_TEXT).toBe("Updating the round");
    expect(CHECK_AGAIN_TEXT).toBe("Check again");
    expect(UPDATE_SLOW_MS).toBe(15_000);
  });

  it("idle: no update, nothing offered; idle ignores reads and ticks", () => {
    expect(isUpdating(IDLE)).toBe(false);
    expect(canCheckAgain(IDLE)).toBe(false);
    expect(run([{ type: "started", attempt: 1, at: 0 }, { type: "landed", attempt: 1 }, { type: "tick", at: 99_999 }])).toEqual(IDLE);
  });

  it("confirmed -> updating with no action (no 'Check again') until the fresh read lands", () => {
    const s = run([{ type: "confirmed", at: 1000 }]);
    expect(isUpdating(s)).toBe(true);
    expect(canCheckAgain(s)).toBe(false);
    const s2 = run([{ type: "started", attempt: 1, at: 1001 }], s);
    expect(isUpdating(s2)).toBe(true);
    expect(run([{ type: "landed", attempt: 1 }], s2)).toEqual(IDLE);
  });

  it("a read that started before the confirmation never ends the update", () => {
    // Attempt 1 is running (e.g. from an earlier confirmation) when a new confirmation comes in.
    let s = run([{ type: "confirmed", at: 0 }, { type: "started", attempt: 1, at: 1 }, { type: "confirmed", at: 50 }]);
    s = run([{ type: "landed", attempt: 1 }], s);
    expect(isUpdating(s)).toBe(true);
    s = run([{ type: "started", attempt: 2, at: 51 }, { type: "landed", attempt: 1 }], s);
    expect(isUpdating(s)).toBe(true);
    expect(run([{ type: "landed", attempt: 2 }], s)).toEqual(IDLE);
  });

  it("slow: no result within 15 s -> 'Check again'; before that, only the message", () => {
    let s = run([{ type: "confirmed", at: 0 }, { type: "started", attempt: 1, at: 0 }]);
    s = run([{ type: "tick", at: UPDATE_SLOW_MS - 1 }], s);
    expect(canCheckAgain(s)).toBe(false);
    s = run([{ type: "tick", at: UPDATE_SLOW_MS }], s);
    expect(s).toMatchObject({ status: "updating", problem: "slow" });
    expect(canCheckAgain(s)).toBe(true);
    expect(isUpdating(s)).toBe(true);
  });

  it("the slow limit can be shortened (test hook)", () => {
    const s = run([{ type: "confirmed", at: 0 }, { type: "started", attempt: 1, at: 0 }, { type: "tick", at: 2000, slowMs: 2000 }]);
    expect(canCheckAgain(s)).toBe(true);
  });

  it("failed read -> 'Check again' at once", () => {
    const s = run([{ type: "confirmed", at: 0 }, { type: "started", attempt: 1, at: 0 }, { type: "failed", attempt: 1 }]);
    expect(s).toMatchObject({ status: "updating", problem: "failed" });
    expect(canCheckAgain(s)).toBe(true);
  });

  it("'Check again' starts a new read: the message stays, the button goes, the timer restarts; it can then land", () => {
    let s = run([{ type: "confirmed", at: 0 }, { type: "started", attempt: 1, at: 0 }, { type: "failed", attempt: 1 }]);
    s = run([{ type: "started", attempt: 2, at: 20_000 }], s);
    expect(isUpdating(s)).toBe(true);
    expect(canCheckAgain(s)).toBe(false);
    expect(run([{ type: "tick", at: 20_000 + UPDATE_SLOW_MS - 1 }], s)).toBe(s);
    // The old read failing or landing late does not count; the new one does.
    expect(run([{ type: "failed", attempt: 1 }], s)).toBe(s);
    expect(run([{ type: "landed", attempt: 1 }], s)).toBe(s);
    expect(run([{ type: "landed", attempt: 2 }], s)).toEqual(IDLE);
  });

  it("slow then the same read lands -> the next step", () => {
    const s = run([{ type: "confirmed", at: 0 }, { type: "started", attempt: 1, at: 0 }, { type: "tick", at: 16_000 }]);
    expect(canCheckAgain(s)).toBe(true);
    expect(run([{ type: "landed", attempt: 1 }], s)).toEqual(IDLE);
  });

  it("reset (wallet switch) ends the update", () => {
    expect(run([{ type: "confirmed", at: 0 }, { type: "reset" }])).toEqual(IDLE);
  });
});

describe("latest-loader onSettle (used to know when a fresh round read has landed)", () => {
  it("reports the newest read's id and result; a superseded read never reports", async () => {
    const settled: [number, boolean][] = [];
    const resolvers: ((v: string) => void)[] = [];
    const rejecters: ((e: unknown) => void)[] = [];
    const l = createLatestLoader(
      () =>
        new Promise<string>((a, b) => {
          resolvers.push(a);
          rejecters.push(b);
        }),
      () => {},
      { onSettle: (id, ok) => settled.push([id, ok]) },
    );
    expect(l.reload("manual")).toBe(1);
    expect(l.reload("manual")).toBe(2);
    resolvers[0]("old");
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toEqual([]);
    rejecters[1](new Error("down"));
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toEqual([[2, false]]);
    l.reload("manual");
    resolvers[2]("fresh");
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toEqual([
      [2, false],
      [3, true],
    ]);
    l.dispose();
  });
});

describe("fund-refresh: what the screen shows while updating", () => {
  it("idle: the 'Next:' line, the step and the round details show; no updating state", () => {
    expect(fundScreenParts(IDLE)).toEqual({ next: true, step: true, roundDetails: true, updating: false, checkAgain: false });
  });

  it("updating (waiting, slow, failed, and while 'Check again' reads): no 'Next:' line, no old step, no round details", () => {
    const waiting = run([{ type: "confirmed", at: 0 }, { type: "started", attempt: 1, at: 1 }]);
    const slow = run([{ type: "tick", at: 1 + UPDATE_SLOW_MS }], waiting);
    const failed = run([{ type: "failed", attempt: 1 }], waiting);
    const again = run([{ type: "started", attempt: 2, at: 50 }], failed);
    for (const [s, checkAgain] of [
      [waiting, false],
      [slow, true],
      [failed, true],
      [again, false],
    ] as const)
      expect(fundScreenParts(s)).toEqual({ next: false, step: false, roundDetails: false, updating: true, checkAgain });
  });

  it("the fresh read lands: back to the full screen (the new step)", () => {
    const s = run([{ type: "confirmed", at: 0 }, { type: "started", attempt: 1, at: 1 }, { type: "failed", attempt: 1 }, { type: "started", attempt: 2, at: 2 }, { type: "landed", attempt: 2 }]);
    expect(fundScreenParts(s)).toEqual(fundScreenParts(IDLE));
  });
});
