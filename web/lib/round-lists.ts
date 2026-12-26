// Verifies a stored public list (lib/round-leaves.ts ROUND_LISTS, by round id) against that round's on-chain root.
// Pure; unit-tested in test/round-lists.test.ts.
import { getAddress, type Address, type Hex } from "viem";
import { buildTree, leafOf } from "./merkle";
import { ROUND_LISTS, type ListLeaf } from "./round-leaves";

export type ListCheck =
  /** The stored list rebuilds exactly the on-chain root: its claims can be shown as verified. */
  | { status: "verified"; list: ReadonlyArray<ListLeaf>; root: Hex }
  /** A list is stored for this round but its root differs from the chain: never present it as verified. */
  | { status: "mismatch"; listRoot: Hex; chainRoot: Hex }
  /** No list stored for this round id. */
  | { status: "no-list" };

export function listRoot(list: ReadonlyArray<ListLeaf>): Hex {
  return buildTree(list.map((l) => leafOf(getAddress(l.address), l.claim))).root;
}

const rootCache = new Map<ReadonlyArray<ListLeaf>, Hex>();
const cachedRoot = (list: ReadonlyArray<ListLeaf>) => {
  let r = rootCache.get(list);
  if (!r) rootCache.set(list, (r = listRoot(list)));
  return r;
};

export function verifyRoundList(roundId: bigint | number | string, chainRoot: Hex, lists = ROUND_LISTS): ListCheck {
  const list = lists[String(roundId)];
  if (!list || list.length === 0) return { status: "no-list" };
  const root = cachedRoot(list);
  if (root.toLowerCase() !== chainRoot.toLowerCase()) return { status: "mismatch", listRoot: root, chainRoot };
  return { status: "verified", list, root };
}

/** Claim of `who` in a VERIFIED list, else null. */
export function verifiedClaim(check: ListCheck, who: Address): bigint | null {
  if (check.status !== "verified") return null;
  const a = getAddress(who);
  return check.list.find((l) => getAddress(l.address) === a)?.claim ?? null;
}
