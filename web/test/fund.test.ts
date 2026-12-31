import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getAddress, type Hex } from "viem";
import { buildTree, leafOf } from "@/lib/merkle";
import { ROUND_LEAVES, ROUND_LISTS } from "@/lib/round-leaves";
import {
  carryOver,
  durationText,
  listFile,
  MAX_TOTAL_CLAIM_UNITS,
  nextStep,
  originalClaims,
  parseBudget,
  parseClaim,
  parseDeadline,
  parseFundList,
  publishCheck,
  roundStepDone,
  toLocalInput,
  validCap,
  type FundRound,
} from "@/lib/fund";
import { classifyFundError, fundErrorView, FundFlowError, type FundErrorKind } from "@/lib/fund-errors";
import { fundCall } from "@/lib/fund-chain";
import { encodeErrorResult } from "viem";
import { exitFairAbi } from "@/lib/exitfair-abi";

const A = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d";
const B = "0x0a5AD7269A07f338398f4f18cB644F37c3D2bE9C";
const ROUND5_ROOT = "0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928";

describe("parseFundList", () => {
  it("valid lines: leaves in pasted order, total, OpenZeppelin root", () => {
    const p = parseFundList(`${A}, 1500\n\n${B}, $1000.25\n`);
    expect(p.problems).toEqual([]);
    expect(p.leaves.map((l) => [l.line, l.address, l.claim])).toEqual([
      [1, A, 15_000_000n],
      [3, B, 10_002_500n],
    ]);
    expect(p.total).toBe(25_002_500n);
    expect(p.root).toBe(buildTree([leafOf(A, 15_000_000n), leafOf(B, 10_002_500n)]).root);
  });

  it("the stored Round 5 list pasted in order gives the prepared Round 5 root", () => {
    const text = ROUND_LISTS["5"].map((l) => `${l.address}, ${Number(l.claim) / 10_000}`).join("\n");
    expect(parseFundList(text).root).toBe(ROUND5_ROOT);
  });

  it("names the line for bad addresses, duplicates, zero claims, > 4 decimals, missing comma", () => {
    const p = parseFundList([`0x123, 5`, `${A}, 0`, `${B}, 1.00001`, `${A.toLowerCase()}, 3`, `${A}, 4`, `just text`, `${A.slice(0, 41)}Z, 2`].join("\n"));
    const t = p.problems.map((x) => x.text);
    expect(t[0]).toBe('Line 1: "0x123" is not a valid address.');
    expect(t[1]).toBe("Line 2: the claim must be more than $0.");
    expect(t[2]).toBe("Line 3: the claim 1.00001 has more than 4 decimals. The smallest step is $0.0001.");
    expect(t[3]).toMatch(/^Line 4: 0x4692…3E1d is already on line 2\.$/);
    expect(t[4]).toMatch(/^Line 5: .* is already on line 2\.$/);
    expect(t[5]).toBe('Line 6: write it as "address, claim in $".');
    expect(t[6]).toMatch(/^Line 7: ".*" is not a valid address\.$/);
    expect(p.root).toBeNull();
  });

  it("rejects a wrong checksum, the zero address, non-numbers and a too-large total", () => {
    const badSum = A.replace("A6D8", "a6D8");
    expect(parseFundList(`${badSum}, 1`).problems[0].text).toMatch(/not a valid address/);
    expect(parseFundList(`0x0000000000000000000000000000000000000000, 1`).problems[0].text).toBe("Line 1: the zero address can't be on the list.");
    expect(parseFundList(`${A}, 1,500`).problems[0].text).toMatch(/is not a dollar amount/);
    expect(parseFundList(`${A}, -5`).problems[0].text).toMatch(/is not a dollar amount/);
    const big = (MAX_TOTAL_CLAIM_UNITS / 10_000n).toString();
    expect(parseFundList(`${A}, ${big}\n${B}, ${big}`).problems.at(-1)!.text).toBe("The total of all claims is too large for the contract.");
    expect(parseFundList("  \n").problems[0].text).toMatch(/Paste at least one line/);
  });

  it("parseClaim: 4 decimals is the limit", () => {
    expect(parseClaim("0.0001")).toEqual({ units: 1n });
    expect(parseClaim("$ 12.3456")).toEqual({ units: 123_456n });
    expect("problem" in parseClaim("0.00001")).toBe(true);
  });
});

