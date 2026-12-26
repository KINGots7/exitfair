import { describe, expect, it } from "vitest";
import {
  BUCKET_CHOICES,
  bucketCents,
  coinLabel,
  decryptedMinLabel,
  formatClaim,
  formatUsdc,
  hasRoundPrice,
  lastPayoutLabel,
  minimumPayoutText,
  payoutAt,
  priceLabel,
  roundPriceText,
  roundStateLabel,
} from "@/lib/format";

describe("price labels", () => {
  it("maps bucket 1..8 to 5..40 cents", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(bucketCents)).toEqual([5, 10, 15, 20, 25, 30, 35, 40]);
    expect([1, 3, 8].map(priceLabel)).toEqual(["5¢", "15¢", "40¢"]);
  });

  it("treats 0, 255 and out-of-range buckets as never exit", () => {
    for (const b of [0, 9, 255, -1, 2.5]) {
      expect(bucketCents(b)).toBe(0);
      expect(priceLabel(b)).toBe("Never exit");
    }
    expect(coinLabel(0)).toBe("Never");
    expect(coinLabel(4)).toBe("20¢");
  });

  it("offers the 8 buckets plus never exit (0) last", () => {
    expect([...BUCKET_CHOICES]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 0]);
  });

  it("round price text", () => {
    expect(roundPriceText(4)).toBe("Round price: 20¢. Sales volume is private.");
    expect(roundPriceText(7)).toBe("Round price: 35¢. Sales volume is private.");
    expect(roundPriceText(0)).not.toMatch(/Round price: \d/);
    expect(roundPriceText(0)).toMatch(/No round price/);
  });

  it("never uses the words cleared or sold", () => {
    for (let b = 0; b <= 9; b++) expect(roundPriceText(b)).not.toMatch(/clear|sold/i);
    for (let s = 0; s <= 5; s++) expect(roundStateLabel(s)).not.toMatch(/clear|sold/i);
  });
});

describe("round state labels", () => {
  it("maps the RoundState enum to words", () => {
    expect([1, 2, 3, 4, 5].map(roundStateLabel)).toEqual(["Open", "Closed", "Settling", "Settled", "Cancelled"]);
    expect(roundStateLabel(0)).toBe("Not opened");
    expect(roundStateLabel(9)).toBe("Unknown (9)");
  });
  it("knows when the round price is public", () => {
    expect([0, 1, 2, 3, 4, 5].map(hasRoundPrice)).toEqual([false, false, false, true, true, false]);
  });
});

describe("claim and payout maths", () => {
  it("formats claims in $0.0001 units", () => {
    expect(formatClaim(15_000_000n)).toBe("$1,500");
    expect(formatClaim(20_000_000n)).toBe("$2,000");
    expect(formatClaim(12_345n)).toBe("$1.2345");
    expect(formatClaim(0n)).toBe("$0");
  });

  it("formats cUSDC base units (6 decimals)", () => {
    expect(formatUsdc(225_000_000n)).toBe("$225");
    expect(formatUsdc(400_000_000n)).toBe("$400");
    expect(formatUsdc(500_000n)).toBe("$0.50");
    expect(formatUsdc(1n)).toBe("$0.000001");
  });

  it("formatUsdc shows cents with two decimals, whole dollars with none, real extra decimals kept", () => {
    expect(formatUsdc(250_500_000n)).toBe("$250.50");
    expect(formatUsdc(250_550_000n)).toBe("$250.55");
    expect(formatUsdc(700_000_000n)).toBe("$700");
    expect(formatUsdc(1_000_000_000n)).toBe("$1,000");
    expect(formatUsdc(1_234_500_000n)).toBe("$1,234.50");
    expect(formatUsdc(100_000n)).toBe("$0.10");
    expect(formatUsdc(125_000n)).toBe("$0.125");
    expect(formatUsdc(123_400n)).toBe("$0.1234");
    expect(formatUsdc(0n)).toBe("$0");
  });

  it("payout = claimUnits * cents, as ExitFair._settleOne", () => {
    // Contract NatSpec example: $2,000 = 20_000_000 units at 20c -> 400_000_000 base units.
    expect(payoutAt(20_000_000n, 4)).toBe(400_000_000n);
    // Step 2 live run: Eli $1,000 at 35c -> $350.
    expect(formatUsdc(payoutAt(10_000_000n, 7))).toBe("$350");
    expect(payoutAt(15_000_000n, 3)).toBe(225_000_000n);
    expect(payoutAt(15_000_000n, 0)).toBe(0n);
    expect(payoutAt(15_000_000n, 255)).toBe(0n);
  });

  it("minimum payout sentence", () => {
    expect(minimumPayoutText(15_000_000n, 3)).toBe("If you exit, you receive at least $225 for your $1,500 claim.");
    expect(minimumPayoutText(15_000_000n, 0)).toBe("You keep your full claim and are never paid early.");
  });

  it("decrypted values", () => {
    expect(decryptedMinLabel(3n)).toBe("15¢");
    expect(decryptedMinLabel(255n)).toBe("Never exit");
    expect(decryptedMinLabel(null)).toBe("Not set");
    expect(lastPayoutLabel(null)).toBe("None yet");
    expect(lastPayoutLabel(0n)).toBe("$0 (nothing paid)");
    expect(lastPayoutLabel(350_000_000n)).toBe("$350");
  });
});
