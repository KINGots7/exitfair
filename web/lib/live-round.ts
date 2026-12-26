// Live round: maps the contract's public round record to words. Pure; unit-tested in test/live-round.test.ts.
//
// ExitFair.RoundState (src/ExitFair.sol): 0 None, 1 Open, 2 Closed, 3 Settling, 4 Settled, 5 Cancelled.
//   Open + now <  deadline           -> "Open"              (joining allowed: join() needs block.timestamp < deadline)
//   Open + now >= deadline           -> "Joining closed"    (waiting for closeRound())
//   Closed                           -> "Finding the price" (winner computed encrypted, waiting for finalizePrice())
//   Settling                         -> "Paying out"        ("X of Y people processed": settleCursor of participantCount)
//   Settled + winningBucket 1..8     -> "Finished"          ("Round price: X¢. Sales volume is private.")
//   Settled + winningBucket 0        -> "No price this round" (finalizePrice(0): nobody is paid, budget rolls over)
//   Cancelled                        -> "Cancelled"         (fewer than MIN_PARTICIPANTS at closeRound)
// Never says "sold" or "cleared", and nothing here depends on who exited (only public fields are used).
import { MIN_PARTICIPANTS } from "./config";
import { bucketCents, roundPriceText } from "./format";

export type LiveStateKey = "none" | "open" | "joining-closed" | "finding-price" | "paying-out" | "finished" | "no-price" | "cancelled" | "unknown";

export type LiveStatus = {
  key: LiveStateKey;
  /** Short state word(s), always shown as text. */
  label: string;
  /** Headline, e.g. "Round 4 is open". */
  title: string;
  /** One explanatory sentence. */
  detail: string;
  /** "Round price: X¢. Sales volume is private." once the price is public, else null. */
  price: string | null;
  /** Settling progress (people processed / participants), else null. */
  progress: { done: number; total: number } | null;
};

export type LiveInput = { id: bigint; state: number; deadline: bigint; winningBucket: number; settleCursor: bigint; participantCount: bigint };

export function liveStatus(r: LiveInput, nowSec: number): LiveStatus {
  const n = `Round ${r.id.toString()}`;
  const base = { price: null, progress: null } as const;
  if (r.id === 0n || r.state === 0) return { ...base, key: "none", label: "No round yet", title: "No round has opened yet", detail: "The fund has not opened a round." };
  switch (r.state) {
    case 1:
      return nowSec < Number(r.deadline)
        ? { ...base, key: "open", label: "Open", title: `${n} is open`, detail: "Listed victims can join until the deadline." }
        : { ...base, key: "joining-closed", label: "Joining closed", title: `${n}: joining closed`, detail: "The deadline has passed. Next, the contract finds the price." };
    case 2:
      return { ...base, key: "finding-price", label: "Finding the price", title: `${n}: finding the price`, detail: "The contract has worked out the price without opening any capsule. It is being published." };
    case 3: {
      const total = Number(r.participantCount);
      const done = Math.min(Number(r.settleCursor), total);
      return {
        key: "paying-out",
        label: "Paying out",
        title: `${n}: paying out`,
        detail: `Payouts are being processed. Some of them are an encrypted zero, so nobody can tell who exited. ${done} of ${total} people processed.`,
        price: roundPriceText(r.winningBucket),
        progress: { done, total },
      };
    }
    case 4:
      return bucketCents(r.winningBucket)
        ? { ...base, key: "finished", label: "Finished", title: `${n} is finished`, detail: "Payouts are finished.", price: roundPriceText(r.winningBucket) }
        : {
            ...base,
            key: "no-price",
            label: "No price this round",
            title: `${n}: no price this round`,
            detail: "The fund could not afford any price on the ladder, so nobody was paid. Every sealed price carries over to the next round.",
          };
    case 5:
      return {
        ...base,
        key: "cancelled",
        label: "Cancelled",
        title: `${n} was cancelled`,
        detail: `Fewer than ${MIN_PARTICIPANTS} people had joined, so no price was set. Every sealed price carries over to the next round.`,
      };
    default:
      return { ...base, key: "unknown", label: `Unknown state (${r.state})`, title: `${n}`, detail: "The contract reported a state this page does not know." };
  }
}

const two = (n: number) => String(n).padStart(2, "0");

/** "01:02:03" left until the deadline (days added in front when over 24 h, e.g. "2d 01:02:03"); "00:00:00" when past. */
export function countdown(deadline: bigint, nowSec: number): string {
  const l = Math.max(0, Number(deadline) - Math.floor(nowSec));
  const d = Math.floor(l / 86_400);
  const rest = `${two(Math.floor((l % 86_400) / 3600))}:${two(Math.floor((l % 3600) / 60))}:${two(l % 60)}`;
  return d ? `${d}d ${rest}` : rest;
}

/** "Updated 32 s ago" / "Updated 2 min ago" / "Updated just now". */
export function ageText(readAtMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - readAtMs) / 1000));
  if (s < 2) return "Updated just now";
  if (s < 120) return `Updated ${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 120) return `Updated ${m} min ago`;
  return `Updated ${Math.floor(m / 60)} h ago`;
}

/** Capsules drawn at most on a phone; the rest are counted as "+N more" (the full list is always shown as text). */
export const PHONE_MAX_CAPSULES = 12;
/** Capsules drawn at most on a wider screen. */
export const WIDE_MAX_CAPSULES = 16;

/** Most capsules in one row of the Live round scene: 4 on a phone, 6 on a wider screen. */
export const PHONE_ROW_MAX = 4;
export const WIDE_ROW_MAX = 6;

/**
 * Balanced rows for the Live round capsules, BACK row first. Up to 4 capsules: one row. More: as few rows as the
 * row maximum allows (at least 2), sizes differ by at most 1 and the larger rows are always at the back.
 * Phone: 5 = 3+2, 6 = 3+3, 7 = 4+3, 8 = 4+4, 12 = 4+4+4. Wider screen: same up to 8, 12 = 6+6, 16 = 6+5+5.
 */
export function capsuleRows(count: number, phone: boolean): number[] {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];
  if (n <= 4) return [n];
  const rows = Math.max(2, Math.ceil(n / (phone ? PHONE_ROW_MAX : WIDE_ROW_MAX)));
  const base = Math.floor(n / rows);
  const extra = n % rows;
  return Array.from({ length: rows }, (_, i) => base + (i < extra ? 1 : 0));
}

export function capsuleSplit(count: number, phone: boolean): { drawn: number; more: number } {
  const max = phone ? PHONE_MAX_CAPSULES : WIDE_MAX_CAPSULES;
  const drawn = Math.min(Math.max(0, count), max);
  return { drawn, more: Math.max(0, count - drawn) };
}
