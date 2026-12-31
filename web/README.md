# ExitFair web: Step 3 (Replay, Join, Live round and Fund, 3D design)

Next.js 16 app (App Router, TypeScript) for ExitFair on BSC Testnet (97). It uses the ash, black and white 3D design. No server key, no API key, no `NEXT_PUBLIC_*` variables.

## Screens

| Screen | Status |
|---|---|
| **Replay** (home: `/` or `#replay`) | **Real, no wallet.** The recorded two-round test on BSC testnet in 5 steps: people join, Round 1 price 20¢, transfers, Round 2 price 35¢, transfers. Next, Back, Play all / Pause. Tap or keyboard-select a person (Enter/Space) to compare "What everyone sees" with "What only they see". Labelled "Recorded on BSC testnet" with the date; the five wallets are test wallets, so their private values are shown. See below. |
| **Open a real payout** (home, under the Replay; button at the top) | **Real, no wallet (Part 4).** Cole's encrypted Round 6 payout decrypted live through Zama with a public read-only demo permit (`public/demo/cole-permit.json`, loaded only after a tap), then the same permit refused for Drew by the on-chain ACL. Honest progress, recorded result only on request and labelled as recorded. See `../docs/part4.md`. |
| **Join** (`#join`) | **Real.** Connect → list check (Merkle leaf vs on-chain root) → choose minimum (5¢–40¢ or "never exit" = encrypted 0) → encrypt in the browser → "this is final" → `join()` → EIP-712 decryption of your own minimum, remaining claim and last payout. A wallet that already joined (`hasEverJoined`) goes straight to its capsule. |
| **Live round** (`#round`) | **Real, no wallet.** Round number, state in words, countdown, price cap, people joined and one sealed capsule per participant. See below. |
| **Fund** (`#fund`, linked from the footer; the top menu keeps 3 tabs) | **Real.** Without a wallet: read-only round state and the next step. With a wallet: only the next valid step. Opening a round is for the fund wallet (`fund()` on chain) only; any wallet can close, publish the price, pay out and prepare the next round. See below. |
| "Request a demo spot" (wallets not on the list) | Shown with the public-data warning. The button is disabled and labelled "next build"; the backend ships in Part 4. |
| "What ExitFair can't hide" | Shown on every screen. The cUSDC observer count is read live: `ExitFair.cUSDC()` → `observerCount()`. If the read fails, the page says so and never shows a number. |

### Replay

- Every number, address, block and tx link comes from `reports/bsc-testnet-step2.json`. `scripts/extract-replay-record.mjs` copies the needed public fields verbatim into `lib/step2-record.json`; `test/replay.test.ts` fails if that copy ever drifts from the report. `lib/replay.ts` builds the steps and rows from it.
- Public facts are read live when the Replay is first shown, through the public RPC fallback (`lib/rpc.ts`): `getRound(1)`, `getRound(2)` and `participantList(0..4)`. If they match the record the page says "Checked live on BSC testnet". If every RPC fails (or the chain differs), the page shows the record labelled **"Saved from chain"** with its block range and tx links, and the replay still plays.
- No wallet is needed. The Replay never asks a wallet for anything (no `eth_requestAccounts`, no popup).
- Display names (made up, display only; `DISPLAY_NAMES` in `lib/replay.ts`): Ava = victim_ada, Ben = victim_ben, Cole = victim_chi, Drew = victim_dee, Emma = victim_eli.
- Wording follows the design; where the design file's sample data differed from the report, the report wins.

### Live round

