// Part 4 Step 1: the home page "Open a real payout" logic (lib/demo-payout.ts), the shipped permit file
// (public/demo/cole-permit.json) and the recorded result (lib/demo-round6.ts RECORDED vs reports/part4-step0-live.json).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkDemoPermit } from "@/lib/demo-permit";
import { classifyDemoError, demoError, errorFacts, failSource, failText, makeWatch, PAYOUT_INTRO, permitEnded, recordedWhen, shortHandle, slowTitle } from "@/lib/demo-payout";
import { COLE, COLE_EXPECTED, COLE_HANDLES, DEMO_CONTRACT, DEMO_PERMIT_EXPIRES_AT, DEMO_PERMIT_URL, DREW_HANDLES, RECORDED } from "@/lib/demo-round6";

const WEB = path.resolve(__dirname, "..");
const file = JSON.parse(fs.readFileSync(path.join(WEB, "public", DEMO_PERMIT_URL), "utf8"));

describe("shipped demo permit file", () => {
  it("holds exactly the demo key pair and the permit, nothing else", () => {
    expect(Object.keys(file).sort()).toEqual(["serializedPermit", "transportKeyPair"]);
    expect(Object.keys(file.transportKeyPair).sort()).toEqual(["privateKey", "publicKey", "tkmsVersion"]);
    expect(Object.keys(file.serializedPermit).sort()).toEqual(["eip712", "signature", "signerAddress", "version"]);
  });
  it("opens ExitFair only, is signed by Cole, and ends 1 Mar 2027 00:33:51 UTC", () => {
    const m = file.serializedPermit.eip712.message;
    expect(m.contractAddresses).toEqual([DEMO_CONTRACT]);
    expect(file.serializedPermit.signerAddress).toBe(COLE);
    expect(Number(m.startTimestamp) + Number(m.durationDays) * 86_400).toBe(DEMO_PERMIT_EXPIRES_AT);
    expect(new Date(DEMO_PERMIT_EXPIRES_AT * 1000).toISOString()).toBe("2027-03-01T00:33:51.000Z");
    expect(checkDemoPermit(file, Math.floor(Date.parse("2026-12-31T12:00:00Z") / 1000))).toEqual({ ok: true, expiresAt: DEMO_PERMIT_EXPIRES_AT });
    expect(checkDemoPermit(file, DEMO_PERMIT_EXPIRES_AT)).toEqual({ ok: false, reason: "permit expired" });
    expect(checkDemoPermit({ ...file, note: "x" }, DEMO_PERMIT_EXPIRES_AT - 10)).toMatchObject({ ok: false });
  });
  it("the transport key is not an Ethereum key (ML-KEM, kilobytes long)", () => {
    expect(file.transportKeyPair.privateKey.length).toBeGreaterThan(1000);
    expect(file.transportKeyPair.privateKey).not.toMatch(/^0x[0-9a-fA-F]{64}$/);
  });
  it("permitEnded switches at the permit's end", () => {
    expect(permitEnded(DEMO_PERMIT_EXPIRES_AT * 1000 - 1)).toBe(false);
    expect(permitEnded(DEMO_PERMIT_EXPIRES_AT * 1000)).toBe(true);
  });
});

describe("recorded result", () => {
  it("is Step 0's live run, word for word", () => {
    const rep = JSON.parse(fs.readFileSync(path.join(WEB, "..", "reports", "part4-step0-live.json"), "utf8"));
    expect(RECORDED.at).toBe(rep.startedAt);
    expect(rep.cole.result.values[COLE_HANDLES.lastPayout]).toBe(String(RECORDED.cole.lastPayout));
    expect(rep.cole.result.values[COLE_HANDLES.remainingClaim]).toBe(String(RECORDED.cole.remainingClaim));
    expect(rep.cole.result.values[COLE_HANDLES.minBucket]).toBe(String(RECORDED.cole.minBucket));
    expect(RECORDED.cole).toEqual(COLE_EXPECTED);
    expect(rep.drew.result).toMatchObject({ ok: false, name: RECORDED.drew.name, message: RECORDED.drew.message });
    expect(recordedWhen(RECORDED.at)).toBe("31 Dec 2026, 00:37 UTC");
  });
});

