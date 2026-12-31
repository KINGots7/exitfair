# Part 4 Step 0: wallet-free decryption with a demo permit

**Question:** can a judge with **no wallet** decrypt Cole's real Round 6 values live through Zama, using only a demo
key pair and a signed permit? And is the same permit refused for Drew?

**Answer:** yes, and yes. Cole decrypts to **$1,200 / $0 / 40¢**. Drew is refused twice over: by the SDK in the
browser, after an on-chain ACL read, and by the Zama relayer when the SDK check is skipped.

No transaction was sent. `src/ExitFair.sol` is unchanged. Round 7 was not opened.

## Setup

| | |
|---|---|
| Contract | ExitFair `0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7`, BSC testnet (97) |
| Round | 6, `roundState(6) = 4` (Settled), `winningBucket(6) = 8`; `roundState(7) = 0` (not opened) |
| Handles read at | block 151589731 → `web/lib/demo-round6.ts` |
| Cole | victim_chi `0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4` (signer of the permit) |
| Drew | victim_dee `0x659fdD4Ab2a1d7121c71a0E0BC7F040bA81DCddE` |
| SDK | `@zama-fhe/sdk` 3.10.0 over `@fhevm/sdk` 0.13.9; relayer `https://relayer.testnet.zama.org` |

## Method

1. **Handles.** `lastPayoutOf`, `remainingClaimOf` and `minBucketOf` were read for Cole and Drew with `eth_call`
   pinned to block 151589731, and stored as constants. Handles are public. Only the ACL decides who can decrypt them.
2. **Permit (offline, outside the repo).** The SDK's offline permit flow is `sdk.offline.preparePermit` →
   external `eth_signTypedData_v4` → `sdk.permits.registerPermit`. Under the hood, `preparePermit` calls
   `relayer.createUnsignedLegacyDecryptionPermitEip712`. The script calls that relayer method directly, so it controls
   and can export a **new, demo-only ML-KEM transport key pair** (`relayer.generateTransportKeyPair`). The script:
   - builds the EIP-712 `UserDecryptRequestVerification` (domain `Decryption` v1, chainId 97, verifyingContract
     `0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478`; message: `publicKey` = demo key, `contractAddresses` =
     `[ExitFair]` only, `durationDays` = 60);
   - signs it with Cole's key, held in memory inside the script only;
   - checks the result with `relayer.parseSignedDecryptionPermit` (signature vs signer, key binding, expiry).

   The key pair and permit are saved to `/workspace/exitfair-work/part4-step0/demo-permit.json` (chmod 600, not
   committed). The script is there too (`sign-permit.mjs`).
3. **Browser.** `web/e2e/live-demo-decrypt.mjs` runs in a clean headless Chrome: fresh context, no extension,
   `window.ethereum` undefined (asserted). It opens `/demo-decrypt-check`. That test route is not linked anywhere and
   is a 404 unless the build has `NEXT_PUBLIC_EXITFAIR_E2E=1`. The permit file is passed in with `page.evaluate`,
   never in a URL. The page (`web/lib/demo-decrypt.ts`) creates a `ZamaSDK` with **no signer**: just a read provider
   (the app's public RPC fallback list) and the web relayer. It then calls `relayer.parseTransportKeyPair` →
   `relayer.parseSignedDecryptionPermit` → `relayer.decryptValues`. Every request the page makes is logged.

## Results (live, 2026-12-31)

**Cole** (`reports/part4-step0-live.json`, about 4.4 s):

| value | handle | raw | shown |
|---|---|---|---|
| lastPayout (euint64, cUSDC 6 dp) | `0x94a4…610500` | `1200000000` | $1,200 |
| remainingClaim (euint64, $0.0001) | `0x00f4…610500` | `0` | $0 |
| minBucket (euint8, 5¢) | `0x6916…610200` | `8` | 40¢ |

Requests made:
1. Three `getVersion()` reads.
2. Six `ACL.persistAllowed` reads (each handle, for Cole and for the contract).
3. One KMSVerifier read.
4. `POST /v2/user-decrypt` → **202**, then `GET /v2/user-decrypt/<job>` → **200**.

The reply is re-encrypted to the demo public key and decrypted in the page with the demo private key.

**Drew** (same permit, lastPayout + remainingClaim):

- **Who refuses:** the SDK, in the browser (`@fhevm/sdk` `decryptValues`). Before sending anything to the relayer, it
  read the on-chain ACL: 4 × `eth_call` `ACL.persistAllowed(bytes32,address)` on
  `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` (selector `0x1e2f86ba`), which returned false. **No request went to
  the relayer** (0 relayer requests logged).
- **Error:** `AclUserDecryptionError`: `User 0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4 is not authorized to decrypt handle 0x8617cb1f681ebb867d0ba8d7a557c6bb31b7f28209ff00000000000000610500!` `Version: @fhevm/sdk@0.13.9`.
  No HTTP status: it's a client-side throw.
- **Without the SDK check:** to see whether a modified client could get past this, the exact request body the SDK
  sent for Cole was replayed from Node with Drew's handle swapped in. This was an off-chain HTTP request only
  (`/workspace/exitfair-work/part4-step0/node-bypass.mjs`, output in `relayer-bypass-output.txt`). The relayer took
  the job (`POST` → 202 `queued`), then the job **failed with HTTP 400**:
  `{"status":"failed","error":{"label":"not_allowed_on_host_acl","message":"Not allowed on host ACL: ACL check failed for 1 handle(s): handle=0x8617…610500 check=isAllowed(user 0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4)"}}`.
  Drew's remainingClaim (`0x62a3…610500`) got the same result.

So the permit only opens what the on-chain ACL already lets Cole decrypt.

## Limits and notes

- **The permit file is a bearer credential.** Anyone holding it can decrypt everything the ACL lets Cole decrypt in
  ExitFair (any round's handles Cole is allowed on, not only Round 6) until 2027-03-01. It can't be revoked early:
  a signed permit is self-contained (the SDK's own docs say so), and the ACL grants on these handles are permanent.
- **The handles change.** These are the values Round 6 left behind. Once Round 7 opens and Cole's state changes,
  `lastPayoutOf` etc. point to new handles. The stored Round 6 handles should still decrypt, as long as the ACL keeps
  Cole's grants on them (not tested past today).
- **The relayer can return a cached job.** The browser's identical Cole request returned the same job id as an earlier
  Node run with the same permit. The relayer seems to reuse identical requests, so the result still had to be
  decrypted with the demo key in the page.
- **The gate is a build flag.** In a normal build, `/demo-decrypt-check` is a 404 (checked with `next start`). Its
  client chunk is still emitted: code only, no key, no permit.
- **The live check needs the network** (BSC testnet RPC + Zama testnet relayer) and an e2e build. Only the shape and
  scope checks (`test/demo-permit.test.ts`) run offline.
- **WebKit / iPhone not checked.** Only Chrome was used.

## Rerun

Step 1 (`docs/part4.md`) removed the `/demo-decrypt-check` test route and `e2e/live-demo-decrypt.mjs`. The same
decryption now runs on the home page ("Open a real payout"), with the permit and demo key pair shipped in
`web/public/demo/cole-permit.json`. The live check is now:

```sh
cd web
BASE_URL=https://<preview>.vercel.app node e2e/live-payout.mjs
```
