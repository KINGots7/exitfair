// Replay of the recorded two-round test on BSC testnet. EVERY number, address, block and tx hash comes from
// lib/step2-record.json, a verbatim subset of reports/bsc-testnet-step2.json (scripts/extract-replay-record.mjs;
// test/replay.test.ts checks it against the report). Wording follows the approved 3D design.
// Pure (no React, no I/O); unit-tested in test/replay.test.ts.
import type { Address, Hex } from "viem";
import record from "./step2-record.json";
import { bucketCents, coinLabel, formatClaim, formatUsdc, priceLabel } from "./format";

export type Step2Record = typeof record;
export const RECORD: Step2Record = record;

export type ReplayPerson = {
  key: string; // "victim_ada"
  name: string; // display name, "Ava" (DISPLAY_NAMES)
  address: Address;
  claim: bigint; // $0.0001 units
  bucket: number; // recorded lowest price bucket (0 = never exit)
  joinTx: Hex;
  joinBlock: number;
  payout1: bigint; // cUSDC base units received in Round 1
  payout2: bigint; // ... in Round 2
  claimAfter1: bigint; // claim units left after Round 1
  claimAfter2: bigint; // claim units left after Round 2 (recorded remainingClaim)
};

export type TxLink = { label: string; hash: Hex; block: number };

export type ReplayStep = {
  title: string;
  text: string;
  /** Round whose price is shown (0 = none yet). */
  round: 0 | 1 | 2;
  /** Winning bucket shown on the stairs (0 = none). */
  bucket: number;
  /** Transfers happen in this step. */
  pay: boolean;
  /** Rounds settled so far, counting this step. */
  settled: 0 | 1 | 2;
  txs: TxLink[];
};

/**
 * Display names for the recorded test wallets (display only: the record, its keys, addresses and numbers are
 * unchanged). The names are made up.
 */
export const DISPLAY_NAMES: Record<string, string> = {
  victim_ada: "Ava",
  victim_ben: "Ben",
  victim_chi: "Cole",
  victim_dee: "Drew",
  victim_eli: "Emma",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const countWord = (n: number) => WORDS[n] ?? String(n);

/** Recorded public facts (what everyone can read on chain). */
export type ReplayFacts = {
  rounds: {
    1: { merkleRoot: Hex | null; addedBudget: bigint; winningBucket: number; settleCursor: bigint; state: number };
    2: { merkleRoot: Hex | null; addedBudget: bigint; winningBucket: number; settleCursor: bigint; state: number };
  };
  participants: Address[];
};

export function buildReplay(r: Step2Record = RECORD) {
  const keys = Object.keys(r.merkle.leaves) as (keyof Step2Record["merkle"]["leaves"])[];
  const w1 = Number(r.round1.finalize.winner);
  const w2 = Number(r.round2.finalize.winner);
  const c1 = BigInt(bucketCents(w1));
  const people: ReplayPerson[] = keys.map((k) => {
    const leaf = r.merkle.leaves[k];
    const j = r.joins[k];
    const claim = BigInt(leaf.claimSize);
    const payout1 = BigInt(r.round1.lastPayout[k]);
    const payout2 = BigInt(r.round2.lastPayout[k]);
    // ExitFair._settleOne pays remainingClaim * cents and zeroes the claim; a holder keeps the whole claim.
    const claimAfter1 = c1 > 0n ? claim - payout1 / c1 : claim;
    return {
      key: k,
      name: DISPLAY_NAMES[k] ?? cap(k.replace(/^victim_/, "")),
      address: leaf.address as Address,
      claim,
      bucket: Number(j.bucket),
      joinTx: j.tx as Hex,
      joinBlock: j.block,
      payout1,
      payout2,
      claimAfter1,
      claimAfter2: BigInt(r.round2.remainingClaim[k]),
    };
  });
  const n = people.length;
  const add1 = BigInt(r.round1.open.addedBudget);
  const add2 = BigInt(r.round2.open.addedBudget);
  const p1 = priceLabel(w1);
  const p2 = priceLabel(w2);
  const settle1 = r.round1.settle;
  const settle2 = r.round2.settle;
  const steps: ReplayStep[] = [
    {
      title: `${cap(countWord(n))} people seal their lowest price`,
      text: `Each one encrypts the least they would accept per $1 of claim. The fund has put in ${formatUsdc(add1)}.`,
      round: 0,
      bucket: 0,
      pay: false,
      settled: 0,
      txs: [
        { label: "Round 1 opens", hash: r.round1.open.tx as Hex, block: r.round1.open.block },
        ...people.map((p) => ({ label: `${p.name} joins`, hash: p.joinTx, block: p.joinBlock })),
      ],
    },
    {
      title: `One price for everyone: ${p1}`,
      text: "The contract finds the highest price the fund can afford without opening a single capsule. Only the winning price is revealed.",
      round: 1,
      bucket: w1,
      pay: false,
      settled: 0,
      txs: [
        { label: "Round 1 closes", hash: r.round1.close.tx as Hex, block: r.round1.close.block },
        { label: "Round 1 price published", hash: r.round1.finalize.tx as Hex, block: r.round1.finalize.block },
      ],
    },
    {
      title: "Everyone gets a transfer",
      text: `Some hold money and some hold an encrypted zero. From outside, all ${countWord(n)} look the same.`,
      round: 1,
      bucket: w1,
      pay: true,
      settled: 1,
      txs: settle1.map((s, i) => ({ label: settle1.length > 1 ? `Round 1 transfers (${i + 1})` : "Round 1 transfers", hash: s.tx as Hex, block: s.block })),
    },
    {
      title: `Round 2 finds a new price: ${p2}`,
      text: `The fund adds ${formatUsdc(add2)}. Nobody submits again, because every sealed price carries over.`,
      round: 2,
      bucket: w2,
      pay: false,
      settled: 1,
      txs: [
        { label: "Round 2 opens", hash: r.round2.open.tx as Hex, block: r.round2.open.block },
        { label: "Round 2 closes", hash: r.round2.close.tx as Hex, block: r.round2.close.block },
        { label: "Round 2 price published", hash: r.round2.finalize.tx as Hex, block: r.round2.finalize.block },
      ],
    },
    {
      title: "Everyone gets a transfer again",
      text: "Anyone who already exited receives an encrypted zero, so past exits stay hidden too.",
      round: 2,
      bucket: w2,
      pay: true,
      settled: 2,
      txs: settle2.map((s, i) => ({ label: settle2.length > 1 ? `Round 2 transfers (${i + 1})` : "Round 2 transfers", hash: s.tx as Hex, block: s.block })),
    },
  ];
  const facts: ReplayFacts = {
    rounds: {
      1: { merkleRoot: r.merkle.root as Hex, addedBudget: add1, winningBucket: w1, settleCursor: BigInt(n), state: 4 },
      2: { merkleRoot: r.merkle.root as Hex, addedBudget: add2, winningBucket: w2, settleCursor: BigInt(n), state: 4 },
    },
    participants: people.map((p) => p.address),
  };
  const blocks = [r.round1.open.block, ...people.map((p) => p.joinBlock), ...settle2.map((s) => s.block)];
  return {
    people,
    steps,
    facts,
    /** "25 December 2026" (UTC) from the report's generatedAt. */
    date: new Date(r.generatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }),
    firstBlock: Math.min(...blocks),
    lastBlock: Math.max(...blocks),
    totalClaims: people.reduce((a, p) => a + p.claim, 0n),
    merkleRoot: r.merkle.root as Hex,
  };
}

