// ExitFair Step 3 Part 1 - LIVE decryption test (read-only on chain: sends NO transaction).
//
//   node e2e/live-decrypt.mjs                     # starts `next start` on PORT (default 3418) from the existing build
//   BASE_URL=https://<preview>.vercel.app node e2e/live-decrypt.mjs
//
// victim_fay ALREADY joined Round 3 (bucket 3, claim $1,500). The page must go straight to her sealed capsule,
// stay NOT open until the EIP-712 user decryption succeeds, then show minBucket 3, remainingClaim 15000000 and
// the last payout.
//
// The private key is read only inside this Node process, from /workspace/exitfair-wallets/victim_fay.json
// (outside the repo). It is never passed to the page, never logged and never written. The page only sees an
// EIP-1193 provider whose sign requests are answered by Node. eth_sendTransaction / eth_sendRawTransaction /
// personal_sign / eth_sign are refused (4001), and any attempt is recorded as a failure.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createPublicClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 3418);
const BASE_URL = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const WALLET_FILE = process.env.WALLET_FILE ?? "/workspace/exitfair-wallets/victim_fay.json";
const REPORT_DIR = process.env.REPORT_DIR ?? path.resolve(WEB_DIR, "../reports");
const SHOT_PATH = path.join(REPORT_DIR, "step3-part1-live-decrypt.png");
const RESULT_PATH = path.join(REPORT_DIR, "step3-part1-live-decrypt.json");

const RPC = "https://bsc-testnet-rpc.publicnode.com";
const EXITFAIR = "0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7";
const EXPECTED_ADDR = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d";
const EXPECTED_MIN_BUCKET = "3";
const EXPECTED_REMAINING = "15000000";

// ------------------------------------------------------------------------------------------------ wallet (Node only)
const walletFile = JSON.parse(fs.readFileSync(WALLET_FILE, "utf8"));
const KEY_HEX = String(walletFile.private_key).toLowerCase().replace(/^0x/, "");
const account = privateKeyToAccount(`0x${KEY_HEX}`);
delete walletFile.private_key;
const ADDR = account.address;
if (ADDR.toLowerCase() !== EXPECTED_ADDR.toLowerCase() || String(walletFile.address).toLowerCase() !== EXPECTED_ADDR.toLowerCase()) {
  console.error("Wallet file address mismatch; aborting.");
  process.exit(2);
}
const containsKey = (s) => String(s ?? "").toLowerCase().includes(KEY_HEX);

const client = createPublicClient({ chain: bscTestnet, transport: http(RPC) });
const abi = parseAbi(["function hasEverJoined(address) view returns (bool)"]);

const REFUSED = new Set(["eth_sendTransaction", "eth_sendRawTransaction", "personal_sign", "eth_sign", "eth_signTransaction"]);
const READ_ONLY = new Set([
  "eth_call", "eth_getBalance", "eth_estimateGas", "eth_gasPrice", "eth_getTransactionCount", "eth_blockNumber",
  "eth_getTransactionReceipt", "eth_getTransactionByHash", "eth_getBlockByNumber", "eth_getBlockByHash", "eth_getCode",
  "eth_feeHistory", "eth_maxPriorityFeePerGas", "eth_getLogs", "eth_getStorageAt",
]);
const sameAddr = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
class RpcErr extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

let authorized = false;
const methodsCalled = [];
const refusedAttempts = [];
const typedDataSigned = [];

async function handle(method, params) {
  if (REFUSED.has(method)) {
    refusedAttempts.push(method);
    throw new RpcErr(4001, `Live test wallet refuses ${method}: this test must not send or sign transactions.`);
  }
  switch (method) {
    case "eth_requestAccounts":
      authorized = true;
      return [ADDR];
    case "eth_accounts":
      return authorized ? [ADDR] : [];
    case "eth_chainId":
      return "0x61";
    case "net_version":
      return "97";
    case "wallet_switchEthereumChain":
      if (Number(params?.[0]?.chainId) !== 97) throw new RpcErr(4902, "Unrecognized chain");
      return null;
    case "eth_signTypedData_v4": {
      const [a, b] = params ?? [];
      const td0 = sameAddr(a, ADDR) ? b : sameAddr(b, ADDR) ? a : null;
      if (!td0) throw new RpcErr(4100, "typed data address is not the connected account");
      const td = typeof td0 === "string" ? JSON.parse(td0) : td0;
      const types = { ...td.types };
      delete types.EIP712Domain;
      typedDataSigned.push({ primaryType: td.primaryType, domainName: td.domain?.name ?? null, chainId: td.domain?.chainId ?? null });
      return await account.signTypedData({ domain: td.domain ?? {}, types, primaryType: td.primaryType, message: td.message });
    }
    default:
      if (READ_ONLY.has(method)) return await client.request({ method, params: params ?? [] });
      throw new RpcErr(4200, `Unsupported method ${method}`);
  }
}

