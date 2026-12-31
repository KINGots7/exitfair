// ExitFair Part 4 Step 0 - LIVE wallet-free decryption check (docs/part4-step0.md). Read-only: sends NO transaction,
// asks for NO signature. Needs the network (BSC testnet RPC + Zama testnet relayer).
//
//   NEXT_PUBLIC_EXITFAIR_E2E=1 npm run build      # the /demo-decrypt-check route is a 404 in normal builds
//   node e2e/live-demo-decrypt.mjs                # starts `next start` on PORT (default 3419) from that build
//   DEMO_PERMIT=/path/demo-permit.json node e2e/live-demo-decrypt.mjs
//
// A clean headless Chrome (fresh context, no wallet, no window.ethereum) opens /demo-decrypt-check. The demo permit
// file (demo transport key pair + permit signed by Cole; kept outside the repo) is handed to the page at run time with
// page.evaluate, never via the URL. The page decrypts Cole's three Round 6 values (expected $1,200 / $0 / 40c), then
// tries Drew's lastPayout + remainingClaim with the same permit (expected: refused). Every request the page makes is
// logged (RPC method + target + selector, relayer URL + status) to tell WHO refused Drew.
// Results go to reports/part4-step0-live.json (handles, values, request log; never the key pair or the permit).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 3419);
const BASE_URL = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const DEMO_PERMIT = process.env.DEMO_PERMIT ?? "/workspace/exitfair-work/part4-step0/demo-permit.json";
const REPORT = process.env.REPORT ?? path.resolve(WEB_DIR, "../reports/part4-step0-live.json");
const ACL = "0x9adac873ae2f737af011f0778305cff0b220ac36"; // @zama-fhe/sdk bscTestnet preset aclContractAddress
const SELECTORS = { "0x1e2f86ba": "ACL.persistAllowed(bytes32,address)", "0x0d8e6e2c": "getVersion()", "0xb7f47bd6": "KMSVerifier read" };
const EXPECTED = { lastPayout: "1200000000", remainingClaim: "0", minBucket: "8" };

const demo = JSON.parse(fs.readFileSync(DEMO_PERMIT, "utf8"));
const secretBits = [demo.transportKeyPair.privateKey.replace(/^0x/, "").slice(0, 64), demo.serializedPermit.signature.replace(/^0x/, "").slice(0, 64)];

