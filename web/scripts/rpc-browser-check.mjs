#!/usr/bin/env node
// Manual check (NOT part of the CI / Playwright suite): can a real page reach the public BSC testnet RPCs?
//
//   node scripts/rpc-browser-check.mjs https://exitfair.vercel.app
//   CHROME_PATH=/path/to/chrome node scripts/rpc-browser-check.mjs http://localhost:3417
//
// Opens the URL in Chromium (system Chrome by default, like playwright.config.ts), then from INSIDE the page runs
// fetch() POST eth_chainId against each public RPC (same CORS / COEP rules as the app) and prints, per RPC:
// ok/error, HTTP status, result, time, plus whether window.crossOriginIsolated is true. Exit code 1 if any RPC
// fails or does not answer 0x61. Sends no keys, no addresses, nothing but eth_chainId.
import { chromium } from "@playwright/test";

const RPCS = ["https://bsc-testnet-rpc.publicnode.com", "https://bsc-testnet-dataseed.bnbchain.org", "https://bsc-testnet.drpc.org"];
const url = process.argv[2];
if (!url || !/^https?:\/\//.test(url)) {
  console.error("usage: node scripts/rpc-browser-check.mjs <page URL, e.g. https://exitfair.vercel.app>");
  process.exit(2);
}

const executablePath = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
let failed = false;
try {
  const page = await browser.newPage();
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  const isolated = await page.evaluate(() => window.crossOriginIsolated);
  console.log(`page: ${url}`);
  console.log(`  HTTP ${res?.status() ?? "?"}  COOP=${res?.headers()["cross-origin-opener-policy"] ?? "-"}  COEP=${res?.headers()["cross-origin-embedder-policy"] ?? "-"}`);
  console.log(`  window.crossOriginIsolated: ${isolated}`);
  const results = await page.evaluate(async (rpcs) => {
    const one = async (rpc) => {
      const t0 = performance.now();
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 10_000);
      try {
        const r = await fetch(rpc, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
          signal: ac.signal,
        });
        const text = await r.text();
        let result = null;
        let rpcError = null;
        try {
          const j = JSON.parse(text);
          result = j.result ?? null;
          rpcError = j.error ? JSON.stringify(j.error) : null;
        } catch {
          rpcError = `non-JSON body: ${text.slice(0, 80)}`;
        }
        return { rpc, ok: r.ok && result === "0x61", status: r.status, result, error: rpcError, ms: Math.round(performance.now() - t0) };
      } catch (e) {
        return { rpc, ok: false, status: null, result: null, error: `${e?.name ?? "Error"}: ${e?.message ?? e}`, ms: Math.round(performance.now() - t0) };
      } finally {
        clearTimeout(timer);
      }
    };
    return Promise.all(rpcs.map(one));
  }, RPCS);
  for (const r of results) {
    if (!r.ok) failed = true;
    console.log(`${r.ok ? "ok   " : "ERROR"} ${r.rpc}`);
    console.log(`      status=${r.status ?? "-"} result=${r.result ?? "-"} time=${r.ms}ms${r.error ? ` error=${r.error}` : ""}`);
  }
  console.log(`summary: ${results.filter((r) => r.ok).length}/${results.length} RPCs ok, crossOriginIsolated=${isolated}`);
} catch (e) {
  failed = true;
  console.error(`check failed: ${e?.message ?? e}`);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
