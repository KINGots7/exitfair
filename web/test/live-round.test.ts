import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { ageText, capsuleSplit, countdown, liveStatus, type LiveInput } from "@/lib/live-round";
import { PUBLIC_VIEW_FUNCTIONS, readLiveRound, readReplayFacts } from "@/lib/chain";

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
  it("paying out progress = settleCursor of participantCount", () => {
    expect(liveStatus({ ...base, state: 3, winningBucket: 4, settleCursor: 3n }, 0).progress).toEqual({ done: 3, total: 7 });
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
  it("12 capsules at most on a phone, then +N more", () => {
    expect(capsuleSplit(0, true)).toEqual({ drawn: 0, more: 0 });
    expect(capsuleSplit(7, true)).toEqual({ drawn: 7, more: 0 });
    expect(capsuleSplit(30, true)).toEqual({ drawn: 12, more: 18 });
    expect(capsuleSplit(30, false)).toEqual({ drawn: 16, more: 14 });
  });
});

/** Fake client: answers the public views of a round with `n` participants and records every call. */
function fake(n: number) {
  const calls: string[] = [];
  const client = {
    async readContract({ functionName, args }: { functionName: string; args?: readonly unknown[] }) {
      calls.push(functionName);
      switch (functionName) {
        case "currentRoundId":
          return 4n;
        case "participantCount":
          return BigInt(n);
        case "participantList":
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
  return { client, calls };
}

describe("public reads only, no logs, no private handles", () => {
  for (const n of [0, 1, 7, 30])
    it(`readLiveRound with ${n} participants`, async () => {
      const f = fake(n);
      const r = await readLiveRound({ publicClient: () => f.client, walletProvider: () => null });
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