- Read with no wallet: `currentRoundId()`, `getRound(id)`, `participantCount()`, then `participantList(i)` for the indices not read yet. `participantList` is one append-only list for all rounds, so the page caches the known addresses per contract and each 15 s refresh reads only the new indices (`cached.length .. participantCount-1`); it reads every index again if the count shrinks or the round id goes backwards. No `eth_getLogs`. No encrypted-value getter is ever called and nothing is decrypted.
  (The contract's `participants(roundId)` returns the number of joins in a round, so the address list comes from the public array getter `participantList(i)`.)
- States (`lib/live-round.ts`, from `ExitFair.RoundState` + deadline + winning bucket): **Open** (before the deadline), **Joining closed** (Open, deadline passed), **Finding the price** (Closed), **Paying out** (Settling, "X of Y people processed" from `settleCursor` of `participantCount`), **Finished** (Settled with a price, "Payouts are finished."), **No price this round** (Settled with bucket 0), **Cancelled**.
- Once the price is public: "Round price: X¢. Sales volume is private." Nothing on the page says or hints who exited.
- At most 12 capsules are drawn on a phone (16 on wider screens), then "+N more". The full list of addresses is always shown as text.
- Capsules stand in balanced rows (`capsuleRows` in `lib/live-round.ts`, back row first, rows differ by at most 1, larger rows at the back): 5 = 3+2, 6 = 3+3, 7 = 4+3, 8 = 4+4, 12 = 4+4+4 on a phone and 6+6 on a wider screen. The scene fits the rows to the canvas (`fitRound` in `lib/scene/scene.ts`): rows move forward / apart until no capsule touches another capsule or a price label, then the camera fits capsules, labels and stairs inside the canvas with a margin. It refits on every resize, so a rotated phone gets a clean new arrangement. `data-rows` and `data-settled` (capsules have landed) are on `[data-testid=live-scene]`.
- Refreshes every 15 s while the tab is shown, without blanking or a loading state. If a refresh fails, the last good data stays on screen with its age ("Updated 32 s ago") and a black notice with "Try now".

### Fund

- **Next step** (`nextStep` in `lib/fund.ts`, public fields only): Open before the deadline → wait (deadline in local time with the zone); Open after the deadline → **Close** (with fewer than 5 people it warns that closing cancels the round); Closed → **Publish the price**; Settling → **Pay out** (`settleBatch(10)`, "X of Y people processed"); Settled with `rebuildCursor < participantCount` → **Prepare next round** (`rebuildBatch(8)`); Settled and prepared, Cancelled, or no round yet → the fund opens the next round. State words are the Live round words (Finished, Cancelled, ...).
- **Open a round** (fund wallet only): paste `address, claim in $` lines. Bad addresses (incl. wrong checksum and the zero address), duplicates, zero claims, more than 4 decimals and lines without a comma are refused and the line is named. The screen shows the people count, total claims and root (same tree as `lib/merkle.ts`, leaves in the pasted order). `hasEverJoined` marks who already joined: they carry over and keep the claim they joined with. Their original claim comes from the stored lists (`ROUND_LISTS`) whose root matches that round's on-chain root; a different claim on their line is refused (the published list would show a claim they don't have). If no verified stored list has them, the row says so and nothing is guessed.
- **Publish first**: the app must already store a list for the new round id with the same root (`publishCheck`). Otherwise opening is blocked and the list is offered as `round-<id>-list.ts` (download or copy) to add to `lib/round-leaves.ts`.
- **Settings**: price cap 5¢–40¢ (bucket 1–8), deadline (`datetime-local`, browser local time, at least 10 minutes and at most 7 days away, checked again just before sending, shown with the zone; the picker's `max` is now + 7 days), budget to add in test USDC ($0 allowed, at most 6 decimals). "Money you add can't be withdrawn, even if it isn't used." is shown on the settings and review steps; a budget above $0 needs a tick.
- **Approve** exactly the budget (`approve(ExitFair, amount)`), never unlimited; skipped for $0 or when the allowance is already exactly the budget. An existing different allowance is replaced by the exact amount. "Mint $1,000 test USDC (testnet only)" calls `mint` on the test USDC (`usdc()`). Then the review (round id, people, total claims, root, price cap, deadline, budget) and `openRound`.
- **Publish the price**: `getRound(id).winnerHandle` → Zama SDK `decryption.decryptPublicValues([handle])` (clear value + KMS proof) → `finalizePrice(cleartext, proof)`. There is no price input anywhere.
- **Every transaction**: read the state again; if the step is no longer the next one (someone else did it) the screen moves on with a neutral note and sends nothing; dry run + gas estimate + tBNB check from the connected account; then the wallet signs in the browser. The hash is stored at once under its own key (`exitfair:pending-fund:<contract>`, separate from pending joins), one per browser whatever wallet is connected, so reloads, wallet switches and double clicks can't send twice. The receipt watcher uses the Join rules (`watchPendingTx` in `lib/pending-tx.ts`): a reverted tx whose step was done by someone else is not an error; "dropped" needs two confirming checks.
- **Messages** (`lib/fund-errors.ts`): not the fund wallet, too early (`DeadlineNotReached`), too few people (round cancelled), token paused, contract blocked, not enough tBNB, refused in the wallet, wrong network, RPC down, failed / dropped / unconfirmed tx.
- **Privacy**: only public fields are read (`currentRoundId`, `getRound`, `participantCount`, `fund`, `usdc`, `cUSDC`, `hasEverJoined`, the token's `paused` / `isBlocked`, the fund wallet's USDC balance and allowance). Never `budgetHandle`, `bucketTotal`, `totalBudgetAdded`, or any per-person value. The leftover budget, who exited and how much was sold are never shown or guessed. The public "budget added this round" is shown.

### Round lists by round id

`lib/round-leaves.ts` stores each round's public list under its round id (`ROUND_LISTS`): Rounds 1 and 2 use the 5-leaf list (root `0x4bb0ce85…8f1e`), Round 3 the 6-leaf list, Round 4 the live Join list (`ROUND_LEAVES`, unchanged), Round 5 (prepared, not opened on chain) the 7 Round 4 leaves in the same order plus `0xFc9a6beaB775d1FBA9b6966F9346162ea2C2FbeE` with claim $1,500 (root `0xb1a748fc…6928`). Round 6 (prepared, not opened) stores exactly the Round 5 list (same 8 people, order and claims, same root `0xb1a748fc…6928`), and Round 7 (prepared, not opened) stores exactly the Round 6 list (same 8 people, order and claims, same root `0xb1a748fc…6928`). The Join flow picks its list by the current round id (`joinListFor(round.id)`), so when Round 5 opens it uses the Round 5 list; a round with no stored list shows "list mismatch" and never guesses. `lib/round-lists.ts` rebuilds the root and compares it with that round's on-chain `merkleRoot`. A list that does not match is never presented as verified, and its claims are not shown.

### One scene at a time

Join, Replay and Live round each keep their state across tab switches (hidden + inert off their tab). Only the shown tab's 3D scene draws; the others are paused. Replay and Live round create their scene only once they are first shown.

### Capsule

The capsule moves only on real state. `data-capsule-state` on `[data-testid=capsule]` holds the current state:

| State | When |
|---|---|
| `empty` | Nothing chosen yet. |
| `choosing` | A price is picked locally. The lid is open and the coin shows the pick. |
| `sealed` | Browser encryption has resolved, so the lid closes. |
| `joined` | `hasEverJoined` is true, or our join receipt confirmed. The white band pulses once on the receipt; `data-capsule-pulses` counts the pulses. |
| `open` | EIP-712 user decryption succeeded. |

After an error the state stays where the real data left it.

### 3D scene loading and fallback

- The scene (`lib/scene/scene.ts`, ported from the design's `scene.js`, three@0.180.0 from npm) is imported only in the browser, after mount plus `requestIdleCallback`.
- The pixel ratio is capped at 2, or 1.5 under 600 px.
- The render loop stops while the scene is off-screen or the tab is hidden.
- The scene is fully disposed on unmount.
- With `prefers-reduced-motion` the scene draws static frames only.
- Without WebGL, a static SVG capsule is shown (`data-scene="fallback"`) and the page works the same.

### Errors

Errors are mapped in `lib/errors.ts`, which is pure and unit-tested. Each one shows as a black box with white text and one next action. They cover:
- no wallet (desktop or phone)
- wrong network (switch to 97)
- no test BNB
- not on the list
- already joined
- round not open
- deadline passed
- Zama relayer slow or down
- request refused (4001)
- receipt status 0
- unconfirmed receipt
- public RPC down
- list/root mismatch
- seal bound to another wallet

### Kept from Phase 1 (77b564e)

- Wallet connect (EIP-1193 `window.ethereum`).
- `lib/merkle.ts` and `lib/round-leaves.ts`.
- `@zama-fhe/sdk@3.10.0` browser encryption with the copied worker (`scripts/copy-worker.mjs`, served from `/zama/encrypt.worker.js`).
- The `join()` sequence: simulate → estimate +30% → wallet → receipt.
- EIP-712 user decryption with automatic relayer retries.
- The COOP `same-origin` + COEP `require-corp` headers in `next.config.ts`.

The logic now lives in `lib/chain.ts`, `hooks/useWallet.ts`, `hooks/useRound.ts` and `hooks/useJoinFlow.ts`. The old `?claim=&proof=` query-string override has been removed. Eligibility comes only from `lib/round-leaves.ts`, checked against the on-chain root.

### Wallet safety

- **Session guard** (`lib/session.ts`): every account change or disconnect starts a new session. On a new session the page clears balance, hasEverJoined, decrypted values, errors and the capsule at once. Encrypt, join, decrypt and the account/chain reads drop any result that comes back for an older session.
- **Pending-tx lock** (`lib/pending-tx.ts`): the moment the wallet returns a join hash, `{hash, roundId, wallet, sentAt}` is saved in localStorage under `exitfair:pending-join:<contract>:<roundId>:<wallet>`. While a record exists for the connected wallet, Join stays locked, including after a reload or a wallet switch.
  - The lock is released only by a receipt with status 1 (joined), a receipt with status 0 (reverted), or a confirmed drop. A drop means the account's mined nonce has moved past the tx nonce and there is still no receipt.
  - A timeout or an RPC error shows "Transaction sent, not confirmed yet" with a BscScan link. Polling continues.
  - Defaults: poll every 4 s; show the not-confirmed message after 180 s.
- **Late wallets**: the page also detects a wallet on `ethereum#initialized` (MetaMask mobile), on an EIP-6963 `eip6963:announceProvider`, and on a re-check after 1 s. Listeners are attached once.
- **Phones without a wallet** (mobile user agent or a viewport ≤ 640 px): the page shows "Open in MetaMask" (`https://metamask.app.link/dapp/<host><path><search>`) next to "Copy link".

The Gabarito font is self-hosted through `next/font/google`. It is downloaded at build time, so the page makes no runtime font or CSS request.

| | |
|---|---|
| ExitFair | `0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7` |
| cUSDCMock | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| RPC | `https://bsc-testnet-rpc.publicnode.com` |
| Relayer | `https://relayer.testnet.zama.org` |

## Run

Needs Node ≥ 22.

```bash
cd web
npm ci
npm run dev                      # http://localhost:3000
npm run build && npm run start   # production
```

## Tests

```bash
npm run typecheck
npm test                 # Vitest: Merkle (Rounds 1-4 roots), labels, claim+payout maths, error mapping, pending-tx lock, session guard, replay data vs report, live round states
npm run test:e2e         # Playwright (system Chrome at /usr/bin/google-chrome, or CHROME_PATH)
npm run test:live        # live EIP-712 decryption as victim_fay (no transaction)
```

### Playwright (`npm run test:e2e`)

- By default it builds the app and starts it with `next start` on port 3417. Set `BASE_URL=https://…` to test a deployed preview instead.
- It covers the Join screen at 360×800 and 1280×800: no wallet, wrong network (fake provider on `0x38`, then switch), not on the list (random address), no gas, already joined, and signature refused. These run on MockChain (`joinTestChain` in `e2e/mocks.ts`): a fixed Open Round 4, a fixed deadline, a pinned page clock and the root of the list the app stores for that round id, so they do not depend on the live round.
- It covers the listed flow: choose, a real browser encryption against the live relayer, and the final confirmation. Join is never clicked. The round is mocked; only the Zama SDK's own reads (ACL / verifier contracts) go to the real chain.
- `e2e/live-smoke.spec.ts` is the one read-only live smoke test (real public RPCs, no wallet, no transactions). It passes in any round state and never asserts a round id or state.
- `e2e/live-layout.spec.ts` (MockChain) checks the Live round capsule rows for 5, 6, 7, 8 and 12 people at 390×844 and 1280×800 (row arrangement, no capsule overlap, no capsule over a price label or text, inside the screen with a margin, measured after the capsules land) and a phone rotation (390×844 → 844×390 → back).
- It covers Replay and Live round on the live chain, and `e2e/replay-live.spec.ts` (offline, MockChain) covers: Replay with no wallet and every RPC blocked (all 5 steps play, "Saved from chain"), Replay numbers and tx links against `reports/bsc-testnet-step2.json`, no wallet popup, every Live round state, 0 / 1 / 7 / 30 participants, a failed refresh that keeps old data with its age, no private reads, 320 px width, keyboard use, one scene drawing at a time with Join state kept, and reduced motion.
- Every screen check asserts zero console errors, no horizontal scroll, and interactive elements at least 44 px tall.
- It also checks headers and cross-origin isolation, the observer count with a simulated read failure, a simulated public RPC outage, WebGL disabled (`--disable-webgl --disable-3d-apis`), and reduced motion (no frames drawn while idle).
- `e2e/fund.spec.ts` (offline): every Fund state and message, wrong wallet, bad and duplicate list lines, carry-over claims, root mismatch / missing list blocks opening, a full open with mint + exact approve, $0 budget, reload during approve / open / payout (exactly 1 tx each), 30 people in several payout and prepare batches, someone else finishing a step first (before sending and while ours is pending), public decryption + `finalizePrice`, dropped tx, RPC fallback, 320 px, keyboard and reduced motion. `e2e/fund-sim.ts` simulates the contract rules the screen depends on; `e2e/fund-helpers.ts` (`fundChain(preset)`, `openFund`) sets up any round state for tests and screenshots.
- `e2e/wallet-safety.spec.ts` runs fully offline. `e2e/mocks.ts` provides a mocked RPC chain, a mock wallet that can switch accounts and hold a send, and an FHE stand-in. It covers:
  - switching wallets during decrypt and during join, including a hash that comes back late;
  - a receipt timeout and an RPC failure after sending;
  - a reload while a tx is pending;
  - late wallets (`ethereum#initialized` and EIP-6963);
  - a phone with no wallet;
  - a reverted join.
- The FHE stand-in is compiled in only when the build sets `NEXT_PUBLIC_EXITFAIR_E2E=1` (`lib/e2e.ts`). `playwright.config.ts` sets it for its own build. Normal and Vercel builds do not contain it. These tests are skipped when `BASE_URL` is set.
- No browser is downloaded. Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` when installing.

### Live decryption (`npm run test:live`, `e2e/live-decrypt.mjs`)

- The script reads `/workspace/exitfair-wallets/victim_fay.json` inside the Node process only. The key never reaches the page, the console or any file.
- The injected EIP-1193 provider signs only `eth_signTypedData_v4`. It refuses `eth_sendTransaction`, `eth_sendRawTransaction`, `personal_sign` and `eth_sign`.
- The script checks that:
  - the page goes straight to fay's already-joined capsule;
  - the capsule is not `open` before decryption;
  - after decryption, minBucket is 3 and remainingClaim is 15000000, and the last payout is shown;
  - the capsule became `open` only once the decrypted values were on screen.
- It writes `../reports/step3-part1-live-decrypt.{png,json}`.
- It starts `next start` on port 3418 from the existing build, unless `BASE_URL` is set.

CI (`.github/workflows/test.yml`, job `web`) runs `npm ci`, `npm run typecheck`, `npm test` and `npm run build`.
