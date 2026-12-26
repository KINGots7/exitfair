import { describe, expect, it } from "vitest";
import { getAddress, type Address, type Hex } from "viem";
import { buildTree, leafOf, proofFromList, verifyProof } from "@/lib/merkle";
import { ROUND_LEAVES, ROUND_LEAVES_ROUND_ID, ROUND_LISTS } from "@/lib/round-leaves";

type Leaf = { address: Address; claim: bigint };

/** FIXED Round 3 test data (the list that was live for Round 3; see git 7e34849:web/lib/round-leaves.ts). */
const ROUND3_LEAVES: ReadonlyArray<Leaf> = [
  { address: "0xA759141898789Ff43fb73937beA9356b9F60f62D", claim: 20000000n }, // victim_ada
  { address: "0xB5540eEDe7eFcb05D1f3b2E32C09b3F041391ddB", claim: 10000000n }, // victim_ben
  { address: "0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4", claim: 30000000n }, // victim_chi
  { address: "0x659fdD4Ab2a1d7121c71a0E0BC7F040bA81DCddE", claim: 20000000n }, // victim_dee
  { address: "0x0a5AD7269A07f338398f4f18cB644F37c3D2bE9C", claim: 10000000n }, // victim_eli
  { address: "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d", claim: 15000000n }, // victim_fay
];
const ROUND3_ROOT: Hex = "0x8b306696158ae4b371e325ece89119efb1bf8a10bf075676858398f2b03be52c";

/** FIXED Round 4 test data: Round 3 list + victim_gus. */
const GUS: Address = "0x1C4282bf1A0937d8253f1Dbe25331fbbE2644B19";
const ROUND4_LEAVES: ReadonlyArray<Leaf> = [...ROUND3_LEAVES, { address: GUS, claim: 15000000n }];
const ROUND4_ROOT: Hex = "0xa8a9bd473e42bcba72559e7a72c860c3bfc8af7d7dfdaaf149cdd15e6f6cc7f0";

const FAY = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d";

function rootOf(leaves: ReadonlyArray<Leaf>): Hex {
  return buildTree(leaves.map((l) => leafOf(getAddress(l.address), l.claim))).root;
}