describe("carry-over", () => {
  it("already-joined people keep their original claim from a verified stored list", () => {
    const orig = originalClaims(["3", "4"]);
    const p = parseFundList(`${A}, 1500\n${B}, 2000\n0xFc9a6beaB775d1FBA9b6966F9346162ea2C2FbeE, 1500`);
    const co = carryOver(p.leaves, [true, true, false], orig);
    expect(co.joinedCount).toBe(2);
    expect(co.rows.map((r) => r.original)).toEqual([15_000_000n, 10_000_000n, null]);
    expect(co.problems.map((x) => x.text)).toEqual(["Line 2: 0x0a5A…bE9C already joined with a $1,000 claim and keeps it. Write $1,000 on this line."]);
  });

  it("unknown original claim: not guessed, not a problem", () => {
    const p = parseFundList(`${A}, 2000`);
    const co = carryOver(p.leaves, [true], originalClaims([]));
    expect(co.rows[0]).toMatchObject({ joined: true, original: null });
    expect(co.problems).toEqual([]);
  });

  it("conflicting stored claims are treated as unknown", () => {
    const lists = { "1": [{ address: A as `0x${string}`, claim: 1n }], "2": [{ address: A as `0x${string}`, claim: 2n }] };
    expect(originalClaims(["1", "2"], lists).get(A.toLowerCase())).toBe("conflict");
    const co = carryOver(parseFundList(`${A}, 5`).leaves, [true], originalClaims(["1", "2"], lists));
    expect(co.rows[0].original).toBeNull();
  });
});

describe("publish first", () => {
  it("ok only when the stored list for that round id has the same root", () => {
    expect(publishCheck(5n, ROUND5_ROOT as Hex)).toEqual({ status: "ok" });
    expect(publishCheck(6n, ROUND5_ROOT as Hex)).toEqual({ status: "ok" });
    expect(publishCheck(7n, ROUND5_ROOT as Hex)).toEqual({ status: "ok" });
    expect(publishCheck(8n, ROUND5_ROOT as Hex)).toEqual({ status: "missing" });
    expect(publishCheck(5n, ("0x" + "11".repeat(32)) as Hex)).toEqual({ status: "mismatch", storedRoot: ROUND5_ROOT });
  });

  it("listFile is a ready-to-paste TypeScript constant for round-leaves.ts", () => {
    const p = parseFundList(`${A}, 1500\n${B}, 0.5`);
    const f = listFile(6n, p.leaves, p.root!);
    expect(f.name).toBe("round-6-list.ts");
    expect(f.text).toContain(`const LIST_ROUND_6: ReadonlyArray<ListLeaf> = [`);
    expect(f.text).toContain(`{ address: "${A}", claim: 15000000n }, // $1,500`);
    expect(f.text).toContain(`{ address: "${getAddress(B)}", claim: 5000n }, // $0.5`);
    expect(f.text).toContain(`Root: ${p.root}`);
    expect(f.text).toContain(`"6": LIST_ROUND_6,`);
  });

  it("Round 6 stores the Round 5 list (same 8 people, same order, same claims, same root)", () => {
    const r6 = ROUND_LISTS["6"];
    expect(r6).toHaveLength(8);
    expect(r6.map((l) => [getAddress(l.address), l.claim])).toEqual(ROUND_LISTS["5"].map((l) => [getAddress(l.address), l.claim]));
    expect(buildTree(r6.map((l) => leafOf(getAddress(l.address), l.claim))).root).toBe("0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928");
  });

  it("Round 7 stores the Round 6 list (same 8 people, same order, same claims); its root, rebuilt with the app's tree code, is the Round 6 root; no Round 8 list", () => {
    const r7 = ROUND_LISTS["7"];
    expect(r7).toHaveLength(8);
    expect(r7.map((l) => [getAddress(l.address), l.claim])).toEqual(ROUND_LISTS["6"].map((l) => [getAddress(l.address), l.claim]));
    expect(buildTree(r7.map((l) => leafOf(getAddress(l.address), l.claim))).root).toBe("0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928");
    expect(publishCheck(7n, "0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928")).toEqual({ status: "ok" });
    expect(ROUND_LISTS["8"]).toBeUndefined();
  });
});

