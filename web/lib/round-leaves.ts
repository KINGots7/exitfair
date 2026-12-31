import type { Address } from "viem";

/**
 * PUBLIC Round 4 Merkle leaf list: (victim address, claim size in $0.0001 units). No secrets.
 *
 * ORDER MATTERS: the tree is built over leaves in exactly this order (same as scripts/live-join/live-step2.mjs:
 * OpenZeppelin-compatible double-hashed leaves, sorted-pair hashing, odd last node promoted).
 * The page recomputes the root from this list and compares it with the on-chain merkleRoot of the
 * current round, so a wrong or incomplete list is reported, never silently used.
 *
 * Example claim: $1,500 = 15_000_000.
 *
 * Round 4 list (ada, ben, chi, dee, eli, fay, gus), in tree order. On-chain Round 4 root at time of writing:
 *   0xa8a9bd473e42bcba72559e7a72c860c3bfc8af7d7dfdaaf149cdd15e6f6cc7f0
 */
export const ROUND_LEAVES_ROUND_ID = 4n;

export const ROUND_LEAVES: ReadonlyArray<{ address: Address; claim: bigint }> = [
  { address: "0xA759141898789Ff43fb73937beA9356b9F60f62D", claim: 20000000n }, // victim_ada
  { address: "0xB5540eEDe7eFcb05D1f3b2E32C09b3F041391ddB", claim: 10000000n }, // victim_ben
  { address: "0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4", claim: 30000000n }, // victim_chi
  { address: "0x659fdD4Ab2a1d7121c71a0E0BC7F040bA81DCddE", claim: 20000000n }, // victim_dee
  { address: "0x0a5AD7269A07f338398f4f18cB644F37c3D2bE9C", claim: 10000000n }, // victim_eli
  { address: "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d", claim: 15000000n }, // victim_fay
  { address: "0x1C4282bf1A0937d8253f1Dbe25331fbbE2644B19", claim: 15000000n }, // victim_gus
];

/** One public list entry: (victim address, claim size in $0.0001 units). */
export type ListLeaf = { address: Address; claim: bigint };

/** Rounds 1 and 2 (the recorded two-round test, reports/bsc-testnet-step2.json merkle section): ada..eli, 5 leaves.
 *  On-chain root of Round 1 and Round 2: 0x4bb0ce85a650aeeebbd33807e1dd9193670f7828d92af91f8c630b9318778f1e */
const LIST_ROUNDS_1_2: ReadonlyArray<ListLeaf> = ROUND_LEAVES.slice(0, 5);
/** Round 3: ada..fay, 6 leaves. On-chain root 0x8b306696158ae4b371e325ece89119efb1bf8a10bf075676858398f2b03be52c */
const LIST_ROUND_3: ReadonlyArray<ListLeaf> = ROUND_LEAVES.slice(0, 6);

/**
 * Every round's public list, BY ROUND ID (decimal string). A stored list is only ever presented as verified after
 * its rebuilt root equals that round's on-chain merkleRoot (verifyRoundList in lib/round-lists.ts).
 * Round 4 is ROUND_LEAVES itself (the live Join list, unchanged).
 */
/**
 * Round 5 (prepared; NOT opened on chain yet): the 7 Round 4 leaves in the same order + an 8th person, claim $1,500.
 * Root (same tree code, same leaf order): 0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928
 */
const LIST_ROUND_5: ReadonlyArray<ListLeaf> = [...ROUND_LEAVES, { address: "0xFc9a6beaB775d1FBA9b6966F9346162ea2C2FbeE", claim: 15000000n }];
/**
 * Round 6 (prepared; NOT opened on chain yet): the same 8 people as Round 5, same order, same claims.
 * Root (same as Round 5): 0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928
 */
const LIST_ROUND_6: ReadonlyArray<ListLeaf> = [...LIST_ROUND_5];
/**
 * Round 7 (prepared; NOT opened on chain yet): the same 8 people as Round 6, same order, same claims.
 * Root (same as Rounds 5 and 6): 0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928
 */
const LIST_ROUND_7: ReadonlyArray<ListLeaf> = [...LIST_ROUND_6];

export const ROUND_LISTS: Readonly<Record<string, ReadonlyArray<ListLeaf>>> = {
  "1": LIST_ROUNDS_1_2,
  "2": LIST_ROUNDS_1_2,
  "3": LIST_ROUND_3,
  [ROUND_LEAVES_ROUND_ID.toString()]: ROUND_LEAVES,
  "5": LIST_ROUND_5,
  "6": LIST_ROUND_6,
  "7": LIST_ROUND_7,
};

/**
 * The public list the Join flow uses for round `roundId`: the list stored under that round id, or an empty list
 * (the flow then reports "no list" instead of guessing). The caller still checks the rebuilt root against the
 * round's on-chain merkleRoot before anyone is told they are listed. Round 4 -> ROUND_LEAVES, as before.
 */
export function joinListFor(roundId: bigint | number | string): ReadonlyArray<ListLeaf> {
  return ROUND_LISTS[String(roundId)] ?? [];
}
