#!/usr/bin/env node
// Secret scan for the tracked files (run from anywhere inside the repo: `node scripts/secret-scan.mjs`; CI runs it).
// Fails on anything that looks like a private key: a "privateKey"/"private_key"/PRIVATE_KEY field with a long value,
// a PEM private key block, or a mnemonic field. The 64-hex hashes, handles and roots all over the repo are public and
// are NOT flagged on their own; only key-like fields are.
//
// ALLOWED: exactly ONE file, web/public/demo/cole-permit.json (the public demo permit + demo ML-KEM transport key
// pair, public on purpose: docs/part4.md). It is still checked: it must hold only those two fields, and its
// privateKey must not be a 32-byte (Ethereum-style) key.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ALLOWED = "web/public/demo/cole-permit.json";
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const SKIP = /^(lib|dependencies)\/|(^|\/)package-lock\.json$|\.(png|jpe?g|gif|ico|svg|woff2?|wasm|lock)$/;
const RULES = [
  { name: "private key field", re: /["']?(private[_-]?key|privateKey|PRIVATE_KEY|secret[_-]?key)["']?\s*[:=]\s*["']?(0x)?([0-9a-fA-F]{64,}|[A-Za-z0-9+/=]{40,})/g },
  { name: "PEM private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "mnemonic field", re: /["']?(mnemonic|seed[_-]?phrase)["']?\s*[:=]\s*["']([a-z]+ ){11,}[a-z]+["']/gi },
];
const ZERO = /^(0x)?0+$/;

const hits = [];
let scanned = 0;
for (const f of files) {
  if (SKIP.test(f)) continue;
  const p = path.join(root, f);
  let text;
  try {
    const buf = fs.readFileSync(p);
    if (buf.includes(0)) continue; // binary
    text = buf.toString("utf8");
  } catch {
    continue; // deleted in the working tree
  }
  scanned++;
  if (f === ALLOWED) {
    const j = JSON.parse(text);
    const keys = Object.keys(j).sort().join(",");
    if (keys !== "serializedPermit,transportKeyPair") hits.push(`${f}: allowed file must hold only transportKeyPair + serializedPermit (has ${keys})`);
    if (/^(0x)?[0-9a-fA-F]{64}$/.test(j.transportKeyPair?.privateKey ?? "")) hits.push(`${f}: transport privateKey looks like a 32-byte wallet key`);
    continue;
  }
  for (const r of RULES) {
    for (const m of text.matchAll(r.re)) {
      const value = (m[0].split(/[:=]/).pop() ?? "").replace(/["'\s]/g, "");
      if (ZERO.test(value)) continue; // placeholder (.env.example)
      const line = text.slice(0, m.index).split("\n").length;
      hits.push(`${f}:${line}: ${r.name}`); // never print the value
    }
  }
}
console.log(`secret scan: ${scanned} tracked files scanned, 1 allowed file (${ALLOWED}), ${hits.length} finding(s)`);
for (const h of hits) console.log("  " + h);
process.exit(hits.length ? 1 : 0);