describe("settings", () => {
  it("budget: $0 allowed, 6 decimals max", () => {
    expect(parseBudget("0")).toEqual({ ok: true, value: 0n });
    expect(parseBudget("$250.5")).toEqual({ ok: true, value: 250_500_000n });
    expect(parseBudget("0.000001")).toEqual({ ok: true, value: 1n });
    expect(parseBudget("0.0000001").ok).toBe(false);
    expect(parseBudget("").ok).toBe(false);
    expect(parseBudget("abc").ok).toBe(false);
  });

  it("price cap 1..8 (5¢..40¢)", () => {
    expect([0, 1, 8, 9, 2.5].map(validCap)).toEqual([false, true, true, false, false]);
  });

  it("deadline: local time, at least 10 minutes away", () => {
    const now = new Date(2026, 11, 26, 12, 0, 0).getTime();
    const in9 = toLocalInput(new Date(now + 9 * 60_000));
    const in11 = toLocalInput(new Date(now + 11 * 60_000));
    expect(parseDeadline(in9, now)).toEqual({ ok: false, code: "too-soon", text: "The deadline must be at least 10 minutes from now." });
    const ok = parseDeadline(in11, now);
    expect(ok).toEqual({ ok: true, value: BigInt(Math.floor((now + 11 * 60_000) / 1000)) });
    expect(parseDeadline("", now).ok).toBe(false);
  });

  it("deadline: at most 7 days away (exactly 7 days passes, 7 days + 1 minute fails, 2062 fails)", () => {
    const now = new Date(2026, 11, 26, 12, 0, 0).getTime();
    const week = 7 * 86_400_000;
    expect(parseDeadline(toLocalInput(new Date(now + week)), now)).toEqual({ ok: true, value: BigInt((now + week) / 1000) });
    const late = { ok: false, code: "too-late", text: "The deadline must be no more than 7 days from now." };
    expect(parseDeadline(toLocalInput(new Date(now + week + 60_000)), now)).toEqual(late);
    expect(parseDeadline("2062-12-26T12:00", now)).toEqual(late);
    // Seconds into the minute: the latest minute that is still <= now + 7 days passes, the next one fails.
    const now30 = now + 30_000;
    expect(parseDeadline(toLocalInput(new Date(now + week)), now30).ok).toBe(true);
    expect(parseDeadline(toLocalInput(new Date(now + week + 60_000)), now30)).toEqual(late);
  });

  it("deadline: a draft valid when entered is refused when checked again later (too soon) or earlier (too late)", () => {
    const entered = new Date(2026, 11, 26, 12, 0, 0).getTime();
    const soon = toLocalInput(new Date(entered + 11 * 60_000));
    expect(parseDeadline(soon, entered).ok).toBe(true);
    expect(parseDeadline(soon, entered + 2 * 60_000)).toMatchObject({ ok: false, code: "too-soon" });
    const far = toLocalInput(new Date(entered + 7 * 86_400_000));
    expect(parseDeadline(far, entered).ok).toBe(true);
    expect(parseDeadline(far, entered - 5 * 60_000)).toMatchObject({ ok: false, code: "too-late" });
  });

  it("durationText: days / hours / minutes, zero units left out, singular and plural", () => {
    expect(durationText(2 * 3600 + 15 * 60)).toBe("2 hours 15 minutes");
    expect(durationText(7 * 86_400)).toBe("7 days");
    expect(durationText(86_400 + 3600 + 60)).toBe("1 day 1 hour 1 minute");
    expect(durationText(86_400 + 3 * 60)).toBe("1 day 3 minutes");
    expect(durationText(10 * 60)).toBe("10 minutes");
    expect(durationText(3600)).toBe("1 hour");
    expect(durationText(59.6 * 60)).toBe("1 hour");
    expect(durationText(20)).toBe("less than a minute");
  });
});

