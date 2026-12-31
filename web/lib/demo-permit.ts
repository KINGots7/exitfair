// Part 4 Step 0: shape and scope checks for the demo decryption permit file (docs/part4-step0.md), and the labels
// for the decrypted values. Pure: no I/O, no SDK. Unit-tested offline in test/demo-permit.test.ts.
//
// The file holds a dedicated demo transport key pair (ML-KEM, NOT a wallet key) and an EIP-712
// UserDecryptRequestVerification permit that Cole's wallet signed for that key pair's public key. Whoever holds the
// file can ask Zama to user-decrypt what the on-chain ACL lets Cole decrypt, for the contracts in the permit, until
// it expires. The SDK and the relayer verify the signature; these checks only refuse a file whose scope is not what
// the demo expects (wrong chain, more contracts than ExitFair, wrong signer, mismatched key, expired).
import { formatClaim, formatUsdc, decryptedMinLabel } from "./format";
import { COLE, DEMO_CHAIN_ID, DEMO_CONTRACT } from "./demo-round6";

/** The shipped file (web/public/demo/cole-permit.json) holds exactly these two fields: the demo key pair and the permit. */
export type DemoPermitFile = {
  transportKeyPair: { publicKey: string; privateKey: string; tkmsVersion?: string };
  serializedPermit: {
    version: number;
    eip712: { domain: Record<string, unknown>; primaryType?: string; types: Record<string, { name: string; type: string }[]>; message: Record<string, unknown> };
    signature: string;
    signerAddress: string;
  };
};

export type DemoPermitCheck = { ok: true; expiresAt: number } | { ok: false; reason: string };

const eq = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** Checks the demo permit's shape and scope at `nowSec` (unix seconds). Does not verify the signature. */
export function checkDemoPermit(file: unknown, nowSec: number): DemoPermitCheck {
  const f = file as Partial<DemoPermitFile> | null;
  if (!f || typeof f !== "object") return { ok: false, reason: "not an object" };
  const kp = f.transportKeyPair, sp = f.serializedPermit;
  if (!kp || typeof kp.publicKey !== "string" || typeof kp.privateKey !== "string") return { ok: false, reason: "missing transport key pair" };
  if (!sp || !sp.eip712 || typeof sp.signature !== "string") return { ok: false, reason: "missing signed permit" };
  const { domain, message, primaryType } = sp.eip712;
  if (primaryType !== "UserDecryptRequestVerification") return { ok: false, reason: `unexpected permit type ${String(primaryType)}` };
  const extra = Object.keys(f).filter((k) => k !== "transportKeyPair" && k !== "serializedPermit");
  if (extra.length) return { ok: false, reason: `unexpected fields: ${extra.join(", ")}` };
  if (Number(domain?.chainId) !== DEMO_CHAIN_ID) return { ok: false, reason: "not for BSC testnet (97)" };
  const contracts = message?.contractAddresses;
  if (!Array.isArray(contracts) || contracts.length !== 1 || !eq(contracts[0], DEMO_CONTRACT))
    return { ok: false, reason: "permit must cover exactly the ExitFair contract" };
  if (!eq(sp.signerAddress, COLE)) return { ok: false, reason: "permit is not signed by Cole" };
  if (message?.delegatorAddress !== undefined) return { ok: false, reason: "delegated permits are not used by the demo" };
  if (!eq(message?.publicKey, kp.publicKey)) return { ok: false, reason: "permit is for another key pair" };
  const start = Number(message?.startTimestamp), days = Number(message?.durationDays);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(days) || days <= 0) return { ok: false, reason: "bad validity window" };
  const expiresAt = start + days * 86_400;
  if (nowSec < start) return { ok: false, reason: "permit not valid yet" };
  if (nowSec >= expiresAt) return { ok: false, reason: "permit expired" };
  return { ok: true, expiresAt };
}

/** Labels for Cole's three values: "$1,200", "$0", "40¢". */
export function demoValueLabels(v: { lastPayout: bigint; remainingClaim: bigint; minBucket: bigint }) {
  return { lastPayout: formatUsdc(v.lastPayout), remainingClaim: formatClaim(v.remainingClaim), minBucket: decryptedMinLabel(v.minBucket) };
}
