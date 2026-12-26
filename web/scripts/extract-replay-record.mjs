// Copies the PUBLIC facts the Replay screen needs from ../reports/bsc-testnet-step2.json into lib/step2-record.json,
// verbatim (no number is re-typed by hand). Run: node scripts/extract-replay-record.mjs
// test/replay.test.ts fails if lib/step2-record.json ever drifts from the report.
// Only addresses, claim sizes, tx hashes, blocks, budgets, prices and the test wallets' recorded results are copied
// (the five wallets are test wallets, so their private results may be shown). No keys exist in the report.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../../reports/bsc-testnet-step2.json", import.meta.url));
const out = fileURLToPath(new URL("../lib/step2-record.json", import.meta.url));
const r = JSON.parse(readFileSync(src, "utf8"));

const names = Object.keys(r.merkle.leaves);
const round = (x) => ({
  roundId: x.roundId,
  open: { tx: x.open.tx, block: x.open.block, deadline: x.open.deadline, addedBudget: x.open.addedBudget },
  close: { tx: x.close.tx, block: x.close.block },
  finalize: { tx: x.finalize.tx, block: x.finalize.block, winner: x.finalize.winner },
  settle: x.settle.map((s) => ({ tx: s.tx, block: s.block })),
  lastPayout: x.lastPayout,
  balancesAfter: x.balancesAfter,
  ...(x.remainingClaim ? { remainingClaim: x.remainingClaim } : {}),
});
const record = {
  source: "reports/bsc-testnet-step2.json",
  chainId: r.chainId,
  generatedAt: r.generatedAt,
  exitFair: r.exitFair,
  merkle: {
    root: r.merkle.root,
    leaves: Object.fromEntries(names.map((n) => [n, { address: r.merkle.leaves[n].address, claimSize: r.merkle.leaves[n].claimSize }])),
  },
  joins: Object.fromEntries(names.map((n) => [n, { tx: r.joins[n].tx, block: r.joins[n].block, address: r.joins[n].address, bucket: r.joins[n].bucket }])),
  round1: round(r.round1),
  round2: round(r.round2),
  tokenStateEnd: { block: r.tokenStateEnd.block, at: r.tokenStateEnd.at },
};
writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
console.log(`wrote ${out}`);
