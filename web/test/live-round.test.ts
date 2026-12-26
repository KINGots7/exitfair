import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { ageText, capsuleRows, capsuleSplit, countdown, liveStatus, type LiveInput } from "@/lib/live-round";
import { PUBLIC_VIEW_FUNCTIONS, readLiveRound, readReplayFacts, type ParticipantCache } from "@/lib/chain";

const base: LiveInput = { id: 5n, state: 1, deadline: 2_000n, winningBucket: 0, settleCursor: 0n, participantCount: 7n };

describe("liveStatus maps the contract state to words", () => {
  const cases: [Partial<LiveInput>, number, string, string, string | null][] = [
    [{ id: 0n, state: 0 }, 1000, "none", "No round yet", null],
    [{ state: 1 }, 1000, "open", "Open", null],
    [{ state: 1 }, 2000, "joining-closed", "Joining closed", null],
    [{ state: 2 }, 3000, "finding-price", "Finding the price", null],
    [{ state: 3, winningBucket: 4, settleCursor: 3n }, 3000, "paying-out", "Paying out", "Round price: 20¢. Sales volume is private."],
    [{ state: 4, winningBucket: 2 }, 3000, "finished", "Finished", "Round price: 10¢. Sales volume is private."],
    [{ state: 4, winningBucket: 0 }, 3000, "no-price", "No price this round", null],
    [{ state: 5 }, 3000, "cancelled", "Cancelled", null],
  ];
  for (const [patch, now, key, label, price] of cases)
    it(key, () => {
      const s = liveStatus({ ...base, ...patch }, now);
      expect(s.key).toBe(key);
      expect(s.label).toBe(label);
      expect(s.price).toBe(price);
      expect(`${s.title} ${s.detail} ${s.label}`).not.toMatch(/\bsold\b|\bcleared\b/i);
    });
  it("paying out progress = settleCursor of participantCount, worded as people processed", () => {
    const s = liveStatus({ ...base, state: 3, winningBucket: 4, settleCursor: 3n }, 0);
    expect(s.progress).toEqual({ done: 3, total: 7 });
    expect(s.detail).toContain("3 of 7 people processed.");
    expect(s.detail).not.toMatch(/Everyone gets a transfer|transfers sent/);
  });
  it("finished says 'Payouts are finished.'", () => {
    const s = liveStatus({ ...base, state: 4, winningBucket: 2 }, 0);
    expect(s.detail).toBe("Payouts are finished.");
    expect(s.detail).not.toContain("Every participant got a transfer");
  });
});

describe("helpers", () => {
  it("countdown", () => {
    expect(countdown(3723n, 0)).toBe("01:02:03");
    expect(countdown(90_061n, 0)).toBe("1d 01:01:01");
    expect(countdown(10n, 20)).toBe("00:00:00");
  });
  it("ageText", () => {
    expect(ageText(0, 500)).toBe("Updated just now");
    expect(ageText(0, 32_000)).toBe("Updated 32 s ago");
    expect(ageText(0, 300_000)).toBe("Updated 5 min ago");
  });
  it("balanced capsule rows, back row first, rows differ by at most 1 (7 = 4 + 3)", () => {
    expect(capsuleRows(0, true)).toEqual([]);
    expect(capsuleRows(3, true)).toEqual([3]);
    expect(capsuleRows(4, false)).toEqual([4]);
    for (const phone of [true, false]) {
      expect(capsuleRows(5, phone)).toEqual([3, 2]);
      expect(capsuleRows(6, phone)).toEqual([3, 3]);
      expect(capsuleRows(7, phone)).toEqual([4, 3]);
      expect(capsuleRows(8, phone)).toEqual([4, 4]);
    }
    expect(capsuleRows(12, true)).toEqual([4, 4, 4]);
    expect(capsuleRows(12, false)).toEqual([6, 6]);
    expect(capsuleRows(16, false)).toEqual([6, 5, 5]);
    for (const phone of [true, false])
      for (let n = 1; n <= (phone ? 12 : 16); n++) {
        const r = capsuleRows(n, phone);
        expect(r.reduce((a, b) => a + b, 0), `${n} total`).toBe(n);
        expect(Math.max(...r) - Math.min(...r), `${n} balanced`).toBeLessThanOrEqual(1);
        expect(Math.max(...r), `${n} row max`).toBeLessThanOrEqual(phone ? 4 : 6);
        expect([...r].sort((a, b) => b - a), `${n} larger rows at the back`).toEqual(r);
      }
  });
  it("12 capsules at most on a phone, then +N more", () => {
    expect(capsuleSplit(0, true)).toEqual({ drawn: 0, more: 0 });
    expect(capsuleSplit(7, true)).toEqual({ drawn: 7, more: 0 });
    expect(capsuleSplit(30, true)).toEqual({ drawn: 12, more: 18 });
    expect(capsuleSplit(30, false)).toEqual({ drawn: 16, more: 14 });
  });
});