describe("classifyDemoError: refused only for a real access refusal", () => {
  const acl = Object.assign(new Error(`User ${COLE} is not authorized to decrypt handle ${DREW_HANDLES.lastPayout}!`), { name: "AclUserDecryptionError" });
  it("SDK ACL refusal and relayer not_allowed_on_host_acl are refusals", () => {
    expect(classifyDemoError(acl)).toBe("refused");
    const relayer = Object.assign(new Error("Relayer request failed"), { name: "RelayerResponseApiError", relayerApiError: { label: "not_allowed_on_host_acl", message: "Not allowed on host ACL" }, status: 400 });
    expect(classifyDemoError(relayer)).toBe("refused");
    expect(classifyDemoError(new Error("wrapper", { cause: acl }))).toBe("refused");
  });
  it("network, 5xx, timeout and 429 are never refusals", () => {
    expect(classifyDemoError(new TypeError("Failed to fetch"))).toBe("down");
    expect(classifyDemoError(new TypeError("Load failed"))).toBe("down"); // Safari
    expect(classifyDemoError(Object.assign(new Error("Relayer failed"), { name: "RelayerRequestFailedError", statusCode: 503 }))).toBe("down");
    expect(classifyDemoError(Object.assign(new Error("Bad gateway"), { status: 502 }))).toBe("down");
    expect(classifyDemoError(Object.assign(new Error("HTTP request failed. URL: https://bsc-testnet-rpc.publicnode.com"), { name: "HttpRequestError" }))).toBe("down");
    expect(classifyDemoError(Object.assign(new Error("Too Many Requests"), { status: 429 }))).toBe("rate-limited");
    expect(classifyDemoError(Object.assign(new Error("x"), { name: "RpcRateLimitError" }))).toBe("rate-limited");
    expect(classifyDemoError(Object.assign(new Error("Request timed out after 60000ms"), { name: "RelayerTimeoutError" }))).toBe("timeout");
    // A network error that mentions a handle is still a network error.
    expect(classifyDemoError(new Error(`Failed to fetch while decrypting ${DREW_HANDLES.lastPayout}`))).toBe("down");
    expect(classifyDemoError(new Error("something odd"))).toBe("other");
    expect(classifyDemoError("boom")).toBe("other");
  });
  it("the section's own errors keep their kind", () => {
    expect(classifyDemoError(demoError("expired", "x"))).toBe("expired");
    expect(classifyDemoError(demoError("timeout", "x"))).toBe("timeout");
  });
  it("errorFacts reads status, label and causes without throwing on getters", () => {
    const e = Object.assign(new Error("outer"), { cause: Object.assign(new Error("inner"), { statusCode: 503 }) });
    expect(errorFacts(e)).toMatchObject({ name: "Error", status: 503, message: "outer | inner" });
    const g = new Error("getter");
    Object.defineProperty(g, "status", { get: () => { throw new Error("nope"); } });
    expect(() => errorFacts(g)).not.toThrow();
  });
});

describe("words", () => {
  it("says Refused only for a refusal, and 'not a refusal' for every network kind", () => {
    expect(failText("refused", "drew")).toEqual({ title: "Refused.", body: "Cole's permission can't open Drew's payout. Only Drew's wallet can." });
    for (const k of ["rate-limited", "timeout", "down", "other"] as const) {
      const t = failText(k, "drew");
      expect(t.title).not.toMatch(/refused/i);
      expect(t.body).toMatch(/This is not a refusal\./);
    }
    expect(failText("expired", "cole").title).toBe("The demo permission has ended.");
  });
  it("names BSC testnet when the ACL read failed, Zama only when the relayer call failed", () => {
    for (const k of ["rate-limited", "timeout", "down", "other"] as const) {
      const b = failText(k, "drew", "bsc");
      expect(b.title).toMatch(/^BSC testnet /);
      expect(`${b.title} ${b.body}`).not.toMatch(/Zama|refused\./i);
      expect(b.body).toMatch(/This is not a refusal\./);
      const z = failText(k, "drew", "zama");
      expect(z.title).toMatch(/^Zama /);
      expect(failText(k, "drew")).toEqual(z); // default: Zama (unchanged wording)
    }
    expect(failText("down", "drew", "bsc").title).toBe("BSC testnet didn't answer.");
    expect(failText("timeout", "drew", "bsc").title).toBe("BSC testnet is too slow right now.");
    expect(failText("down", "cole", "bsc").body).toMatch(/Cole's payout was not checked/);
    expect(failText("refused", "drew", "bsc")).toEqual(failText("refused", "drew"));
    expect(failText("expired", "drew", "bsc")).toEqual(failText("expired", "drew"));
    expect(slowTitle("bsc")).toBe("BSC testnet is slow right now.");
    expect(slowTitle("zama")).toBe("Zama is slow right now.");
  });
  it("makeWatch / failSource: an ACL read running or failed is BSC testnet; after the reads answered it is Zama", () => {
    const seen: string[] = [];
    const w = makeWatch("zama", (s) => seen.push(s));
    expect(failSource(w)).toBe("zama"); // still loading Zama's code
    w.start();
    w.start();
    expect(failSource(w)).toBe("bsc"); // reads running (slow / timeout here = BSC testnet)
    w.end(true);
    expect(failSource(w)).toBe("bsc"); // one read still running
    w.end(true);
    expect(failSource(w)).toBe("zama"); // reads answered: the relayer is being asked
    expect(seen).toEqual(["bsc", "zama"]);
    const f = makeWatch("bsc");
    f.start();
    f.end(false); // no RPC answered
    expect(f.bscFailed).toBe(true);
    expect(failSource(f)).toBe("bsc");
    f.start();
    f.end(true);
    expect(failSource(f)).toBe("bsc"); // a failed read in this attempt keeps it on BSC testnet
    expect(failSource(null)).toBe("zama");
  });
  it("shortHandle keeps the start and the end", () => {
    expect(shortHandle(COLE_HANDLES.lastPayout)).toBe("0x94a4ed…610500");
  });
});

describe("payout section intro", () => {
  it("says the payout is stored encrypted and outsiders see only the encrypted values", () => {
    expect(PAYOUT_INTRO).toBe("This is Cole's payout from Round 6, stored encrypted on BSC testnet. Outsiders see only the encrypted values.");
  });
  it("the component renders the shared sentence, not the old one", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "components", "PayoutDemo.tsx"), "utf8");
    expect(src).toContain("{PAYOUT_INTRO}");
    expect(src).not.toContain("Outsiders see only this.");
  });
});