const R = (o: Partial<FundRound>): FundRound => ({
  id: 4n,
  state: 1,
  deadline: 1000n,
  priceCapBucket: 8,
  winningBucket: 0,
  addedBudget: 0n,
  settleCursor: 0n,
  rebuildCursor: 0n,
  participantCount: 7n,
  merkleRoot: ("0x" + "11".repeat(32)) as Hex,
  winnerHandle: ("0x" + "00".repeat(32)) as Hex,
  ...o,
});

describe("nextStep", () => {
  it("maps every state to the one valid next step", () => {
    expect(nextStep(R({ id: 0n, state: 0 }), 0)).toEqual({ key: "open", nextId: 1n, after: "none" });
    expect(nextStep(R({ state: 1 }), 999)).toEqual({ key: "wait", deadline: 1000n });
    expect(nextStep(R({ state: 1 }), 1000)).toEqual({ key: "close", count: 7, cancels: false });
    expect(nextStep(R({ state: 1, participantCount: 4n }), 1000)).toEqual({ key: "close", count: 4, cancels: true });
    expect(nextStep(R({ state: 2 }), 0)).toEqual({ key: "publish" });
    expect(nextStep(R({ state: 3, participantCount: 30n, settleCursor: 10n }), 0)).toEqual({ key: "payout", done: 10, total: 30 });
    expect(nextStep(R({ state: 4, participantCount: 30n, rebuildCursor: 8n }), 0)).toEqual({ key: "prepare", done: 8, total: 30 });
    expect(nextStep(R({ state: 4, participantCount: 30n, rebuildCursor: 30n }), 0)).toEqual({ key: "open", nextId: 5n, after: "settled" });
    expect(nextStep(R({ state: 5 }), 0)).toEqual({ key: "open", nextId: 5n, after: "cancelled" });
    expect(nextStep(R({ state: 9 }), 0)).toEqual({ key: "unknown", state: 9 });
  });

  it("roundStepDone: someone else did it", () => {
    expect(roundStepDone("close", { roundId: 4n }, R({ state: 1 }))).toBe(false);
    expect(roundStepDone("close", { roundId: 4n }, R({ state: 5 }))).toBe(true);
    expect(roundStepDone("publish", { roundId: 4n }, R({ state: 3 }))).toBe(true);
    expect(roundStepDone("payout", { roundId: 4n, cursor: 10n }, R({ state: 3, settleCursor: 10n }))).toBe(false);
    expect(roundStepDone("payout", { roundId: 4n, cursor: 10n }, R({ state: 3, settleCursor: 20n }))).toBe(true);
    expect(roundStepDone("prepare", { roundId: 4n, cursor: 0n }, R({ state: 4, rebuildCursor: 8n }))).toBe(true);
    expect(roundStepDone("open", { roundId: 5n }, R({ id: 4n }))).toBe(false);
    expect(roundStepDone("open", { roundId: 5n }, R({ id: 5n }))).toBe(true);
  });
});

