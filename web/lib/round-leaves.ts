import type { Address } from "viem";

/**
 * PUBLIC Round 3 Merkle leaf list: (victim address, claim size in $0.0001 units). No secrets.
 *
 * ORDER MATTERS: the tree is built over leaves in exactly this order (same as scripts/live-join/live-step2.mjs:
 * OpenZeppelin-compatible double-hashed leaves, sorted-pair hashing, odd last node promoted).
 * The page recomputes the root from this list and compares it with the on-chain merkleRoot of the
 * current round, so a wrong or incomplete list is reported, never silently used.
 *
 * Example claim: $1,500 = 15_000_000.
 *
 * Round 3 list (ada, ben, chi, dee, eli, fay), in tree order. On-chain Round 3 root at time of writing:
 *   0x8b306696158ae4b371e325ece89119efb1bf8a10bf075676858398f2b03be52c
 */
export const ROUND_LEAVES_ROUND_ID = 3n;

export const ROUND_LEAVES: ReadonlyArray<{ address: Address; claim: bigint }> = [
  { address: "0xA759141898789Ff43fb73937beA9356b9F60f62D", claim: 20000000n }, // victim_ada
  { address: "0xB5540eEDe7eFcb05D1f3b2E32C09b3F041391ddB", claim: 10000000n }, // victim_ben
  { address: "0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4", claim: 30000000n }, // victim_chi
  { address: "0x659fdD4Ab2a1d7121c71a0E0BC7F040bA81DCddE", claim: 20000000n }, // victim_dee
  { address: "0x0a5AD7269A07f338398f4f18cB644F37c3D2bE9C", claim: 10000000n }, // victim_eli
  { address: "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d", claim: 15000000n }, // victim_fay
];