let server = null;
async function ensureServer() {
  if (process.env.BASE_URL) return;
  if (await fetch(BASE_URL).then((r) => r.ok).catch(() => false)) return;
  if (!fs.existsSync(path.join(WEB_DIR, ".next", "BUILD_ID"))) throw new Error("No build: run `NEXT_PUBLIC_EXITFAIR_E2E=1 npm run build` first.");
  server = spawn("npx", ["next", "start", "-p", String(PORT)], { cwd: WEB_DIR, stdio: "ignore", detached: true });
  for (let i = 0; i < 120; i++) {
    if (await fetch(BASE_URL).then((r) => r.ok).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server did not start");
}

const result = { startedAt: new Date().toISOString(), baseUrl: BASE_URL, failures: [], checks: {}, requests: { cole: [], drew: [] } };
const fail = (m) => (result.failures.push(m), console.log("FAIL:", m));
let phase = "load";
let browser;
try {
  await ensureServer();
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext(); // fresh: no storage, no extensions, no wallet
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text().slice(0, 300)));
  page.on("request", (req) => {
    if (phase !== "cole" && phase !== "drew") return;
    const url = req.url();
    if (url.startsWith(BASE_URL)) return;
    const entry = { method: req.method(), url };
    const body = req.postData();
    if (body && !url.includes("relayer")) {
      try {
        const calls = [JSON.parse(body)].flat();
        entry.rpc = calls.map((c) => {
          const to = c.params?.[0]?.to?.toLowerCase();
          const sel = c.params?.[0]?.data?.slice(0, 10);
          return `${c.method}${to ? ` -> ${to === ACL ? "ACL" : to}` : ""}${sel ? ` ${SELECTORS[sel] ?? sel}` : ""}`;
        });
      } catch {}
    }
    result.requests[phase].push(entry);
    req.response().then((res) => res && (entry.status = res.status())).catch(() => {});
  });
  page.on("response", async (res) => {
    if ((phase === "cole" || phase === "drew") && res.url().includes("relayer") && res.request().method() === "GET") {
      const e = result.requests[phase].find((x) => x.url === res.url() && x.status === undefined);
      if (e) e.body = (await res.text().catch(() => "")).slice(0, 400);
    }
  });

  await page.goto(`${BASE_URL}/demo-decrypt-check`);
  await page.waitForSelector('[data-testid="demo-ready"][data-ready="1"]', { timeout: 60_000 });
  result.checks.noWindowEthereum = await page.evaluate(() => typeof window.ethereum === "undefined");
  result.checks.crossOriginIsolated = await page.evaluate(() => crossOriginIsolated);
  if (!result.checks.noWindowEthereum) fail("window.ethereum is present");

  phase = "cole";
  let t = Date.now();
  const cole = await page.evaluate((f) => window.__exitfairDemoDecrypt(f, "cole"), demo);
  result.cole = { ...cole, ms: Date.now() - t };
  console.log("COLE", JSON.stringify(cole));
  if (!cole.check.ok) fail(`permit check: ${cole.check.reason}`);
  else if (!cole.result?.ok) fail(`Cole decrypt failed: ${cole.result?.name}: ${cole.result?.message}`);
  else {
    const v = Object.values(cole.result.values);
    result.cole.raw = { lastPayout: v[0], remainingClaim: v[1], minBucket: v[2] };
    for (const k of Object.keys(EXPECTED)) if (result.cole.raw[k] !== EXPECTED[k]) fail(`Cole ${k} = ${result.cole.raw[k]}, expected ${EXPECTED[k]}`);
  }

  phase = "drew";
  t = Date.now();
  const drew = await page.evaluate((f) => window.__exitfairDemoDecrypt(f, "drew"), demo);
  await new Promise((r) => setTimeout(r, 1500)); // let late request/response events land in the log
  result.drew = { ...drew, ms: Date.now() - t };
  console.log("DREW", JSON.stringify(drew));
  if (drew.result?.ok) fail("Drew's values were decrypted with Cole's permit");
  const drewRelayer = result.requests.drew.filter((r) => r.url.includes("relayer"));
  const drewAcl = result.requests.drew.filter((r) => r.rpc?.some((c) => c.includes("ACL.persistAllowed")));
  result.drewRefusedBy =
    drew.result?.ok ? "NOT REFUSED"
    : drewRelayer.length === 0 && drewAcl.length > 0 ? "SDK client side, after an on-chain ACL read (eth_call ACL.persistAllowed returned false); no relayer request was made"
    : drewRelayer.length > 0 ? "Zama relayer/KMS (a relayer request was made)"
    : "SDK client side, before any network call";
  phase = "done";

  result.checks.colePostedToRelayer = result.requests.cole.some((r) => r.method === "POST" && r.url.endsWith("/v2/user-decrypt"));
  result.checks.drewRelayerRequests = drewRelayer.length;
  result.checks.drewAclReads = drewAcl.length;
  result.consoleErrors = consoleErrors;
  const dump = await page.evaluate(() => document.documentElement.outerHTML + JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
  result.checks.pageShowsSecret = secretBits.some((s) => dump.toLowerCase().includes(s.toLowerCase()));
  if (result.checks.pageShowsSecret) fail("page shows the key pair or permit signature");
} catch (e) {
  fail(String(e?.message ?? e).slice(0, 400));
} finally {
  await browser?.close().catch(() => {});
  if (server) try { process.kill(-server.pid); } catch {}
  result.ok = result.failures.length === 0;
  const text = JSON.stringify(result, null, 1);
  if (secretBits.some((s) => text.toLowerCase().includes(s.toLowerCase()))) {
    console.log("REFUSING to write report: it would contain secret material");
    process.exitCode = 1;
  } else {
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, text);
    console.log("report:", REPORT);
  }
  console.log(result.ok ? "LIVE DEMO DECRYPT: PASS" : `LIVE DEMO DECRYPT: FAIL (${result.failures.join("; ")})`);
  process.exit(result.ok ? 0 : 1);
}