describe("Round 3 Merkle list (fixed test data)", () => {
  it("is the Round 3 list with 6 leaves", () => {
    expect(ROUND3_LEAVES).toHaveLength(6);
  });

  it("rebuilds the known on-chain Round 3 root", () => {
    expect(rootOf(ROUND3_LEAVES)).toBe(ROUND3_ROOT);
  });

  it("gives every listed wallet a proof that verifies against the root", () => {
    for (const l of ROUND3_LEAVES) {
      const r = proofFromList(ROUND3_LEAVES, l.address);
      expect(r.status).toBe("found");
      if (r.status !== "found") continue;
      expect(r.listRoot).toBe(ROUND3_ROOT);
      expect(r.claim).toBe(l.claim);
      expect(verifyProof(r.proof, ROUND3_ROOT, leafOf(l.address, l.claim))).toBe(true);
    }
  });

  it("finds fay with claim 15,000,000 regardless of address case", () => {
    const r = proofFromList(ROUND3_LEAVES, FAY.toLowerCase() as `0x${string}`);
    expect(r.status).toBe("found");
    if (r.status === "found") expect(r.claim).toBe(15_000_000n);
  });

  it("rejects a wrong claim size for a listed wallet", () => {
    const r = proofFromList(ROUND3_LEAVES, FAY);
    if (r.status !== "found") throw new Error("fay not found");
    expect(verifyProof(r.proof, ROUND3_ROOT, leafOf(FAY, 15_000_001n))).toBe(false);
  });

  it("rejects another wallet's proof", () => {
    const ada = proofFromList(ROUND3_LEAVES, ROUND3_LEAVES[0].address);
    if (ada.status !== "found") throw new Error("ada not found");
    expect(verifyProof(ada.proof, ROUND3_ROOT, leafOf(FAY, 15_000_000n))).toBe(false);
  });

  it("reports an unlisted wallet as absent", () => {
    const r = proofFromList(ROUND3_LEAVES, "0x000000000000000000000000000000000000dEaD");
    expect(r.status).toBe("absent");
  });

  it("does not list gus (added only in Round 4)", () => {
    expect(proofFromList(ROUND3_LEAVES, GUS).status).toBe("absent");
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

describe("Round 4 Merkle list (fixed test data)", () => {
  it("has 7 leaves", () => {
    expect(ROUND4_LEAVES).toHaveLength(7);
  });

  it("rebuilds the known on-chain Round 4 root", () => {
    expect(rootOf(ROUND4_LEAVES)).toBe(ROUND4_ROOT);
  });

  it("gives every listed wallet a proof that verifies against the root", () => {
    for (const l of ROUND4_LEAVES) {
      const r = proofFromList(ROUND4_LEAVES, l.address);
      expect(r.status).toBe("found");
      if (r.status !== "found") continue;
      expect(r.listRoot).toBe(ROUND4_ROOT);
      expect(r.claim).toBe(l.claim);
      expect(verifyProof(r.proof, ROUND4_ROOT, leafOf(l.address, l.claim))).toBe(true);
    }
  });

  it("finds gus with claim 15,000,000 regardless of address case", () => {
    const r = proofFromList(ROUND4_LEAVES, GUS.toLowerCase() as `0x${string}`);
    expect(r.status).toBe("found");
    if (r.status === "found") expect(r.claim).toBe(15_000_000n);
  });

  it("rejects a wrong claim size for gus", () => {
    const r = proofFromList(ROUND4_LEAVES, GUS);
    if (r.status !== "found") throw new Error("gus not found");
    expect(verifyProof(r.proof, ROUND4_ROOT, leafOf(GUS, 15_000_001n))).toBe(false);
  });

  it("a Round 3 proof does not verify against the Round 4 root", () => {
    const r = proofFromList(ROUND3_LEAVES, FAY);
    if (r.status !== "found") throw new Error("fay not found");
    expect(verifyProof(r.proof, ROUND4_ROOT, leafOf(FAY, 15_000_000n))).toBe(false);
  });
});

describe("live ROUND_LEAVES (lib/round-leaves.ts)", () => {
  it("is the Round 4 list with 7 leaves", () => {
    expect(ROUND_LEAVES_ROUND_ID).toBe(4n);
    expect(ROUND_LEAVES).toHaveLength(7);
  });

  it("matches the fixed Round 4 data exactly (order and claims)", () => {
    expect(ROUND_LEAVES.map((l) => [getAddress(l.address), l.claim])).toEqual(
      ROUND4_LEAVES.map((l) => [getAddress(l.address), l.claim]),
    );
  });

  it("rebuilds the Round 4 root", () => {
    expect(rootOf(ROUND_LEAVES)).toBe(ROUND4_ROOT);
  });

  it("gives every listed wallet a proof that verifies against the Round 4 root", () => {
    for (const l of ROUND_LEAVES) {
      const r = proofFromList(ROUND_LEAVES, l.address);
      expect(r.status).toBe("found");
      if (r.status !== "found") continue;
      expect(r.listRoot).toBe(ROUND4_ROOT);
      expect(verifyProof(r.proof, ROUND4_ROOT, leafOf(l.address, l.claim))).toBe(true);
    }
  });

  it("finds gus with claim 15,000,000", () => {
    const r = proofFromList(ROUND_LEAVES, GUS);
    expect(r.status).toBe("found");
    if (r.status === "found") expect(r.claim).toBe(15_000_000n);
  });
});

/** FIXED Round 5 test data (prepared, not opened on chain): Round 4 list + one more person, claim $1,500. */
const EIGHTH: Address = "0xFc9a6beaB775d1FBA9b6966F9346162ea2C2FbeE";
const ROUND5_LEAVES: ReadonlyArray<Leaf> = [...ROUND4_LEAVES, { address: EIGHTH, claim: 15000000n }];
const ROUND5_ROOT: Hex = "0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928";

describe("Round 5 Merkle list (ROUND_LISTS['5'])", () => {
  it("fixed data rebuilds the exact 8-leaf root", () => {
    expect(ROUND5_LEAVES).toHaveLength(8);
    expect(rootOf(ROUND5_LEAVES)).toBe(ROUND5_ROOT);
  });
  it("the stored list equals the fixed data (order and claims) and rebuilds the same root", () => {
    expect(ROUND_LISTS["5"].map((l) => [getAddress(l.address), l.claim])).toEqual(ROUND5_LEAVES.map((l) => [getAddress(l.address), l.claim]));
    expect(rootOf(ROUND_LISTS["5"])).toBe(ROUND5_ROOT);
  });
  it("every Round 5 wallet gets a proof that verifies against the Round 5 root, and not against Round 4's", () => {
    for (const l of ROUND5_LEAVES) {
      const r = proofFromList(ROUND_LISTS["5"], l.address);
      if (r.status !== "found") throw new Error(`${l.address} not found`);
      expect(r.claim).toBe(l.claim);
      expect(verifyProof(r.proof, ROUND5_ROOT, leafOf(l.address, l.claim))).toBe(true);
      expect(verifyProof(r.proof, ROUND4_ROOT, leafOf(l.address, l.claim))).toBe(false);
    }
  });
  it("Rounds 3 and 4 lists and roots are unchanged", () => {
    expect(rootOf(ROUND_LISTS["3"])).toBe(ROUND3_ROOT);
    expect(rootOf(ROUND_LISTS["4"])).toBe(ROUND4_ROOT);
    expect(proofFromList(ROUND_LISTS["4"], EIGHTH).status).toBe("absent");
  });
});
