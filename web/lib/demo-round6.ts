// Part 4 Step 0: the Round 6 handles a judge's browser decrypts with the demo permit (docs/part4-step0.md).
// Handles are public (anyone can read them with an eth_call); only the ACL decides who may decrypt them.
// Read from ExitFair on BSC testnet at block READ_AT_BLOCK, when Round 6 was Settled (roundState 4, winningBucket 8)
// and Round 7 was not opened (roundState 0), so these are the values Round 6 left behind.
import type { Address, Hex } from "viem";
import { EXITFAIR_ADDRESS } from "./config";

export const DEMO_ROUND_ID = 6;
export const DEMO_CHAIN_ID = 97;
export const DEMO_CONTRACT: Address = EXITFAIR_ADDRESS;
/** Block the handles below were read at (eth_call with blockNumber). */
export const READ_AT_BLOCK = 151589731n;

/** Cole = test wallet victim_chi. The demo permit is signed by this address. */
export const COLE: Address = "0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4";
/** Drew = test wallet victim_dee. The demo permit must NOT open these. */
export const DREW: Address = "0x659fdD4Ab2a1d7121c71a0E0BC7F040bA81DCddE";

export const COLE_HANDLES = {
  /** lastPayoutOf(Cole): euint64, cUSDC base units (6 decimals). */
  lastPayout: "0x94a4ed301024c03b3b73edf78f8adf3b1bde7ee6a9ff00000000000000610500" as Hex,
  /** remainingClaimOf(Cole): euint64, $0.0001 units. */
  remainingClaim: "0x00f4bfef69b86fd3769966f775395ddccf9d77ebeaff00000000000000610500" as Hex,
  /** minBucketOf(Cole): euint8, 5c buckets (255 = never exit). */
  minBucket: "0x6916abf169aa009c0f3dc7377d13cef63f7f5e3028ff00000000000000610200" as Hex,
} as const;

export const DREW_HANDLES = {
  lastPayout: "0x8617cb1f681ebb867d0ba8d7a557c6bb31b7f28209ff00000000000000610500" as Hex,
  remainingClaim: "0x62a3b49c73ea68da547fba179bdd44ec4ceeb72342ff00000000000000610500" as Hex,
} as const;

/** What Cole's handles decrypt to (checked live, docs/part4-step0.md): $1,200 / $0 / 40c. */
export const COLE_EXPECTED = { lastPayout: 1_200_000_000n, remainingClaim: 0n, minBucket: 8n } as const;
