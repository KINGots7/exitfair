// Fund screen logic. Pure (no React, no browser APIs, no I/O): unit-tested in test/fund.test.ts.
//
//  - parseFundList: the pasted "address, claim in $" lines -> Merkle leaves in pasted order (same tree as
//    lib/merkle.ts and ExitFair.join), with one plain problem per bad line (the line is always named).
//  - carry-over: people who already joined keep the claim they joined with. Their original claim is taken from the
//    app's stored lists (lib/round-leaves.ts ROUND_LISTS) that match their round's on-chain root; never guessed.
//  - publishCheck: a round can only be opened with a list the app already stores for that round id (same root).
//  - settings: price cap 5..40 cents (bucket 1..8), deadline at least 10 minutes away (browser local time), budget to
//    add in USDC (6 decimals, $0 allowed).
//  - nextStep: the one valid next step for a round, from public fields only.
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { buildTree, leafOf } from "./merkle";
import { CENTS_PER_BUCKET, CLAIM_UNITS_PER_DOLLAR, MIN_PARTICIPANTS, NUM_BUCKETS } from "./config";
import { ROUND_LISTS, type ListLeaf } from "./round-leaves";
import { listRoot } from "./round-lists";
import { formatClaim, short } from "./format";

export const UINT64_MAX = 2n ** 64n - 1n;
/** ExitFair.MAX_TOTAL_CLAIM_UNITS = type(uint64).max / (8 * 5). */
export const MAX_TOTAL_CLAIM_UNITS = UINT64_MAX / BigInt(NUM_BUCKETS * CENTS_PER_BUCKET);
/** People per settleBatch / rebuildBatch transaction. */
export const SETTLE_BATCH = 10;
export const REBUILD_BATCH = 8;
/** The deadline must be at least this far in the future when the round is opened. */
export const MIN_DEADLINE_LEAD_SEC = 600;
/**
 * The deadline must be at most this far in the future (7 days). A round can't be closed before its deadline or
 * cancelled, so a wrong date (e.g. a year typo) would freeze the contract.
 */
export const MAX_DEADLINE_LEAD_SEC = 7 * 86_400;
export const USDC_DECIMALS = 6;
/** Test USDC minted per click of "Mint test USDC" (testnet only): $1,000. */
export const MINT_AMOUNT = 1_000n * 10n ** 6n;

// ------------------------------------------------------------------------------------------------------- list

export type ListLine = { line: number; address: Address; claim: bigint };
export type ListProblem = { line: number; text: string };
export type ParsedList = {
  leaves: ListLine[];
  problems: ListProblem[];
  /** Sum of all valid claims ($0.0001 units). */
  total: bigint;
  /** Root of the leaves in pasted order; null while there is a problem or no line. */
  root: Hex | null;
};

const DOLLARS = /^\d+(\.\d+)?$/;

/** "$1,500.25" style claim text -> $0.0001 units, or a problem text. */
export function parseClaim(raw: string): { units: bigint } | { problem: string } {
  const t = raw.trim().replace(/^\$\s*/, "");
  if (!DOLLARS.test(t)) return { problem: `"${t.slice(0, 32)}" is not a dollar amount. Write it like 1500 or 1500.25` };
  const [whole, frac = ""] = t.split(".");
  if (frac.length > 4) return { problem: `the claim ${t} has more than 4 decimals. The smallest step is $0.0001` };
  const units = BigInt(whole) * CLAIM_UNITS_PER_DOLLAR + BigInt(frac.padEnd(4, "0") || "0");
  if (units === 0n) return { problem: "the claim must be more than $0" };
  if (units > UINT64_MAX) return { problem: "the claim is too large for the contract" };
  return { units };
}