/** Fake client: answers the public views of a round with `n` participants and records every call. */
function fake(n: number, opts: { round?: () => bigint; count?: () => number } = {}) {
  const calls: string[] = [];
  const indices: number[] = [];
  const client = {
    async readContract({ functionName, args }: { functionName: string; args?: readonly unknown[] }) {
      calls.push(functionName);
      switch (functionName) {
        case "currentRoundId":
          return opts.round ? opts.round() : 4n;
        case "participantCount":
          return BigInt(opts.count ? opts.count() : n);
        case "participantList":
          indices.push(Number(args![0]));
          return `0x${(Number(args![0]) + 1).toString(16).padStart(40, "0")}`;
        case "getRound":
          return { merkleRoot: "0x" + "11".repeat(32), deadline: 9n, addedBudget: 1n, priceCapBucket: 8, winningBucket: 2, state: 4, joins: 1, settleCursor: BigInt(n), rebuildCursor: 0n, winnerHandle: "0x" + "00".repeat(32) };
        default:
          throw new Error(`unexpected read ${functionName}`);
      }
    },
    async getLogs() {
      calls.push("getLogs");
      throw new Error("no logs");
    },
  } as unknown as PublicClient;
  return { client, calls, indices };
}

describe("public reads only, no logs, no private handles", () => {
  for (const n of [0, 1, 7, 30])
    it(`readLiveRound with ${n} participants`, async () => {
      const f = fake(n);
      const r = await readLiveRound({ publicClient: () => f.client, walletProvider: () => null }, new Map());
      expect(r.participants).toHaveLength(n);
      expect(r.participantCount).toBe(BigInt(n));
      expect(f.calls.filter((c) => c === "participantList")).toHaveLength(n);
      for (const c of f.calls) expect(PUBLIC_VIEW_FUNCTIONS as readonly string[]).toContain(c);
    });
  it("readReplayFacts reads Rounds 1 and 2 and the first participants", async () => {
    const f = fake(7);
    const r = await readReplayFacts(5, { publicClient: () => f.client, walletProvider: () => null });
    expect(r.participants).toHaveLength(5);
    expect(f.calls.filter((c) => c === "getRound")).toHaveLength(2);
    for (const c of f.calls) expect(PUBLIC_VIEW_FUNCTIONS as readonly string[]).toContain(c);
  });
});

describe("participant list cache (participantList only grows)", () => {
  const addr = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}`;
  it("a refresh re-reads no known index and reads only the new ones when the count grows", async () => {
    let count = 6;
    let round = 4n;
    const f = fake(0, { count: () => count, round: () => round });
    const deps = { publicClient: () => f.client, walletProvider: () => null };
    const cache: ParticipantCache = new Map();
    const a = await readLiveRound(deps, cache);
    expect(a.participants).toEqual([0, 1, 2, 3, 4, 5].map(addr));
    expect(f.indices).toEqual([0, 1, 2, 3, 4, 5]);
    // Same count: participantCount is read, no participantList at all.
    f.indices.length = 0;
    const b = await readLiveRound(deps, cache);
    expect(b.participants).toEqual(a.participants);
    expect(f.indices).toEqual([]);
    // Count grows 6 -> 8: only indices 6 and 7 are read.
    count = 8;
    const c = await readLiveRound(deps, cache);
    expect(f.indices).toEqual([6, 7]);
    expect(c.participants).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map(addr));
    // Next round (the list is global): still only new indices.
    round = 5n;
    count = 9;
    f.indices.length = 0;
    const d = await readLiveRound(deps, cache);
    expect(f.indices).toEqual([8]);
    expect(d.participants).toHaveLength(9);
  });
  it("falls back to a full read when the count shrinks or the round id goes backwards", async () => {
    let count = 5;
    let round = 4n;
    const f = fake(0, { count: () => count, round: () => round });
    const deps = { publicClient: () => f.client, walletProvider: () => null };
    const cache: ParticipantCache = new Map();
    await readLiveRound(deps, cache);
    count = 3;
    f.indices.length = 0;
    const a = await readLiveRound(deps, cache);
    expect(f.indices).toEqual([0, 1, 2]);
    expect(a.participants).toHaveLength(3);
    round = 3n;
    f.indices.length = 0;
    await readLiveRound(deps, cache);
    expect(f.indices).toEqual([0, 1, 2]);
  });
  it("a failed read does not change the cache", async () => {
    let count = 2;
    let fail = false;
    const f = fake(0, { count: () => {
      if (fail) throw new Error("rpc down");
      return count;
    } });
    const cache: ParticipantCache = new Map();
    const deps = { publicClient: () => f.client, walletProvider: () => null };
    await readLiveRound(deps, cache);
    const before = JSON.stringify([...cache.values()].map((v) => v.list));
    fail = true;
    count = 4;
    await expect(readLiveRound(deps, cache)).rejects.toThrow();
    expect(JSON.stringify([...cache.values()].map((v) => v.list))).toBe(before);
  });
});
