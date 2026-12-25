# ExitFair Step 3 Phase 1: browser FHE proof on the live Vercel site

Date: 2026-12-25, about 21:13 WAT (UTC+1). Recorded test run on BSC Testnet (chain 97).

## Result

One real browser encryption, one live `join()`, and one browser EIP-712 user decryption all ran on the deployed site **https://exitfair.vercel.app** (HTTP 200).

| Item | Value |
|---|---|
| Site | https://exitfair.vercel.app |
| Contract | `0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7` |
| Round | 3 (Open) |
| Round 3 Merkle root (6 leaves: ada, ben, chi, dee, eli, fay) | `0x8b306696158ae4b371e325ece89119efb1bf8a10bf075676858398f2b03be52c` |
| Victim | victim_fay `0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d`, claim 15,000,000 units ($1,500) |
| Minimum chosen | bucket 3 (15 cents per $1) |
| Browser encryption | 8.3 s, handle + 230-byte input proof, multi-threaded WASM (`crossOriginIsolated: yes`) |
| join() tx (sent by the browser wallet) | https://testnet.bscscan.com/tx/0xc5ed6c914ebc88e2eeb132620a6b0b9e6109fdb26bf1648a3bfde4a2867b0823 |
| join() block / gas / status | 150,596,997 / 1,299,493 / 1 |
| Browser user decryption | minBucket = **3**, remainingClaim = **15000000** |
| hasEverJoined(fay) after (RPC) | true |
| Browser console errors | 0 |

Screenshot: `reports/browser-fhe-proof.png`.

## Round 3 setup (fund wallet 0xf653...7326)

| Call | Tx | Gas |
|---|---|---|
| rebuildBatch(8) on round 2 | https://testnet.bscscan.com/tx/0xb811a9a93d0d99ffb26458f69ff851c65eb216241a628593ec1494637b60d56e | 3,717,433 |
| openRound (round 3, cap 8, addedBudget 0, deadline 2026-12-26 01:55:27 UTC) | https://testnet.bscscan.com/tx/0xe697f599731b50c871a4c896230fe911cd6d4fb4fe1562c0c1faaabb526b81c3 | 83,697 |

victim_fay was created outside the repo and funded with 0.02 tBNB from the fund wallet.

## How the browser proof was run

Headless Google Chrome (Playwright) opened the live Vercel URL with an injected `window.ethereum` EIP-1193 provider backed by victim_fay. The key stayed in the Node process and was never passed to the page. The page itself did the FHE work: SDK load, WASM encryption in the SDK worker, relayer calls, the `join()` transaction request (`eth_sendTransaction`), and the EIP-712 permit signature (`eth_signTypedData_v4`) for user decryption. The script clicked Connect wallet, picked bucket 3, clicked Encrypt in browser, ticked "I confirm: this is final", clicked Join, then clicked Decrypt my values. It checked the receipt on chain and checked the decrypted values against 3 and 15000000.

## SDK and bundling notes

- `@zama-fhe/sdk` 3.10.0, browser relayer from `@zama-fhe/sdk/web`, viem adapter from `@zama-fhe/sdk/viem`, `bscTestnet` preset with the shared relayer `https://relayer.testnet.zama.org`.
- WASM is embedded in the SDK JavaScript, so no `.wasm` serving config was needed.
- Bundlers did not reliably pick up the SDK encrypt worker from `node_modules`. `web/scripts/copy-worker.mjs` copies the self-contained worker to `public/zama/encrypt.worker.js` before dev and build, and the SDK is pointed at that same-origin URL.
- `next.config.ts` sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on every route, which enables multi-threaded WASM. Relayer and RPC fetches still work under these headers. Caveat: COOP `same-origin` can interfere with popup-based wallet connectors; extension wallets are unaffected.
- All SDK imports are dynamic and client-only.

## Notes

- After the join succeeded, the page re-checked `hasEverJoined` and shows the red "Already joined" notice. That is expected for a wallet that has now joined; the confirmed tx and decrypted values are shown below it in the screenshot.
- `src/ExitFair.sol` was not changed.
- Not in this phase: replay screen, demo-spot requests, fund and keeper screens. Round 3 is still open until its deadline.
