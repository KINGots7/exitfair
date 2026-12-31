import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { PUBLIC_VIEW_FUNCTIONS, readPayoutRound } from "@/lib/chain";
import { lastPayoutLabel } from "@/lib/format";
import { payoutRoundOf, RECEIVED_SOLD_EARLIER, receivedKept, receivedLabel, receivedNote } from "@/lib/payout-round";

// settleCursor per round as on chain: participantList is global and append-only, a no-clear round settles nobody.
const rounds = [
  { id: 1n, settleCursor: 5n }, // 5 people settled
  { id: 2n, settleCursor: 5n },
  { id: 3n, settleCursor: 0n }, // no clear: nobody settled
  { id: 4n, settleCursor: 8n }, // 3 more joined in Round 4
  { id: 5n, settleCursor: 0n }, // open
];

describe("payoutRoundOf: latest round whose settleCursor passed the person's index (= latest ParticipantSettled)", () => {
  it("an early joiner belongs to the latest settled round, skipping no-clear and open rounds", () => {
    expect(payoutRoundOf(0, rounds)).toBe(4n);
    expect(payoutRoundOf(4, rounds)).toBe(4n);
  });
  it("a Round 4 joiner is paid in Round 4, not in Rounds 1-2 (before they joined)", () => {
    expect(payoutRoundOf(5, rounds)).toBe(4n);
    expect(payoutRoundOf(7, rounds)).toBe(4n);
  });
  it("someone who joined after the last settlement has no payout yet", () => {
    expect(payoutRoundOf(8, rounds)).toBeNull();
  });
  it("a round still settling counts only the people its cursor has passed", () => {
    const mid = [...rounds.slice(0, 4), { id: 5n, settleCursor: 3n }];
    expect(payoutRoundOf(2, mid)).toBe(5n);
    expect(payoutRoundOf(3, mid)).toBe(4n);
  });
  it("unknown index or no rounds -> null", () => {
    expect(payoutRoundOf(null, rounds)).toBeNull();
    expect(payoutRoundOf(-1, rounds)).toBeNull();
    expect(payoutRoundOf(0, [])).toBeNull();
  });
});

describe("labels and the line under the values", () => {
  it("label names the round, or says no payout yet", () => {
    expect(receivedLabel(6n)).toBe("Received in Round 6");
    expect(receivedLabel(null)).toBe("Received");
    expect(lastPayoutLabel(null)).toBe("No payout yet");
    expect(lastPayoutLabel(0n)).toBe("$0");
    expect(lastPayoutLabel(1_200_000_000n)).toBe("$1,200");
  });
  it("received > $0: no extra line", () => {
    expect(receivedNote({ round: 6n, received: 1_200_000_000n, remainingClaim: 0n })).toBeNull();
    expect(receivedNote({ round: 6n, received: 300_000_000n, remainingClaim: 5_000_000n })).toBeNull();
  });
  it("claim left $0 and received $0 -> sold in an earlier round", () => {
    expect(receivedNote({ round: 6n, received: 0n, remainingClaim: 0n })).toBe(RECEIVED_SOLD_EARLIER);
    expect(RECEIVED_SOLD_EARLIER).toBe("Your claim was sold in an earlier round. That payout is in your cUSDC balance unless you've moved it.");
  });
  it("claim left > $0 and received $0 -> kept", () => {
    expect(receivedNote({ round: 6n, received: 0n, remainingClaim: 15_000_000n })).toBe("You kept your claim in Round 6.");
    expect(receivedKept(6n)).toBe("You kept your claim in Round 6.");
  });
  it("kept line names the payout round, not the round open now", () => {
    // Round 6 open, last settled for this person in Round 5: the line says Round 5, like the label.
    expect(receivedLabel(5n)).toBe("Received in Round 5");
    expect(receivedNote({ round: 5n, received: 0n, remainingClaim: 15_000_000n })).toBe("You kept your claim in Round 5.");
    expect(receivedNote({ round: 5n, received: 0n, remainingClaim: 15_000_000n })).not.toMatch(/this round|Round 6/);
  });
  it("no payout yet or values not decrypted -> no line", () => {
    expect(receivedNote({ round: null, received: null, remainingClaim: 15_000_000n })).toBeNull();
    expect(receivedNote({ round: null, received: 0n, remainingClaim: 0n })).toBeNull();
    expect(receivedNote({ round: 6n, received: 0n, remainingClaim: null })).toBeNull();
  });
});

describe("readPayoutRound: public view reads only, never logs", () => {
  const people = Array.from({ length: 6 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
  const cursors = [6n, 6n, 0n, 4n]; // Round 4 still settling, cursor at 4
  function fake() {
    const calls: string[] = [];
    const client = {
      async readContract({ functionName, args }: { functionName: string; args?: readonly bigint[] }) {
        calls.push(functionName);
        if (functionName === "currentRoundId") return 4n;
        if (functionName === "participantCount") return BigInt(people.length);
        if (functionName === "participantList") return people[Number(args![0])];
        if (functionName === "getRound") return { settleCursor: cursors[Number(args![0]) - 1] };
        throw new Error(`unexpected read ${functionName}`);
      },
      async getLogs() {
        calls.push("getLogs");
        throw new Error("no logs");
      },
    } as unknown as PublicClient;
    return { client, calls };
  }
  const deps = (c: PublicClient) => ({ publicClient: () => c, walletProvider: () => null });
  it("index below the settling cursor -> current round; above -> the last settled round; not listed -> null", async () => {
    let f = fake();
    expect(await readPayoutRound(people[1] as `0x${string}`, deps(f.client))).toBe(4n);
    expect(await readPayoutRound(people[5].toUpperCase().replace("0X", "0x") as `0x${string}`, deps(f.client))).toBe(2n);
    expect(await readPayoutRound(`0x${"ab".repeat(20)}`, deps(f.client))).toBeNull();
    f = fake();
    await readPayoutRound(people[0] as `0x${string}`, deps(f.client));
    expect(f.calls).not.toContain("getLogs");
    for (const c of f.calls) expect(PUBLIC_VIEW_FUNCTIONS as readonly string[]).toContain(c);
    expect(f.calls.filter((c) => c === "getRound")).toHaveLength(4);
  });
});
