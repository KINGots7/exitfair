import { describe, expect, it } from "vitest";
import { getAddress, type Hex } from "viem";
import { buildTree, leafOf, proofFromList, verifyProof } from "@/lib/merkle";
import { ROUND_LEAVES, ROUND_LEAVES_ROUND_ID } from "@/lib/round-leaves";

const ROUND3_ROOT: Hex = "0x8b306696158ae4b371e325ece89119efb1bf8a10bf075676858398f2b03be52c";
const FAY = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d";

describe("Round 3 Merkle list", () => {
  it("is the Round 3 list with 6 leaves", () => {
    expect(ROUND_LEAVES_ROUND_ID).toBe(3n);
    expect(ROUND_LEAVES).toHaveLength(6);
  });

  it("rebuilds the known on-chain Round 3 root", () => {
    const { root } = buildTree(ROUND_LEAVES.map((l) => leafOf(getAddress(l.address), l.claim)));
    expect(root).toBe(ROUND3_ROOT);
  });

  it("gives every listed wallet a proof that verifies against the root", () => {
    for (const l of ROUND_LEAVES) {
      const r = proofFromList(ROUND_LEAVES, l.address);
      expect(r.status).toBe("found");
      if (r.status !== "found") continue;
      expect(r.listRoot).toBe(ROUND3_ROOT);
      expect(r.claim).toBe(l.claim);
      expect(verifyProof(r.proof, ROUND3_ROOT, leafOf(l.address, l.claim))).toBe(true);
    }
  });

  it("finds fay with claim 15,000,000 regardless of address case", () => {
    const r = proofFromList(ROUND_LEAVES, FAY.toLowerCase() as `0x${string}`);
    expect(r.status).toBe("found");
    if (r.status === "found") expect(r.claim).toBe(15_000_000n);
  });

  it("rejects a wrong claim size for a listed wallet", () => {
    const r = proofFromList(ROUND_LEAVES, FAY);
    if (r.status !== "found") throw new Error("fay not found");
    expect(verifyProof(r.proof, ROUND3_ROOT, leafOf(FAY, 15_000_001n))).toBe(false);
  });

  it("rejects another wallet's proof", () => {
    const ada = proofFromList(ROUND_LEAVES, ROUND_LEAVES[0].address);
    if (ada.status !== "found") throw new Error("ada not found");
    expect(verifyProof(ada.proof, ROUND3_ROOT, leafOf(FAY, 15_000_000n))).toBe(false);
  });

  it("reports an unlisted wallet as absent", () => {
    const r = proofFromList(ROUND_LEAVES, "0x000000000000000000000000000000000000dEaD");
    expect(r.status).toBe("absent");
  });

  it("reports an empty list as no-list", () => {
    expect(proofFromList([], FAY).status).toBe("no-list");
  });

  it("single-leaf tree: root is the leaf and the proof is empty", () => {
    const leaf = leafOf(FAY, 1n);
    const { root, proofs } = buildTree([leaf]);
    expect(root).toBe(leaf);
    expect(proofs[0]).toEqual([]);
    expect(verifyProof([], root, leaf)).toBe(true);
  });
});