export function parseFundList(text: string): ParsedList {
  const leaves: ListLine[] = [];
  const problems: ListProblem[] = [];
  const seen = new Map<string, number>();
  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, i) => {
    const line = i + 1;
    const l = rawLine.trim();
    if (!l) return;
    const comma = l.indexOf(",");
    if (comma < 0) {
      problems.push({ line, text: `Line ${line}: write it as "address, claim in $".` });
      return;
    }
    const addr = l.slice(0, comma).trim();
    const claimText = l.slice(comma + 1);
    if (!isAddress(addr, { strict: true })) {
      problems.push({ line, text: `Line ${line}: "${addr.slice(0, 48)}" is not a valid address.` });
      return;
    }
    const address = getAddress(addr);
    if (BigInt(address) === 0n) {
      problems.push({ line, text: `Line ${line}: the zero address can't be on the list.` });
      return;
    }
    const first = seen.get(address.toLowerCase());
    if (first !== undefined) {
      problems.push({ line, text: `Line ${line}: ${short(address)} is already on line ${first}.` });
      return;
    }
    seen.set(address.toLowerCase(), line);
    const c = parseClaim(claimText);
    if ("problem" in c) {
      problems.push({ line, text: `Line ${line}: ${c.problem}.` });
      return;
    }
    leaves.push({ line, address, claim: c.units });
  });
  const total = leaves.reduce((s, l) => s + l.claim, 0n);
  if (total > MAX_TOTAL_CLAIM_UNITS) problems.push({ line: 0, text: "The total of all claims is too large for the contract." });
  if (!leaves.length && !problems.length) problems.push({ line: 0, text: "Paste at least one line: address, claim in $." });
  const root = problems.length ? null : buildTree(leaves.map((l) => leafOf(l.address, l.claim))).root;
  return { leaves, problems, total, root };
}

// -------------------------------------------------------------------------------------------------- carry-over

/** Original claim per address (lower case), from stored lists whose root matched the chain. "conflict" if they differ. */
export function originalClaims(
  verifiedRoundIds: ReadonlyArray<string>,
  lists: Readonly<Record<string, ReadonlyArray<ListLeaf>>> = ROUND_LISTS,
): Map<string, bigint | "conflict"> {
  const out = new Map<string, bigint | "conflict">();
  for (const id of verifiedRoundIds) {
    for (const l of lists[id] ?? []) {
      const k = l.address.toLowerCase();
      const cur = out.get(k);
      if (cur === undefined) out.set(k, l.claim);
      else if (cur !== "conflict" && cur !== l.claim) out.set(k, "conflict");
    }
  }
  return out;
}

export type PersonRow = ListLine & {
  /** hasEverJoined on chain (null = not read yet). */
  joined: boolean | null;
  /** Claim they joined with, when the stored lists show it; null when it can't be determined. */
  original: bigint | null;
};

/**
 * Marks who already joined. They carry over with the claim they joined with, so a different claim on their line
 * is a problem (the published list would show a claim they don't have). When the original claim can't be found in
 * a verified stored list, nothing is guessed: the row says so and the line is accepted.
 */
export function carryOver(leaves: ReadonlyArray<ListLine>, joined: ReadonlyArray<boolean> | null, originals: Map<string, bigint | "conflict">) {
  const rows: PersonRow[] = leaves.map((l, i) => {
    const j = joined ? joined[i] ?? null : null;
    const o = originals.get(l.address.toLowerCase());
    return { ...l, joined: j, original: j && typeof o === "bigint" ? o : null };
  });
  const problems: ListProblem[] = rows
    .filter((r) => r.joined && r.original !== null && r.original !== r.claim)
    .map((r) => ({
      line: r.line,
      text: `Line ${r.line}: ${short(r.address)} already joined with a ${formatClaim(r.original!)} claim and keeps it. Write ${formatClaim(r.original!)} on this line.`,
    }));
  return { rows, problems, joinedCount: rows.filter((r) => r.joined).length };
}

// -------------------------------------------------------------------------------------------------- publish

export type PublishCheck = { status: "ok" } | { status: "missing" } | { status: "mismatch"; storedRoot: Hex };

