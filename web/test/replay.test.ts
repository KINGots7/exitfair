// Replay data: every number, address, block and tx hash must equal reports/bsc-testnet-step2.json.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import record from "@/lib/step2-record.json";
import { buildReplay, compareFacts, privateRows, publicRows } from "@/lib/replay";

const report = JSON.parse(readFileSync(fileURLToPath(new URL("../../reports/bsc-testnet-step2.json", import.meta.url)), "utf8"));
const rep = buildReplay();
const names = Object.keys(report.merkle.leaves);
const usd = (base: bigint) => {
  const w = base / 1_000_000n, f = (base % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `$${w.toLocaleString("en-US")}${f ? "." + f : ""}`;
};
const claimUsd = (units: bigint) => usd(units * 100n); // $0.0001 units -> 6-decimal base units

describe("lib/step2-record.json is a verbatim subset of the report", () => {
  it("top-level facts", () => {
    expect(record.generatedAt).toBe(report.generatedAt);
    expect(record.chainId).toBe(report.chainId);
    expect(record.exitFair).toBe(report.exitFair);
    expect(record.merkle.root).toBe(report.merkle.root);
    expect(record.tokenStateEnd.block).toBe(report.tokenStateEnd.block);
  });
  it("leaves and joins", () => {
    expect(Object.keys(record.merkle.leaves)).toEqual(names);
    for (const n of names) {
      const k = n as keyof typeof record.merkle.leaves;
      expect(record.merkle.leaves[k]).toEqual({ address: report.merkle.leaves[n].address, claimSize: report.merkle.leaves[n].claimSize });
      expect(record.joins[k]).toEqual({ tx: report.joins[n].tx, block: report.joins[n].block, address: report.joins[n].address, bucket: report.joins[n].bucket });
    }
  });
  it("rounds 1 and 2", () => {
    for (const r of ["round1", "round2"] as const) {
      const a = record[r], b = report[r];
      expect(a.roundId).toBe(b.roundId);
      expect(a.open).toEqual({ tx: b.open.tx, block: b.open.block, deadline: b.open.deadline, addedBudget: b.open.addedBudget });
      expect(a.close).toEqual({ tx: b.close.tx, block: b.close.block });
      expect(a.finalize).toEqual({ tx: b.finalize.tx, block: b.finalize.block, winner: b.finalize.winner });
      expect(a.settle).toEqual(b.settle.map((s: { tx: string; block: number }) => ({ tx: s.tx, block: s.block })));
      expect(a.lastPayout).toEqual(b.lastPayout);
      expect(a.balancesAfter).toEqual(b.balancesAfter);
    }
    expect(record.round2.remainingClaim).toEqual(report.round2.remainingClaim);
  });
});

describe("replay model matches the report", () => {
  it("has 5 steps: join, Round 1 price 20¢, transfers, Round 2 price 35¢, transfers", () => {
    expect(rep.steps).toHaveLength(5);
    expect(Number(report.round1.finalize.winner) * 5).toBe(20);
    expect(Number(report.round2.finalize.winner) * 5).toBe(35);
    expect(rep.steps.map((s) => s.title)).toEqual([
      "Five people seal their lowest price",
      "One price for everyone: 20¢",
      "Everyone gets a transfer",
      "Round 2 opens at a new price: 35¢",
      "Everyone gets a transfer again",
    ]);
    expect(rep.steps[0].text).toContain(usd(BigInt(report.round1.open.addedBudget)));
    expect(rep.steps[3].text).toContain(usd(BigInt(report.round2.open.addedBudget)));
  });

  it("every tx link and block comes from the report", () => {
    const txs = rep.steps.flatMap((s) => s.txs);
    const known = new Map<string, number>([
      [report.round1.open.tx, report.round1.open.block],
      ...names.map((n) => [report.joins[n].tx, report.joins[n].block] as [string, number]),
      [report.round1.close.tx, report.round1.close.block],
      [report.round1.finalize.tx, report.round1.finalize.block],
      ...report.round1.settle.map((s: { tx: string; block: number }) => [s.tx, s.block] as [string, number]),
      [report.round2.open.tx, report.round2.open.block],
      [report.round2.close.tx, report.round2.close.block],
      [report.round2.finalize.tx, report.round2.finalize.block],
      ...report.round2.settle.map((s: { tx: string; block: number }) => [s.tx, s.block] as [string, number]),
    ]);
    for (const t of txs) expect(known.get(t.hash), t.label).toBe(t.block);
    expect(new Set(txs.map((t) => t.hash)).size).toBe(known.size); // nothing left out
    expect(rep.steps[2].txs.map((t) => t.hash)).toEqual(report.round1.settle.map((s: { tx: string }) => s.tx));
    expect(rep.steps[4].txs.map((t) => t.hash)).toEqual(report.round2.settle.map((s: { tx: string }) => s.tx));
  });

  it("date and people", () => {
    expect(rep.date).toBe("25 December 2026");
    expect(rep.people.map((p) => p.address)).toEqual(names.map((n) => report.merkle.leaves[n].address));
    expect(rep.totalClaims).toBe(names.reduce((a, n) => a + BigInt(report.merkle.leaves[n].claimSize), 0n));
  });

  it("public rows per step", () => {
    for (let s = 0; s < 5; s++) {
      const rows = Object.fromEntries(publicRows(rep, s).map((r) => [r.k, r.v]));
      expect(rows["People joined"]).toBe(String(names.length));
      expect(rows["Total claims"]).toBe("$9,000");
      expect(rows["Added by the fund"]).toBe(s >= 3 ? `${usd(BigInt(report.round1.open.addedBudget))}, then ${usd(BigInt(report.round2.open.addedBudget))}` : usd(BigInt(report.round1.open.addedBudget)));
      expect(rows["Round price"]).toBe(s === 0 ? "Not set yet" : s <= 2 ? "20¢" : "35¢");
      expect(rows["Transfers this round"]).toBe(s === 2 || s === 4 ? "5 sent" : "None yet");
    }
  });

  it("private rows of every test wallet per step equal the recorded results", () => {
    names.forEach((n, i) => {
      const claim = BigInt(report.merkle.leaves[n].claimSize);
      const b = Number(report.joins[n].bucket);
      const p1 = BigInt(report.round1.lastPayout[n]), p2 = BigInt(report.round2.lastPayout[n]);
      for (let s = 0; s < 5; s++) {
        const rows = Object.fromEntries(privateRows(rep, s, i).map((r) => [r.k, r.v]));
        expect(rows["Lowest price"]).toBe(b >= 1 && b <= 8 ? `${b * 5}¢` : "Never exit");
        expect(rows["Received this round"]).toBe(s === 2 ? usd(p1) : s === 4 ? usd(p2) : "Nothing yet");
        const total = (s >= 2 ? p1 : 0n) + (s >= 4 ? p2 : 0n);
        expect(rows["Received in total"]).toBe(usd(total));
        // Total received matches the cUSDC balance recorded after each round.
        if (s === 2) expect(total).toBe(BigInt(report.round1.balancesAfter[n]));
        if (s === 4) expect(total).toBe(BigInt(report.round2.balancesAfter[n]));
        const left = s === 4 ? BigInt(report.round2.remainingClaim[n]) : s >= 2 ? (p1 > 0n ? 0n : claim) : claim;
        expect(rows["Claim left"]).toBe(claimUsd(left));
      }
    });
  });

  it("compareFacts: identical facts match, any change is reported", () => {
    expect(compareFacts(rep.facts, rep.facts)).toEqual([]);
    const live = structuredClone(rep.facts);
    live.rounds[2].winningBucket = 6;
    live.participants[0] = "0x000000000000000000000000000000000000dEaD";
    expect(compareFacts(rep.facts, live)).toEqual(["Round 2 price", "participants"]);
  });
});
