# Part 4: open a real payout, no wallet needed

The home page has a button at the top, **"Open a real payout"**. It scrolls to a section under the Replay (the Replay
is unchanged), **"Open a real payout. No wallet needed."** That section shows Cole's encrypted Round 6 payout, stored on
BSC testnet, as an outsider sees it: three sealed values (Received in Round 6, Claim left, Lowest price), each with
its shortened encrypted value (handle).

- **"Open Cole's payout"** decrypts the three values live through Zama. No wallet is used. It shows honest progress
  ("Loading Zama's code…", then "Asking Zama…" with the seconds passed). Then the capsule opens: **$1,200, $0, 40¢**,
  with "Decrypted live by Zama just now" and the time.
- **"Now try Drew's"** runs the real check with the same permit on Drew's payout. The result is: **"Refused. Cole's
  permission can't open Drew's payout. Only Drew's wallet can."**, with "Checked against the access list on BSC
  testnet." The raw error is behind "Technical details".
- Label: "Cole and Drew are test wallets with made-up names. Cole signed a read-only permission for this demo. It
  can't move money. A real person's values open only with their own wallet."
- Links: [Round 6 payout transaction](https://testnet.bscscan.com/tx/0xeeca709e2c0eddea758d3bcd89e934414e35a6b68e53a5d876595d035db25b53)
  (settleBatch), [contract](https://testnet.bscscan.com/address/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7),
  [verified source](https://repo.sourcify.dev/97/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7) (Sourcify, exact match).

How it was proven to work, and the request-level evidence of who refuses Drew: `docs/part4-step0.md`.

## The demo permit: public on purpose

**File:** [`web/public/demo/cole-permit.json`](../web/public/demo/cole-permit.json). It is served at
`/demo/cole-permit.json` and fetched by the page only after a tap on "Open Cole's payout".

It holds exactly two things, and nothing else (a unit test and the secret scan both check this):

1. `transportKeyPair`: a **demo-only ML-KEM transport key pair**, made for this demo. It is **not a wallet key**: it
   can't sign anything or hold funds. Zama re-encrypts the decrypted values to its public key, so the page can read
   them with its private key.
2. `serializedPermit`: an EIP-712 `UserDecryptRequestVerification` that Cole's test wallet signed for that public key.

What it means:

- **What it opens: Cole's ExitFair values only.** The permit names one contract, ExitFair
  `0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7`, on BSC testnet (97). With it, Zama decrypts only handles that the
  on-chain access list (ACL) already lets Cole decrypt in ExitFair: Cole's received payout, claim left and lowest
  price. Anyone else's values are refused (Drew's are refused in the demo, by the ACL check).
- **It can't move money.** It is a read-only decryption permission. It is not a transaction signature, an approval
  or a key, and it gives no control over Cole's wallet or any token.
- **It can't be cancelled.** A signed permit is self-contained, and Zama has no way to revoke it early. Until it
  ends, anyone with this file can decrypt what the ACL lets Cole decrypt in ExitFair. That is why it is public on
  purpose: Cole is a test wallet with made-up values.
- **It ends 1 Mar 2027.** It starts 2026-12-31 00:33:51 UTC and lasts 60 days, so it ends
  **2027-03-01 00:33:51 UTC** (`startTimestamp` 1798677231 + 60 × 86,400 = 1803861231; checked against the file by
  `web/test/demo-payout.test.ts`). After that, the page says the demo permission has ended and offers only the
  recorded result.

Because of this, Cole's test wallet (victim_chi) must never be used for anything private again: whatever ExitFair lets
it decrypt is public until the permit ends.

### Proof: no wallet private key in the file or the commit

`/workspace/exitfair-work/part4-step1/prove-no-wallet-key.mjs` (outside the repo) reads every wallet file in
`/workspace/exitfair-wallets` in memory only. It collects every `private_key` field and every 64-hex string in them,
and checks that none appears in the permit file or in the whole staged diff of this commit (`git diff --cached`),
with and without `0x`, in any case, and also with whitespace and quotes removed. It prints only counts. Its output,
run on the staged commit:

```
wallet files read: 9
private_key fields found: 8
distinct 32-byte secrets checked (fields + any 64-hex in wallet files): 8
permit file: web/public/demo/cole-permit.json (staged: yes)
staged diff: 34 files
matches in permit file (with/without 0x, any case, also whitespace-squashed): 0
matches in staged diff (with/without 0x, any case, also whitespace-squashed): 0
RESULT: PASS - no wallet private key in the permit file or the staged diff
```

### Secret scan

The repo had no secret-scan configuration before this step. It now has `scripts/secret-scan.mjs`, which is run before every push (`node scripts/secret-scan.mjs`; the CI workflow is unchanged). It flags key-like fields (`privateKey` / `private_key` /
`PRIVATE_KEY` with a long value), PEM private keys and mnemonic fields in every tracked file.

**The only allowed file is `web/public/demo/cole-permit.json`.** Even that file is checked: it must hold only
`transportKeyPair` and `serializedPermit`, and its `privateKey` must not look like a 32-byte wallet key. No other
path is allowed.

## Rules the section follows

- **Saved Round 6 handles only** (`web/lib/demo-round6.ts`, read at block 151589731). Nothing depends on the latest
  round, so opening Round 7 later does not change the demo.
- **A saved result is never shown as live.** If Zama is slow (still no answer after 15 s), down (network failure or
  5xx), rate-limited (429), too slow (no answer in 60 s) or refuses, the page says so. It offers **"Try again"** and
  **"Show the recorded result"**. The recorded result is Step 0's live run (`reports/part4-step0-live.json`,
  31 Dec 2026, 00:37 UTC) and is labelled "Recorded result, not live." with that date. A late answer from an attempt
  the user abandoned is ignored.
- **"Refused" is said only for a real access refusal:** the SDK's `AclUserDecryptionError` ("… is not authorized
  to decrypt handle …", raised after the SDK reads the on-chain ACL), or the relayer's `not_allowed_on_host_acl`.
  A network error, 5xx, timeout or 429 on Drew's check says what it is, adds "This is not a refusal.", and offers Try
  again (`web/lib/demo-payout.ts` `classifyDemoError`, unit-tested).
- **After 1 Mar 2027** the section says the demo permission has ended and offers the recorded result. Nothing is loaded.
- **Nothing loads before a tap.** Zama's SDK code and the permit file load only after "Open Cole's payout". The Join
  screen used to preload the SDK when the page went idle, even on the home page; it now preloads it only once Join
  has been shown.
- **No wallet popup, even with MetaMask installed.** The demo uses its own SDK instance with a read-only provider and
  no signer, separate from the wallet-bound one Join and Fund use. A connected wallet on Join or Fund is not touched
  and its decrypt still works (e2e test).
- Double taps are blocked. Auto-scroll, focus, screen reader and reduced-motion behaviour follow the existing rules:
  the top button brings the heading to the top and focuses it (instantly with reduced motion), each result or error
  is brought into view if it's off screen and gets focus, and status lines are announced. The style is the same ash,
  black and white 3D.

## Tests

- **Vitest** `web/test/demo-payout.test.ts`: the shipped file holds only the key pair and the permit, covers ExitFair
  only, is signed by Cole, and ends 2027-03-01T00:33:51Z; the recorded result equals Step 0's report; refusal vs
  network / 5xx / timeout / 429 classification; wording ("Refused." only for a refusal).
- **Playwright** `web/e2e/payout-demo.spec.ts` (chrome and webkit projects), with Zama replaced by the build-gated
  stand-in in `lib/e2e.ts`: success, slow, down, 503, rate-limited, timeout, expired permit, Drew refused, Drew
  network error, double tap, installed wallet never called, Join decrypt with a connected wallet still working, no
  wallet installed, 390px, 320px, desktop, reduced motion and keyboard.
- **Live** (real Zama, real BSC testnet, no transaction): `web/e2e/live-payout.mjs`. It takes `BASE_URL`, opens the
  home page in a clean Chrome with a fake installed wallet that records every call, opens Cole's payout, tries
  Drew's, and prints the timings. It writes `reports/part4-step1-live.json`.

```sh
cd web
BASE_URL=https://<preview>.vercel.app node e2e/live-payout.mjs
# protected preview: add VERCEL_BYPASS=<protection bypass secret>
```

The Step 0 test route `/demo-decrypt-check` and its script `e2e/live-demo-decrypt.mjs` were removed: the real page
and `e2e/live-payout.mjs` replace them.