/** The app must already store a list for `roundId` whose root equals the pasted list's root. */
export function publishCheck(roundId: bigint, root: Hex, lists: Readonly<Record<string, ReadonlyArray<ListLeaf>>> = ROUND_LISTS): PublishCheck {
  const stored = lists[roundId.toString()];
  if (!stored || stored.length === 0) return { status: "missing" };
  const storedRoot = listRoot(stored);
  return storedRoot.toLowerCase() === root.toLowerCase() ? { status: "ok" } : { status: "mismatch", storedRoot };
}

/** File to add to the repo (web/lib/round-leaves.ts) so the app stores this list before the round is opened. */
export function listFile(roundId: bigint, leaves: ReadonlyArray<ListLine>, root: Hex): { name: string; text: string } {
  const id = roundId.toString();
  const body = leaves.map((l) => `  { address: "${l.address}", claim: ${l.claim.toString()}n }, // ${formatClaim(l.claim)}`).join("\n");
  const text = [
    `// Round ${id} public list for web/lib/round-leaves.ts. No secrets: addresses and claims are public.`,
    `// Leaves in this order (claims in $0.0001 units). Root: ${root}`,
    `// Add this constant to web/lib/round-leaves.ts and the line  "${id}": LIST_ROUND_${id},  to ROUND_LISTS,`,
    `// deploy the app, then open the round from the Fund screen.`,
    `const LIST_ROUND_${id}: ReadonlyArray<ListLeaf> = [`,
    body,
    `];`,
    ``,
  ].join("\n");
  return { name: `round-${id}-list.ts`, text };
}

// -------------------------------------------------------------------------------------------------- settings

export type Parsed<T> = { ok: true; value: T } | { ok: false; text: string; code?: "invalid" | "too-soon" | "too-late" };

/** "$12.5" -> 12_500_000 base units (6 decimals). $0 is allowed. */
export function parseBudget(raw: string): Parsed<bigint> {
  const t = raw.trim().replace(/^\$\s*/, "");
  if (t === "") return { ok: false, text: "Enter the budget to add. $0 is allowed." };
  if (!DOLLARS.test(t)) return { ok: false, text: `"${t.slice(0, 24)}" is not a dollar amount. Write it like 500 or 500.25.` };
  const [whole, frac = ""] = t.split(".");
  if (frac.length > USDC_DECIMALS) return { ok: false, text: "USDC has 6 decimals. Use at most 6 digits after the point." };
  const units = BigInt(whole) * 10n ** 6n + BigInt(frac.padEnd(USDC_DECIMALS, "0") || "0");
  if (units > UINT64_MAX) return { ok: false, text: "That amount is too large for the contract." };
  return { ok: true, value: units };
}

export const validCap = (b: number) => Number.isInteger(b) && b >= 1 && b <= NUM_BUCKETS;

/** Value for <input type="datetime-local"> (browser local time), minute precision. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Parses a datetime-local value as browser local time and checks it is at least 10 minutes and at most 7 days after
 * `nowMs` (exactly 7 days passes). Called again with the current time just before openRound is sent.
 */
export function parseDeadline(value: string, nowMs: number): Parsed<bigint> {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return { ok: false, code: "invalid", text: "Pick a date and time for the deadline." };
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
  if (Number.isNaN(d.getTime())) return { ok: false, code: "invalid", text: "Pick a date and time for the deadline." };
  const ts = Math.floor(d.getTime() / 1000);
  const nowSec = Math.floor(nowMs / 1000);
  if (ts < nowSec + MIN_DEADLINE_LEAD_SEC) return { ok: false, code: "too-soon", text: "The deadline must be at least 10 minutes from now." };
  if (ts > nowSec + MAX_DEADLINE_LEAD_SEC) return { ok: false, code: "too-late", text: "The deadline must be no more than 7 days from now." };
  return { ok: true, value: BigInt(ts) };
}

