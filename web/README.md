# ExitFair web: Step 3 Phase 1 (Browser FHE Spike)

A minimal Next.js app (App Router, TypeScript, Tailwind v4) that proves one live flow on BSC Testnet (97), entirely in the browser:

connect wallet → encrypt the minimum price bucket in the browser (`@zama-fhe/sdk`) → tick "this is final" → `join()` from the browser wallet → decrypt your own `minBucket` and `remainingClaim` in the browser (EIP-712 user decryption).

No server key and no API key. Nothing secret lives in this folder, and no `NEXT_PUBLIC_*` variables are used.

| | |
|---|---|
| ExitFair | `0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7` (ABI copied into `lib/exitfair-abi.ts` from `out/ExitFair.sol/ExitFair.json`) |
| cUSDCMock | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| RPC | `https://bsc-testnet-rpc.publicnode.com` |
| Relayer | `https://relayer.testnet.zama.org` (shared testnet relayer from the SDK's `bscTestnet` preset) |

## Run

Needs Node ≥ 22 (the SDK's requirement).

```bash
cd web
npm ci
npm run dev        # http://localhost:3000
# or
npm run build && npm run start
```

`predev` and `prebuild` run `scripts/copy-worker.mjs`, which copies the SDK's encrypt worker into `public/zama/` (that folder is gitignored and regenerated on each build).

## Round leaf list (needed before real joins)

`lib/round-leaves.ts` holds the public Round 3 leaf list (address + claim size in $0.0001 units, in tree order). **It's an empty placeholder for now.** The page rebuilds the Merkle tree in the browser, checks its root against the on-chain `merkleRoot` and shows one of:
- listed
- not listed on this round's list
- list not loaded
- bundled list root ≠ on-chain root

For testing you can override the claim and proof with query params:

```
/?claim=15000000&proof=0xabc…,0xdef…
```

Leave `proof` empty for a single-leaf tree. The override is still checked against the on-chain root.

## SDK usage

- `@zama-fhe/sdk@3.10.0`, browser relayer `web()` from `@zama-fhe/sdk/web`, `createConfig` from `@zama-fhe/sdk/viem` (viem `PublicClient` over the public RPC, and a `WalletClient` over `custom(window.ethereum)`), chain preset `bscTestnet` from `@zama-fhe/sdk/chains` with only `network` overridden.
- Encrypt: `sdk.encrypt({ values: [{ value, type: "euint8" }], contractAddress, userAddress })`.
- Decrypt: `sdk.decryption.decryptValues([{ encryptedValue, contractAddress }])`. The wallet signs the EIP-712 permit on first use, and the permit and keypair are cached in IndexedDB.
- All SDK imports are dynamic `import()`s in `lib/fhe.ts`, called only from client effects and click handlers. The whole screen is mounted via `next/dynamic(..., { ssr: false })` (`components/ClientOnly.tsx`). The SDK never runs on the server, and `serverExternalPackages` keeps it out of server bundles anyway.

## Bundling and header choices

- **WASM:** no Next/webpack WASM config is needed. In the browser, `@fhevm/sdk` compiles TFHE/KMS WASM from base64 embedded in its JS, so there are no `.wasm` asset URLs to resolve. It works with the default Turbopack build in Next 16.
- **Encrypt worker:** the SDK spawns `new Worker(new URL("./encrypt.worker.js", import.meta.url))` from inside `node_modules`, and bundlers don't reliably rewrite that. `dist/esm/encrypt.worker.js` is a self-contained IIFE with no imports, so we copy it to `public/zama/encrypt.worker.js` and pass `web({ offloadWorker: "/zama/encrypt.worker.js" })`. Encryption and ZK proof generation then run off the main thread from a same-origin URL.
- **Cross-origin isolation:** every route sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (`next.config.ts`). This enables `SharedArrayBuffer`, so TFHE runs multi-threaded. Without it, the SDK falls back to single-threaded, which is slower but still correct. The relayer and the RPC are reached with CORS `fetch()`, which `require-corp` allows. Only no-cors third-party subresources would be blocked, and the page has none. `require-corp` was chosen over `credentialless` because Safari supports it. The header shows on the page as "crossOriginIsolated: yes".
  - Caveat: `COOP: same-origin` can break popup-based wallet connectors (e.g. some WalletConnect or Coinbase popups). Injected `window.ethereum` wallets (MetaMask, Rabby, OKX, Binance Web3 Wallet extension) are unaffected. If a popup connector is added later, switch COOP to `same-origin-allow-popups` and accept single-threaded WASM, or test carefully.

## Automation hooks (`data-testid`)

`connect-button, wallet-address, chain-status, eligibility, bucket-select, encrypt-button, encrypt-status, final-checkbox, join-button, join-tx-link, join-status, decrypt-button, decrypted-min-bucket, decrypted-remaining-claim, round-id, round-state, error-message`, plus these extras:
- `sdk-status` (`data-status=loading|ready|error`)
- `switch-chain-button`
- `round-price`
- `decrypt-progress`
- `decrypt-retry-button`

`encrypt-status`, `join-status` and `eligibility` also expose a `data-state` attribute.

## Verified locally (headless Chrome 2026-12-25, `next start`)

- Page loads with zero console errors. The SDK modules load, and `crossOriginIsolated === true`.
- Live Round 3 is read from chain (state Open, root `0x8b30…e52c`).
- A real in-browser encryption of bucket 4 against the live relayer took ~8 s (handle + 230-byte input proof) through the worker, using a read-only mock EIP-1193 provider (random address, no keys).
- States checked:
  - wrong-network (chain 56)
  - "already joined" (Ada's public address)
  - "not listed" (bad `?proof`)
  - "signature refused" on decrypt (wallet returns 4001)
- `lib/merkle.ts` reproduces the live Round 1/2 root `0x4bb0…8f1e` and all 5 proofs from `reports/bsc-testnet-step2.json`.

Not verified here: a real wallet-signed `join()` and a real user decryption. Those need a real wallet extension and a listed, never-joined address.