// ------------------------------------------------------------------------------------------------ server
let server = null;
async function ensureServer() {
  if (process.env.BASE_URL) return;
  const up = await fetch(BASE_URL).then((r) => r.ok).catch(() => false);
  if (up) return;
  if (!fs.existsSync(path.join(WEB_DIR, ".next", "BUILD_ID"))) throw new Error("No production build: run `npm run build` first.");
  server = spawn("npx", ["next", "start", "-p", String(PORT)], { cwd: WEB_DIR, stdio: "ignore", detached: true });
  for (let i = 0; i < 60; i++) {
    if (await fetch(BASE_URL).then((r) => r.ok).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server did not start on ${BASE_URL}`);
}

// ------------------------------------------------------------------------------------------------ run
const result = {
  test: "step3-part1-live-decrypt",
  site: BASE_URL,
  account: ADDR,
  startedAt: new Date().toISOString(),
  ok: false,
  hasEverJoined: null,
  steps: {},
  capsuleHistory: [],
  decrypted: null,
  checks: {},
  consoleErrors: [],
  ethereumMethodsCalled: [],
  refusedAttempts,
  typedDataSigned,
  failures: [],
};
const step = (k, v) => {
  result.steps[k] = v;
  console.log(`- ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
};
const fail = (m) => {
  result.failures.push(m);
  throw new Error(m);
};

let browser;
let page;
try {
  await ensureServer();
  result.hasEverJoined = await client.readContract({ address: EXITFAIR, abi, functionName: "hasEverJoined", args: [ADDR] });
  step("hasEverJoined (RPC)", result.hasEverJoined);
  if (result.hasEverJoined !== true) fail("victim_fay has not joined: this test only decrypts and must not join");

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") result.consoleErrors.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) => result.consoleErrors.push(`[pageerror] ${String(e.message).slice(0, 300)}`));
  page.on("request", (r) => {
    if ((r.postData() ?? "").includes("eth_sendRawTransaction")) result.failures.push("page broadcast a raw transaction");
  });

  await context.exposeFunction("__exitfairWallet", async (method, paramsJson) => {
    methodsCalled.push(String(method));
    try {
      const r = await handle(method, paramsJson ? JSON.parse(paramsJson) : []);
      return JSON.stringify({ result: r ?? null });
    } catch (e) {
      let message = e?.shortMessage || e?.message || String(e);
      if (containsKey(message)) message = "internal error (redacted)";
      return JSON.stringify({ error: { code: typeof e?.code === "number" ? e.code : -32603, message: message.slice(0, 300) } });
    }
  });
  await context.addInitScript((addr) => {
    const listeners = {};
    const emit = (ev, a) => (listeners[ev] || []).slice().forEach((f) => f(a));
    let connected = false;
    const provider = {
      isMetaMask: true,
      async request({ method, params } = {}) {
        const raw = await window.__exitfairWallet(method, JSON.stringify(params ?? [], (_, v) => (typeof v === "bigint" ? "0x" + v.toString(16) : v)));
        const out = JSON.parse(raw);
        if (out.error) throw Object.assign(new Error(out.error.message), { code: out.error.code });
        if (method === "eth_requestAccounts" && !connected) {
          connected = true;
          setTimeout(() => emit("accountsChanged", [addr]), 0);
        }
        return out.result;
      },
      on(ev, f) {
        (listeners[ev] ||= []).push(f);
        return provider;
      },
      removeListener(ev, f) {
        listeners[ev] = (listeners[ev] || []).filter((x) => x !== f);
        return provider;
      },
    };
    window.ethereum = provider;
  }, ADDR);

  const tid = (id) => page.locator(`[data-testid="${id}"]`).first();
  const text = async (id) => ((await tid(id).innerText({ timeout: 2000 }).catch(() => null)) ?? "<missing>").replace(/\s+/g, " ").trim();

  const resp = await page.goto(`${BASE_URL}/#join`, { waitUntil: "load", timeout: 90_000 });
  step("http", resp?.status());
  step("crossOriginIsolated", await page.evaluate(() => crossOriginIsolated));
  await page.waitForSelector('[data-testid="round-id"]', { timeout: 60_000 });
  step("round", `${await text("round-id")} / ${await text("round-state")}`);

  // Record every capsule state change, and whether decrypted values were on screen at that moment.
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="capsule"]');
    const log = (window.__capsuleLog = []);
    const rec = () =>
      log.push({ state: el.getAttribute("data-capsule-state"), decryptedShown: !!document.querySelector('[data-testid="decrypted-min-bucket"]'), t: Date.now() });
    rec();
    new MutationObserver(rec).observe(el, { attributes: true, attributeFilter: ["data-capsule-state"] });
  });

  // 1. Connect
  await tid("connect-button").click();
  await page.waitForFunction((a) => document.querySelector('[data-testid="wallet-address"]')?.getAttribute("data-address")?.toLowerCase() === a.toLowerCase(), ADDR, { timeout: 30_000 });
  step("wallet-address", await tid("wallet-address").getAttribute("data-address"));
  step("chain-status", await text("chain-status"));

  // 2. Straight to the already-joined capsule (no price ladder, no join button)
  await page.waitForSelector('[data-testid="already-joined"]', { timeout: 60_000 });
  step("pane", await text("already-joined"));
  result.checks.noJoinControls = (await page.locator('[data-testid="encrypt-button"], [data-testid="join-button"], [data-testid="bucket-select"]').count()) === 0;
  if (!result.checks.noJoinControls) fail("join controls shown to an already-joined wallet");
  const before = await tid("capsule").getAttribute("data-capsule-state");
  step("capsule before decrypt", before);
  result.checks.capsuleNotOpenBeforeDecrypt = before !== "open";
  if (before === "open") fail("capsule is open before decryption");
  if (before !== "joined") fail(`capsule state before decrypt is ${before}, expected joined`);
  await page.waitForSelector('[data-testid="sdk-status"][data-status="ready"]', { timeout: 120_000 });

  // 3. Decrypt (EIP-712 user decryption in the page; Node signs the typed data)
  const t0 = Date.now();
  await tid("decrypt-button").click();
  let retries = 0;
  for (;;) {
    await page.waitForFunction(
      () => document.querySelector('[data-testid="decrypted-min-bucket"]') || document.querySelector('[data-testid="error-message"]'),
      null,
      { timeout: 600_000 },
    );
    if (await tid("decrypted-min-bucket").count()) break;
    const err = await text("error-message");
    const kind = await tid("error-message").getAttribute("data-kind");
    const mid = await tid("capsule").getAttribute("data-capsule-state");
    if (mid === "open") fail("capsule opened although decryption failed");
    if ((kind === "relayer-slow" || kind === "relayer-down" || kind === "unknown") && retries < 3) {
      retries++;
      step(`decrypt retry ${retries}`, err);
      await page.locator('[data-testid="decrypt-retry-button"], [data-testid="error-action"]').first().click();
      continue;
    }
    fail(`decryption failed: ${err}`);
  }
  const decryptMs = Date.now() - t0;
  const minV = await tid("decrypted-min-bucket").getAttribute("data-value");
  const remV = await tid("decrypted-remaining-claim").getAttribute("data-value");
  const lastV = await tid("decrypted-last-payout").getAttribute("data-value");
  result.decrypted = {
    minBucket: minV,
    remainingClaim: remV,
    lastPayout: lastV === "" ? null : lastV,
    minBucketText: await text("decrypted-min-bucket"),
    remainingClaimText: await text("decrypted-remaining-claim"),
    lastPayoutText: await text("decrypted-last-payout"),
    wallClockMs: decryptMs,
    retries,
  };
  step("decrypted", result.decrypted);
  if (minV !== EXPECTED_MIN_BUCKET) fail(`decrypted minBucket ${minV} != ${EXPECTED_MIN_BUCKET}`);
  if (remV !== EXPECTED_REMAINING) fail(`decrypted remainingClaim ${remV} != ${EXPECTED_REMAINING}`);
  if (!result.decrypted.lastPayoutText || result.decrypted.lastPayoutText === "<missing>") fail("last payout not shown");

  // 4. Capsule opens only after decryption succeeded
  await page.waitForSelector('[data-testid="capsule"][data-capsule-state="open"]', { timeout: 10_000 });
  result.capsuleHistory = await page.evaluate(() => window.__capsuleLog.map(({ state, decryptedShown }) => ({ state, decryptedShown })));
  step("capsule history", result.capsuleHistory.map((h) => `${h.state}${h.decryptedShown ? "+values" : ""}`).join(" -> "));
  result.checks.capsuleOpenOnlyAfterDecrypt = result.capsuleHistory.every((h) => h.state !== "open" || h.decryptedShown);
  if (!result.checks.capsuleOpenOnlyAfterDecrypt) fail("capsule was open without decrypted values on screen");
  result.checks.capsuleOpenAtEnd = (await tid("capsule").getAttribute("data-capsule-state")) === "open";

  result.checks.noTransactionAttempted = refusedAttempts.length === 0 && !methodsCalled.includes("eth_sendTransaction");
  if (!result.checks.noTransactionAttempted) fail(`page attempted refused methods: ${refusedAttempts.join(", ")}`);
  result.checks.typedDataSignatures = typedDataSigned.length;
  if (result.consoleErrors.length) fail(`console errors: ${result.consoleErrors.length}`);
  result.ok = result.failures.length === 0;
} catch (e) {
  if (!result.failures.includes(e.message)) result.failures.push(String(e.message).slice(0, 400));
  console.log(`FAILED: ${e.message}`);
} finally {
  try {
    if (page) {
      result.finalError = await page.locator('[data-testid="error-message"]').first().innerText({ timeout: 1000 }).catch(() => null);
      const dump = await page.evaluate(() => document.documentElement.outerHTML + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).catch(() => "");
      result.checks.pageContainsPrivateKey = containsKey(dump);
      if (result.checks.pageContainsPrivateKey) {
        result.ok = false;
        result.failures.push("PRIVATE KEY FOUND IN PAGE: screenshot not saved");
      } else {
        await page.locator('[data-testid="capsule"]').scrollIntoViewIfNeeded().catch(() => {});
        await page.screenshot({ path: SHOT_PATH, fullPage: true });
        result.screenshot = SHOT_PATH;
      }
    }
  } catch (e) {
    result.failures.push(`finalize: ${e.message}`);
  }
  result.checks.consoleContainsPrivateKey = result.consoleErrors.some(containsKey);
  result.ethereumMethodsCalled = [...new Set(methodsCalled)];
  result.ethereumMethodCounts = methodsCalled.reduce((a, m) => ((a[m] = (a[m] ?? 0) + 1), a), {});
  result.finishedAt = new Date().toISOString();
  const json = JSON.stringify(result, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
  if (containsKey(json)) console.log("Result contained key material; not written.");
  else fs.writeFileSync(RESULT_PATH, json + "\n");
  await browser?.close();
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {}
  }
  console.log("\n==== ExitFair Step 3 Part 1 live decrypt ====");
  console.log(`ok: ${result.ok}  site: ${BASE_URL}  account: ${ADDR}`);
  if (result.decrypted) console.log(`decrypted: minBucket=${result.decrypted.minBucket} remainingClaim=${result.decrypted.remainingClaim} lastPayout=${result.decrypted.lastPayoutText}`);
  console.log(`capsule: ${result.capsuleHistory.map((h) => h.state).join(" -> ")}`);
  console.log(`ethereum methods: ${result.ethereumMethodsCalled.join(", ")}  refused: ${refusedAttempts.length}`);
  console.log(`console errors: ${result.consoleErrors.length}`);
  if (result.failures.length) console.log(`failures: ${result.failures.join(" | ")}`);
  console.log(`screenshot: ${result.screenshot ?? "(none)"}  result: ${RESULT_PATH}`);
  process.exit(result.ok ? 0 : 1);
}
