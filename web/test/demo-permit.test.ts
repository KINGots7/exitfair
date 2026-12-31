// Part 4 Step 0: offline checks of the demo permit scope (lib/demo-permit.ts) and the Round 6 constants
// (lib/demo-round6.ts). Uses a made-up permit (fake key and signature); the real demo permit file stays outside the repo.
import { describe, expect, it } from "vitest";
import { checkDemoPermit, demoValueLabels, type DemoPermitFile } from "@/lib/demo-permit";
import { COLE, COLE_EXPECTED, COLE_HANDLES, DEMO_CONTRACT, DEMO_ROUND_ID, DREW, DREW_HANDLES } from "@/lib/demo-round6";
import { EXITFAIR_ADDRESS } from "@/lib/config";

const START = 1_798_677_231;
const PUB = "0x0300000000000000" + "ab".repeat(40);
function fake(over: (f: DemoPermitFile) => void = () => {}): DemoPermitFile {
  const f: DemoPermitFile = {
    chainId: 97,
    contract: DEMO_CONTRACT,
    signer: COLE,
    startTimestamp: START,
    durationDays: 60,
    transportKeyPair: { publicKey: PUB, privateKey: "0xFAKE", tkmsVersion: "0.13.20-0" },
    serializedPermit: {
      version: 1,
      eip712: {
        domain: { name: "Decryption", version: "1", chainId: "97", verifyingContract: "0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478" },
        primaryType: "UserDecryptRequestVerification",
        types: {},
        message: { publicKey: PUB, contractAddresses: [DEMO_CONTRACT], startTimestamp: String(START), durationDays: "60", extraData: "0x01" },
      },
      signature: "0x" + "11".repeat(65),
      signerAddress: COLE,
    },
  };
  over(f);
  return f;
}

describe("checkDemoPermit", () => {
  it("accepts Cole's ExitFair-only 60-day permit inside its window", () => {
    expect(checkDemoPermit(fake(), START + 1)).toEqual({ ok: true, expiresAt: START + 60 * 86_400 });
  });
  it("refuses expired, not-yet-valid, other chain, extra contracts, other signer, other key", () => {
    const bad = (f: DemoPermitFile, now = START + 1) => checkDemoPermit(f, now);
    expect(bad(fake(), START + 60 * 86_400)).toEqual({ ok: false, reason: "permit expired" });
    expect(bad(fake(), START - 1)).toEqual({ ok: false, reason: "permit not valid yet" });
    expect(bad(fake((f) => (f.serializedPermit.eip712.domain.chainId = "56")))).toMatchObject({ ok: false, reason: "not for BSC testnet (97)" });
    expect(bad(fake((f) => (f.serializedPermit.eip712.message.contractAddresses = [DEMO_CONTRACT, "0xbD875FBC6048461f703691793049Da082CeF9e78"])))).toMatchObject({ ok: false });
    expect(bad(fake((f) => (f.serializedPermit.signerAddress = DREW)))).toEqual({ ok: false, reason: "permit is not signed by Cole" });
    expect(bad(fake((f) => (f.transportKeyPair.publicKey = "0x03" + "cd".repeat(40))))).toEqual({ ok: false, reason: "permit is for another key pair" });
    expect(bad(fake((f) => (f.serializedPermit.eip712.primaryType = "Other")))).toMatchObject({ ok: false });
    expect(checkDemoPermit(null, START)).toMatchObject({ ok: false });
  });
});

describe("Round 6 demo constants", () => {
  it("are ExitFair Round 6 handles on chain 97, distinct for Cole and Drew", () => {
    expect(DEMO_CONTRACT).toBe(EXITFAIR_ADDRESS);
    expect(DEMO_ROUND_ID).toBe(6);
    const all = [...Object.values(COLE_HANDLES), ...Object.values(DREW_HANDLES)];
    for (const h of all) expect(h).toMatch(/^0x[0-9a-f]{64}$/);
    // Handle tail: 8-byte chain id (97 = 0x61), FHE type byte (05 = euint64, 02 = euint8), version byte.
    for (const h of all) expect(h.slice(-20, -4)).toBe("0000000000000061");
    expect([COLE_HANDLES.lastPayout, COLE_HANDLES.remainingClaim, DREW_HANDLES.lastPayout, DREW_HANDLES.remainingClaim].map((h) => h.slice(-4, -2))).toEqual(["05", "05", "05", "05"]);
    expect(COLE_HANDLES.minBucket.slice(-4, -2)).toBe("02");
    expect(new Set(all).size).toBe(all.length);
  });
  it("label Cole's expected values $1,200 / $0 / 40¢", () => {
    expect(demoValueLabels(COLE_EXPECTED)).toEqual({ lastPayout: "$1,200", remainingClaim: "$0", minBucket: "40¢" });
  });
});
