// ExitFair Part 4 Step 1 - LIVE check of the home page "Open a real payout" section (docs/part4.md).
// Read-only: sends NO transaction and asks for NO signature. Uses the real Zama testnet relayer and BSC testnet RPC.
//
//   BASE_URL=https://<preview>.vercel.app node e2e/live-payout.mjs
//   BASE_URL=... VERCEL_BYPASS=<protection bypass secret> node e2e/live-payout.mjs   # if the preview is protected
//   node e2e/live-payout.mjs                 # no BASE_URL: starts `next start` on PORT (default 3419) from the
//                                            # current build (a NORMAL build: `npm run build`, not the e2e one)
//
// A clean headless Chrome (fresh context) opens the home page with a FAKE INSTALLED WALLET (window.ethereum that
// records every call and refuses everything) to prove the section never touches a wallet. It taps "Open a real
// payout", then "Open Cole's payout" (expects the live result $1,200 / $0 / 40c, labelled live), then "Now try
// Drew's" (expects the live refusal). It prints the timings and writes reports/part4-step1-live.json
// (REPORT=... to change; never the key pair or the permit).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 3419);
// BASE_URL is opened exactly as given (a Vercel share URL keeps its ?_vercel_share=... token intact; Vercel then sets
// its bypass cookie and redirects to "/"). Same-origin requests are recognised by ORIGIN.
const BASE_URL = process.env.BASE_URL ?? `http://localhost:${PORT}/`;
const ORIGIN = new URL(BASE_URL).origin;
/** BASE_URL with any share / bypass token hidden, for the report and the console. */
const SHOWN_URL = BASE_URL.replace(/([?&]_vercel_share=)[^&#]+/, "$1<redacted>");
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const REPORT = process.env.REPORT ?? path.resolve(WEB_DIR, "../reports/part4-step1-live.json");
const WAIT_MS = Number(process.env.WAIT_MS ?? 120_000);
const EXPECTED = { received: "$1,200", claimLeft: "$0", lowestPrice: "40¢" };

// Only to make sure the report never contains them (the file is public, but the report should not repeat it).
const permit = JSON.parse(fs.readFileSync(path.join(WEB_DIR, "public/demo/cole-permit.json"), "utf8"));
const secretBits = [permit.transportKeyPair.privateKey.replace(/^0x/, "").slice(0, 64), permit.serializedPermit.signature.replace(/^0x/, "").slice(0, 64)];

let server = null;
async function ensureServer() {
  if (process.env.BASE_URL) return;
  if (await fetch(BASE_URL).then((r) => r.ok).catch(() => false)) return;
  if (!fs.existsSync(path.join(WEB_DIR, ".next", "BUILD_ID"))) throw new Error("No build: run `npm run build` first, or set BASE_URL.");
  server = spawn("npx", ["next", "start", "-p", String(PORT)], { cwd: WEB_DIR, stdio: "ignore", detached: true });
  for (let i = 0; i < 120; i++) {
    if (await fetch(BASE_URL).then((r) => r.ok).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server did not start");
}

const result = { startedAt: new Date().toISOString(), baseUrl: SHOWN_URL, failures: [], timings: {}, checks: {}, cole: {}, drew: {}, requests: { beforeTap: [], cole: [], drew: [] } };
const fail = (m) => (result.failures.push(m), console.log("FAIL:", m));
let phase = "beforeTap";
let browser;
try {
  await ensureServer();
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    extraHTTPHeaders: process.env.VERCEL_BYPASS ? { "x-vercel-protection-bypass": process.env.VERCEL_BYPASS, "x-vercel-set-bypass-cookie": "true" } : undefined,
  });
  // A fake installed wallet: records every call, refuses everything. The section must never call it.
  await context.addInitScript(() => {
    const calls = [];
    window.__walletCalls = calls;
    window.ethereum = {
      isMetaMask: true,
      request: async ({ method }) => {
        calls.push(method);
        throw Object.assign(new Error(`live check wallet refuses ${method}`), { code: 4001 });
      },
      on() {},
      removeListener() {},
    };
  });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text().slice(0, 300)));
  page.on("request", (req) => {
    const url = req.url();
    const local = url.startsWith(ORIGIN + "/");
    if (local && !url.endsWith("/demo/cole-permit.json")) return;
    const entry = { t: Date.now(), method: req.method(), url: local ? url.slice(ORIGIN.length) : url };
    result.requests[phase]?.push(entry);
    req.response().then((res) => res && (entry.status = res.status())).catch(() => {});
  });

  let t = Date.now();
  await page.goto(BASE_URL);
  await page.getByTestId("open-payout-top").waitFor({ timeout: 60_000 });
  result.timings.pageLoadMs = Date.now() - t;
  await page.waitForTimeout(3_000); // let the page go idle: nothing of Zama's may load before a tap
  result.checks.permitFetchedBeforeTap = result.requests.beforeTap.some((r) => r.url.endsWith("/demo/cole-permit.json"));
  result.checks.relayerRequestsBeforeTap = result.requests.beforeTap.filter((r) => r.url.includes("relayer")).length;
  if (result.checks.permitFetchedBeforeTap) fail("the permit was fetched before the tap");
  if (result.checks.relayerRequestsBeforeTap) fail("the Zama relayer was called before the tap");

  await page.getByTestId("open-payout-top").click();
  phase = "cole";
  t = Date.now();
  await page.getByTestId("payout-open-cole").click();
  await page.waitForSelector('[data-testid="payout-cole"]:is([data-state="live"],[data-state="failed"])', { timeout: WAIT_MS });
  result.timings.coleMs = Date.now() - t;
  const coleCard = page.getByTestId("payout-cole");
  result.cole.state = await coleCard.getAttribute("data-state");
  result.cole.source = await coleCard.getAttribute("data-source");
  if (result.cole.state === "live") {
    result.cole.values = {
      received: await page.getByTestId("payout-received").getAttribute("data-value"),
      claimLeft: await page.getByTestId("payout-claim-left").getAttribute("data-value"),
      lowestPrice: await page.getByTestId("payout-lowest-price").getAttribute("data-value"),
    };
    result.cole.shown = (await page.getByTestId("payout-cole-when").innerText()).replace(/\s+/g, " ");
    for (const k of Object.keys(EXPECTED)) if (result.cole.values[k] !== EXPECTED[k]) fail(`Cole ${k} = ${result.cole.values[k]}, expected ${EXPECTED[k]}`);
    if (result.cole.source !== "live") fail(`Cole result labelled ${result.cole.source}, expected live`);
  } else {
    const e = page.getByTestId("payout-cole-error");
    result.cole.kind = await e.getAttribute("data-kind");
    result.cole.raw = await page.getByTestId("payout-cole-raw").textContent();
    fail(`Cole not opened live: ${result.cole.kind}: ${result.cole.raw}`);
  }

  if (result.cole.state === "live") {
    phase = "drew";
    t = Date.now();
    await page.getByTestId("payout-try-drew").click();
    await page.waitForSelector('[data-testid="payout-drew-result"]', { timeout: WAIT_MS });
    result.timings.drewMs = Date.now() - t;
    const r = page.getByTestId("payout-drew-result");
    result.drew.result = await r.getAttribute("data-result");
    result.drew.source = await r.getAttribute("data-source");
    result.drew.kind = await r.getAttribute("data-kind");
    result.drew.shown = (await r.locator("b").innerText()) + " " + (await r.locator("span").first().innerText());
    result.drew.raw = await page.getByTestId("payout-drew-raw").textContent();
    if (result.drew.result !== "refused" || result.drew.source !== "live") fail(`Drew: ${result.drew.result} (${result.drew.source ?? result.drew.kind}), expected a live refusal`);
    await page.waitForTimeout(1_000); // late request events
  }
  phase = "done";

  result.checks.walletCalls = await page.evaluate(() => window.__walletCalls);
  const prompts = result.checks.walletCalls.filter((m) => /requestAccounts|sign|sendTransaction|switch|addEthereumChain/.test(m));
  if (prompts.length) fail(`the wallet was asked: ${prompts.join(", ")}`);
  result.checks.colePermitFetches = result.requests.cole.filter((r) => r.url.endsWith("/demo/cole-permit.json")).length;
  result.checks.coleRelayerPosts = result.requests.cole.filter((r) => r.method === "POST" && r.url.includes("relayer")).length;
  result.checks.drewRelayerRequests = result.requests.drew.filter((r) => r.url.includes("relayer")).length;
  result.checks.drewAclReads = result.requests.drew.filter((r) => r.method === "POST" && !r.url.includes("relayer")).length;
  result.consoleErrors = consoleErrors;
} catch (e) {
  fail(String(e?.message ?? e).slice(0, 400));
} finally {
  await browser?.close().catch(() => {});
  if (server) try { process.kill(-server.pid); } catch {}
  result.ok = result.failures.length === 0;
  for (const k of Object.keys(result.requests)) result.requests[k] = result.requests[k].map(({ t, ...r }) => r);
  const text = JSON.stringify(result, null, 1);
  if (secretBits.some((s) => text.toLowerCase().includes(s.toLowerCase()))) {
    console.log("REFUSING to write report: it would contain the key pair or the permit signature");
    process.exitCode = 1;
  } else {
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, text);
    console.log("report:", REPORT);
  }
  console.log(`BASE_URL     ${SHOWN_URL}`);
  console.log(`page load    ${result.timings.pageLoadMs ?? "-"} ms`);
  console.log(`Cole         ${result.timings.coleMs ?? "-"} ms  ${result.cole.state ?? "-"} ${result.cole.values ? JSON.stringify(result.cole.values) : ""} ${result.cole.shown ?? ""}`);
  console.log(`Drew         ${result.timings.drewMs ?? "-"} ms  ${result.drew.result ?? "-"} (${result.drew.source ?? result.drew.kind ?? "-"}) ${result.drew.shown ?? ""}`);
  console.log(`wallet calls ${JSON.stringify(result.checks.walletCalls ?? [])}`);
  console.log(result.ok ? "LIVE PAYOUT CHECK: PASS" : `LIVE PAYOUT CHECK: FAIL (${result.failures.join("; ")})`);
  process.exit(result.ok ? 0 : 1);
}