export type Replay = ReturnType<typeof buildReplay>;

export type Row = { k: string; v: string; hidden?: boolean };

/** "What everyone sees" at `step`, from the public facts (live when confirmed, else saved). */
export function publicRows(rep: Replay, step: number, facts: ReplayFacts = rep.facts): Row[] {
  const s = rep.steps[step];
  const f1 = facts.rounds[1];
  const f2 = facts.rounds[2];
  const added = step >= 3 ? `${formatUsdc(f1.addedBudget)}, then ${formatUsdc(f2.addedBudget)}` : formatUsdc(f1.addedBudget);
  const bucket = s.round === 1 ? f1.winningBucket : s.round === 2 ? f2.winningBucket : 0;
  const sent = s.round === 2 ? f2.settleCursor : f1.settleCursor;
  return [
    { k: "People joined", v: String(facts.participants.length) },
    { k: "Total claims", v: formatClaim(rep.totalClaims) },
    { k: "Added by the fund", v: added },
    { k: "Round price", v: s.round ? priceLabel(bucket) : "Not set yet" },
    { k: "Transfers this round", v: s.pay ? `${sent.toString()} sent` : "None yet" },
    { k: "Amounts and who exited", v: "Encrypted", hidden: true },
  ];
}

/** "What only <name> sees" at `step` (the recorded results of a TEST wallet). */
export function privateRows(rep: Replay, step: number, who: number): Row[] {
  const p = rep.people[who];
  const s = rep.steps[step];
  const total = (s.settled >= 1 ? p.payout1 : 0n) + (s.settled >= 2 ? p.payout2 : 0n);
  const left = s.settled >= 2 ? p.claimAfter2 : s.settled >= 1 ? p.claimAfter1 : p.claim;
  const thisRound = s.round === 2 ? p.payout2 : p.payout1;
  return [
    { k: "Lowest price", v: bucketCents(p.bucket) ? priceLabel(p.bucket) : "Never exit" },
    { k: "Received this round", v: s.pay ? formatUsdc(thisRound) : "Nothing yet" },
    { k: "Received in total", v: formatUsdc(total) },
    { k: "Claim left", v: formatClaim(left) },
  ];
}

export const HIDDEN_KEYS = ["Lowest price", "Received this round", "Received in total", "Claim left"] as const;

/** Coin label drawn in each replay capsule (the person's recorded lowest price). */
export const personCoin = (p: ReplayPerson) => coinLabel(p.bucket);

/**
 * Compares the live chain with the saved record. Returns the list of differences (empty = the chain matches).
 * Roots/budgets/prices/transfer counts of Rounds 1 and 2, and the first participants' addresses in join order.
 */
export function compareFacts(saved: ReplayFacts, live: ReplayFacts): string[] {
  const out: string[] = [];
  for (const id of [1, 2] as const) {
    const a = saved.rounds[id];
    const b = live.rounds[id];
    if ((a.merkleRoot ?? "").toLowerCase() !== (b.merkleRoot ?? "").toLowerCase()) out.push(`Round ${id} list root`);
    if (a.addedBudget !== b.addedBudget) out.push(`Round ${id} budget`);
    if (a.winningBucket !== b.winningBucket) out.push(`Round ${id} price`);
    if (a.settleCursor !== b.settleCursor) out.push(`Round ${id} transfers`);
    if (a.state !== b.state) out.push(`Round ${id} state`);
  }
  const lp = live.participants.slice(0, saved.participants.length).map((x) => x.toLowerCase());
  if (lp.join() !== saved.participants.map((x) => x.toLowerCase()).join()) out.push("participants");
  return out;
}
