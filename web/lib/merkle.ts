import { concat, encodeAbiParameters, getAddress, hexToBigInt, keccak256, type Address, type Hex } from "viem";

/** leaf = keccak256(bytes.concat(keccak256(abi.encode(victim, claimSize)))) - matches ExitFair.join(). */
export function leafOf(victim: Address, claim: bigint): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint64" }], [victim, claim])));
}

const hashPair = (a: Hex, b: Hex): Hex => keccak256(hexToBigInt(a) < hexToBigInt(b) ? concat([a, b]) : concat([b, a]));

/** OpenZeppelin-compatible tree, leaves in the given order, odd last node promoted (as live-step2.mjs). */
export function buildTree(leaves: Hex[]): { root: Hex; proofs: Hex[][] } {
  if (leaves.length === 0) throw new Error("empty leaf list");
  const proofs: Hex[][] = leaves.map(() => []);
  const idx = leaves.map((_, i) => i);
  let layer = leaves;
  while (layer.length > 1) {
    for (let k = 0; k < leaves.length; ++k) {
      const sib = idx[k] ^ 1;
      if (sib < layer.length) proofs[k].push(layer[sib]);
      idx[k] = Math.floor(idx[k] / 2);
    }
    const next: Hex[] = [];
    for (let i = 0; i < layer.length; i += 2) next.push(i + 1 < layer.length ? hashPair(layer[i], layer[i + 1]) : layer[i]);
    layer = next;
  }
  return { root: layer[0], proofs };
}

export function verifyProof(proof: Hex[], root: Hex, leaf: Hex): boolean {
  return proof.reduce<Hex>((h, p) => hashPair(h, p), leaf).toLowerCase() === root.toLowerCase();
}

export function proofFromList(list: ReadonlyArray<{ address: Address; claim: bigint }>, me: Address) {
  if (list.length === 0) return { status: "no-list" as const };
  const leaves = list.map((l) => leafOf(getAddress(l.address), l.claim));
  const { root, proofs } = buildTree(leaves);
  const i = list.findIndex((l) => getAddress(l.address) === getAddress(me));
  if (i < 0) return { status: "absent" as const, listRoot: root };
  return { status: "found" as const, listRoot: root, claim: list[i].claim, proof: proofs[i] };
}
