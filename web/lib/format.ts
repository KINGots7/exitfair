// Pure label + maths helpers. No I/O, no browser APIs - unit-tested in test/format.test.ts.
import { CENTS_PER_BUCKET, CLAIM_UNITS_PER_DOLLAR, NEVER_EXIT, NUM_BUCKETS } from "./config";

/** Price buckets a victim can pick, in display order. 0 = "never exit" (stored on chain as 255). */
export const BUCKET_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8, 0] as const;

/** Cents per $1 of claim for bucket 1..8; 0 for anything else. */
export function bucketCents(bucket: number): number {
  return Number.isInteger(bucket) && bucket >= 1 && bucket <= NUM_BUCKETS ? bucket * CENTS_PER_BUCKET : 0;
}

/** "15¢" for bucket 3; "Never exit" for 0, 255 or anything outside 1..8. */
export function priceLabel(bucket: number): string {
  const c = bucketCents(bucket);
  return c ? `${c}¢` : "Never exit";
}

/** Short label drawn on the capsule coin. */
export function coinLabel(bucket: number): string {
  return bucketCents(bucket) ? `${bucketCents(bucket)}¢` : "Never";
}

/** Public round price line. Bucket 0 means the round has no price. Never says "cleared" or "sold". */
export function roundPriceText(winningBucket: number): string {
  const c = bucketCents(winningBucket);
  return c ? `Round price: ${c}¢. Sales volume is private.` : "No round price this round. Sales volume is private.";
}

export const ROUND_STATE_LABELS = ["Not opened", "Open", "Closed", "Settling", "Settled", "Cancelled"] as const;

/** Round state enum (ExitFair.RoundState) -> word. */
export function roundStateLabel(state: number): string {
  return ROUND_STATE_LABELS[state] ?? `Unknown (${state})`;
}

/** True once the public round price is known (Settling or Settled). */
export function hasRoundPrice(state: number): boolean {
  return state === 3 || state === 4;
}

/** "$1,500" for 15_000_000 claim units ($0.0001 units). */
export function formatClaim(units: bigint): string {
  const whole = units / CLAIM_UNITS_PER_DOLLAR;
  const frac = (units % CLAIM_UNITS_PER_DOLLAR).toString().padStart(4, "0").replace(/0+$/, "");
  return `$${whole.toLocaleString("en-US")}${frac ? "." + frac : ""}`;
}

/**
 * USDC / cUSDC have 6 decimals. Whole dollars have no decimals ("$225" for 225_000_000 base units); cents always have
 * two ("$0.50" for 500_000, "$250.50"); real extra decimals are kept ("$0.125", "$0.1234").
 */
export function formatUsdc(baseUnits: bigint): string {
  const whole = baseUnits / 1_000_000n;
  let frac = (baseUnits % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  if (frac.length === 1) frac += "0";
  return `$${whole.toLocaleString("en-US")}${frac ? "." + frac : ""}`;
}

/**
 * Payout in cUSDC base units for a claim paid at `bucket`, exactly as ExitFair._settleOne:
 * owed = remainingClaim * cents ($0.0001 * 1¢ = $0.000001 = 1 base unit). 0 for never-exit / out of range.
 */
export function payoutAt(claimUnits: bigint, bucket: number): bigint {
  return claimUnits * BigInt(bucketCents(bucket));
}

/** Text under the price ladder. */
export function minimumPayoutText(claimUnits: bigint, bucket: number): string {
  if (!bucketCents(bucket)) return "You keep your full claim and are never paid early.";
  return `If you exit, you receive at least ${formatUsdc(payoutAt(claimUnits, bucket))} for your ${formatClaim(claimUnits)} claim.`;
}

/** Decrypted minimum (euint8 on chain): 1..8 or NEVER_EXIT. */
export function decryptedMinLabel(value: bigint | null): string {
  if (value === null) return "Not set";
  const n = Number(value);
  if (n === NEVER_EXIT) return "Never exit";
  return priceLabel(n);
}

/** Last payout: a zero handle means nothing was ever paid to this wallet. */
export function lastPayoutLabel(value: bigint | null): string {
  if (value === null) return "None yet";
  return value === 0n ? "$0 (nothing paid)" : formatUsdc(value);
}

export const short = (h: string, n = 4) => (h.length <= 2 * n + 2 ? h : `${h.slice(0, n + 2)}…${h.slice(-n)}`);