describe("fund calls", () => {
  it("approve is always the exact amount (never unlimited); batches are 10 and 8", () => {
    const usdc = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";
    const c = fundCall("approve", { usdc, amount: 123n });
    expect(c.functionName).toBe("approve");
    expect(c.args[1]).toBe(123n);
    expect(fundCall("payout", {}).args).toEqual([10n]);
    expect(fundCall("prepare", {}).args).toEqual([8n]);
    expect(() => fundCall("publish", {})).toThrow();
  });

  it("the Fund screen never reads a private value, never approves unlimited, and contains no key", () => {
    for (const file of ["lib/fund-chain.ts", "lib/fund.ts", "hooks/useFundFlow.ts", "components/FundPanel.tsx"]) {
      const src = readFileSync(file, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const bad of ["budgetHandle", "bucketTotal", "totalBudgetAdded", "minBucketOf", "remainingClaimOf", "lastPayoutOf", "maxUint256", "MaxUint256", "2n ** 256n"]) {
        expect(src, `${file}: ${bad}`).not.toContain(bad);
      }
      expect(src, `${file}: 64-hex secret`).not.toMatch(/(key|secret|mnemonic|seed)\w*\s*[:=]\s*["'`]?(0x)?[0-9a-fA-F]{64}/i);
    }
  });
});

describe("fund errors", () => {
  const rev = (errorName: string, args: unknown[] = []) => ({
    name: "ContractFunctionExecutionError",
    cause: { name: "ContractFunctionRevertedError", errorName, data: { errorName }, raw: encodeErrorResult({ abi: exitFairAbi, errorName, args } as never) },
  });
  it("maps contract errors and wallet answers to plain messages", () => {
    expect(classifyFundError(rev("NotFund"))).toBe("not-fund");
    expect(classifyFundError(rev("DeadlineNotReached", [1n, 2n]))).toBe("too-early");
    expect(classifyFundError(rev("TokenPaused"))).toBe("token-paused");
    expect(classifyFundError(rev("ContractBlocked"))).toBe("contract-blocked");
    expect(classifyFundError(rev("WrongRoundState", [1n, 2]))).toBe("step-moved");
    expect(classifyFundError(rev("RebuildAlreadyComplete", [1n]))).toBe("step-moved");
    expect(classifyFundError(rev("PreviousRoundNotDone", [1n, 1]))).toBe("previous-round-not-done");
    expect(classifyFundError({ code: 4001, message: "User rejected the request." })).toBe("rejected");
    expect(classifyFundError({ name: "InsufficientFundsError", message: "insufficient funds for gas" })).toBe("low-gas");
    expect(classifyFundError(new FundFlowError("low-gas"))).toBe("low-gas");
  });

  it("every kind has a title, a body and one action", () => {
    const all: FundErrorKind[] = [
      "no-wallet", "wrong-network", "not-fund", "too-early", "token-paused", "contract-blocked", "low-gas", "rejected", "previous-round-not-done",
      "usdc-short", "deadline-too-soon", "deadline-too-late", "send-unknown", "relayer-slow", "relayer-down", "rpc-down", "tx-failed", "tx-dropped", "tx-unconfirmed", "step-moved", "unknown",
    ];
    for (const k of all) {
      const v = fundErrorView(k, { fund: A, deadlineText: "Sat, 26 Dec 2026, 12:00 UTC" });
      expect(v.title.length).toBeGreaterThan(5);
      expect(v.body.length).toBeGreaterThan(10);
      expect(v.actionLabel.length).toBeGreaterThan(2);
    }
    expect(fundErrorView("not-fund", { fund: A }).body).toContain("0x4692A6…863E1d");
    expect(fundErrorView("too-early", { deadlineText: "X" }).body).toContain("open until X");
    expect(fundErrorView("tx-unconfirmed", {}).body).not.toMatch(/nothing was sent/i);
    expect(fundErrorView("send-unknown", {}).body).toBe("We can't tell if it was sent. Check your wallet's activity before trying again.");
    expect(fundErrorView("send-unknown", {}).body).not.toMatch(/nothing was sent/i);
    expect(fundErrorView("rejected", {}).body).toMatch(/Nothing was sent/);
    expect(fundErrorView("deadline-too-late", {}).body).toContain("The deadline must be no more than 7 days from now.");
  });

  it("never mentions a leftover budget or who exited", () => {
    for (const k of ["tx-failed", "token-paused", "usdc-short"] as const) expect(fundErrorView(k).body).not.toMatch(/leftover|exited|sold/i);
  });
});

it("ROUND_LEAVES is still the Round 4 list", () => {
  expect(ROUND_LEAVES).toHaveLength(7);
});
