// Copies the SDK's self-contained encrypt worker (an IIFE bundle, no imports) into public/ so the browser
// can spawn it from a same-origin URL: web({ offloadWorker: "/zama/encrypt.worker.js" }).
// This sidesteps bundler detection of `new Worker(new URL(...))` inside node_modules.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const pkgJson = require.resolve("@zama-fhe/sdk/package.json");
const { version } = JSON.parse(readFileSync(pkgJson, "utf8"));
const src = join(dirname(pkgJson), "dist/esm/encrypt.worker.js");
const outDir = join(dirname(fileURLToPath(import.meta.url)), "../public/zama");
mkdirSync(outDir, { recursive: true });
copyFileSync(src, join(outDir, "encrypt.worker.js"));
console.log(`copied @zama-fhe/sdk@${version} encrypt.worker.js -> public/zama/`);