/** "2 hours 15 minutes", "7 days", "1 day 3 minutes": rounded to the nearest minute, zero units left out. */
export function durationText(sec: number): string {
  const mins = Math.max(0, Math.round(sec / 60));
  if (mins === 0) return "less than a minute";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return [d ? part(d, "day") : "", h ? part(h, "hour") : "", m ? part(m, "minute") : ""].filter(Boolean).join(" ");
}

/** "Sat, 26 Dec 2026, 15:30 CET" in the browser's local time zone (the zone is always written). */
export function localTimeText(sec: bigint | number): string {
  return new Date(Number(sec) * 1000).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

// -------------------------------------------------------------------------------------------------- next step

/** Public round fields the Fund screen uses (never an encrypted value). */
export type FundRound = {
  id: bigint;
  state: number;
  deadline: bigint;
  priceCapBucket: number;
  winningBucket: number;
  addedBudget: bigint;
  settleCursor: bigint;
  rebuildCursor: bigint;
  participantCount: bigint;
  merkleRoot: Hex;
  winnerHandle: Hex;
};

export type NextStep =
  | { key: "open"; nextId: bigint; after: "none" | "cancelled" | "settled" }
  | { key: "wait"; deadline: bigint }
  | { key: "close"; count: number; cancels: boolean }
  | { key: "publish" }
  | { key: "payout"; done: number; total: number }
  | { key: "prepare"; done: number; total: number }
  | { key: "unknown"; state: number };

export function nextStep(r: FundRound, nowSec: number): NextStep {
  const total = Number(r.participantCount);
  if (r.id === 0n || r.state === 0) return { key: "open", nextId: r.id + 1n, after: "none" };
  switch (r.state) {
    case 1:
      return nowSec < Number(r.deadline) ? { key: "wait", deadline: r.deadline } : { key: "close", count: total, cancels: total < MIN_PARTICIPANTS };
    case 2:
      return { key: "publish" };
    case 3:
      return { key: "payout", done: Math.min(Number(r.settleCursor), total), total };
    case 4:
      return r.rebuildCursor < r.participantCount
        ? { key: "prepare", done: Number(r.rebuildCursor), total }
        : { key: "open", nextId: r.id + 1n, after: "settled" };
    case 5:
      return { key: "open", nextId: r.id + 1n, after: "cancelled" };
    default:
      return { key: "unknown", state: r.state };
  }
}

/** Transactions the Fund screen sends. */
export type FundAction = "approve" | "mint" | "open" | "close" | "publish" | "payout" | "prepare";

export const STEP_ACTION: Partial<Record<NextStep["key"], FundAction>> = {
  open: "open",
  close: "close",
  publish: "publish",
  payout: "payout",
  prepare: "prepare",
};

/**
 * True when a round step recorded at (roundId, cursor) has happened on chain (by anyone). For "open", roundId is
 * the id of the round being opened.
 */
export function roundStepDone(action: FundAction, snap: { roundId: bigint; cursor?: bigint }, r: Pick<FundRound, "id" | "state" | "settleCursor" | "rebuildCursor">): boolean {
  if (action === "open") return r.id >= snap.roundId;
  if (r.id > snap.roundId) return true;
  if (r.id < snap.roundId) return false;
  switch (action) {
    case "close":
      return r.state !== 1;
    case "publish":
      return r.state !== 1 && r.state !== 2;
    case "payout":
      return r.state !== 3 || r.settleCursor > (snap.cursor ?? 0n);
    case "prepare":
      return r.state !== 4 || r.rebuildCursor > (snap.cursor ?? 0n);
    default:
      return false;
  }
}

/** Words for each step (button + heading). */
export function stepTitle(s: NextStep): string {
  switch (s.key) {
    case "open":
      return `Open Round ${s.nextId.toString()}`;
    case "wait":
      return "Waiting for the deadline";
    case "close":
      return "Close the round";
    case "publish":
      return "Publish the price";
    case "payout":
      return "Pay out";
    case "prepare":
      return "Prepare next round";
    default:
      return "Unknown state";
  }
}
