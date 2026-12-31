# Run ExitFair from a clean copy

I tested these steps on 31 Dec 2026 on a fresh clone of the `docs` branch at `5774185` from
https://github.com/KINGots7/exitfair. Node 24.24.0 and npm 11.21.2, plus [Foundry](https://getfoundry.sh) forge 1.11.0.

The quickest demo needs nothing installed: open https://exitfair.vercel.app/, tap "Open a real payout", then "Open
Cole's payout" and "Now try Drew's" ([README](../README.md#try-it-in-60-seconds-no-wallet)).

## Steps

```sh
git clone https://github.com/KINGots7/exitfair.git
cd exitfair
git submodule update --init --recursive   # lib/ (forge deps)
forge soldeer install                     # dependencies/@fhevm-solidity-0.14.9
forge build
forge test                                # contract tests

cd web
npm ci
npm run typecheck                         # tsc --noEmit
npx vitest run                            # unit tests
npm run build                             # Next.js production build
npm run dev                               # http://localhost:3000
```

Make sure the Foundry `forge` is first on `PATH`. On my machine another program named `forge` came first, and
`forge test` failed with "'test' is not a Forge command" until I put `~/.foundry/bin` first.

The app needs no `.env`, no server key and no API key. It reads BSC testnet through public RPCs.

## What I ran and what happened

Fresh clone from GitHub, into a new folder:

```sh
git clone --branch docs --recurse-submodules https://github.com/KINGots7/exitfair.git
```

HEAD was `5774185eddae10a7c2e73a2c31df9cb9d78a2515` on branch `docs`. The clone checked out all 5 submodules in `lib/`.

| Step | Result |
|---|---|
| `forge soldeer install` | exit 0 |
| `forge build` | exit 0 |
| `forge test` | 94 passed, 0 failed, 0 skipped (5 suites) |
| `npm ci` (in `web/`) | exit 0 (npm prints its usual audit notice) |
| `npx tsc --noEmit` | exit 0 |
| `npx vitest run` | 19 files, 241 passed |
| `npm run build` | exit 0 |
| `npx next start -p 3471` | HTTP 200, page title "ExitFair", "Open a real payout" button present |

In headless Chrome the page loaded with 0 console errors. Tapping "Open a real payout" showed the "Open Cole's payout"
button. No wallet, no transaction.

The same counts in the working copy: [reports/docs-forge-test.txt](../reports/docs-forge-test.txt),
[reports/docs-vitest.txt](../reports/docs-vitest.txt).

I did not rerun Playwright on the fresh clone.

## Browser tests (Playwright)

Not rerun for this docs commit. The full run at `a1013dd` (1 worker, 22.6 min): 230 passed, 0 failed, 2 skipped (the
two protected-preview tests on WebKit) ([reports/v0.6.0-playwright.txt](../reports/v0.6.0-playwright.txt)).

To run it:

```sh
cd web
npx playwright install chromium webkit
npx playwright test --workers=1      # full suite, about 23 minutes
npx playwright test e2e/payout-demo.spec.ts --workers=1   # just the no-wallet demo
```

The e2e build replaces Zama with a build-gated stand-in (`web/lib/e2e.ts`), so these tests send no transactions.

## Live checks (real Zama, no transaction)

```sh
cd web
BASE_URL=https://exitfair.vercel.app/ node e2e/live-payout.mjs
```

It opens Cole's payout and tries Drew's in a clean Chrome with a fake wallet that records every call, and writes
`reports/part4-step1-live.json`. The production runs on 31 Dec 2026 are in
[reports/v0.6.0-prod-live-390.json](../reports/v0.6.0-prod-live-390.json),
[-320](../reports/v0.6.0-prod-live-320.json) and [-1280](../reports/v0.6.0-prod-live-1280.json).

## Contract deploy

See [DEPLOY.md](DEPLOY.md). It needs a funded testnet key in a local, git-ignored `.env`.
