# ExitFair

Hack victims privately sell their recovery claims to a recovery fund at one fair, shared price. Each victim's lowest
price stays encrypted with Zama FHE, so nobody, not even the fund, can see it.

I'm building this solo for the Zama "Confidential Onchain Finance" track of the BNB Privacy Hackathon. It runs on
BSC testnet (chain 97). It is not audited and not on mainnet.

<img src="docs/img/cole-opened-payout.png" width="320" alt="Cole's opened payout on the ExitFair home page, Round 6 stored encrypted on BSC testnet: Received in Round 6 $1,200, Claim left $0, Lowest price 40¢, labelled Decrypted live by Zama just now">

[Watch the demo video (2:43)](https://youtu.be/o35MdFvRDEw)

[Read the article on X](https://x.com/0xTemp3st/status/2138741241944613175)

## Try it in 60 seconds, no wallet

1. Open **[exitfair.vercel.app](https://exitfair.vercel.app/)** and tap **"Open a real payout"**.
2. Tap **"Open Cole's payout"**. Zama decrypts Cole's real Round 6 payout live: **$1,200 received, $0 claim left,
   40¢ lowest price**. On production it took 7.0 s at 390px phone width in desktop Chrome, 6.0 s at 320px and 6.0
   s on desktop ([390](reports/v0.6.0-prod-live-390.json), [320](reports/v0.6.0-prod-live-320.json),
   [1280](reports/v0.6.0-prod-live-1280.json), 31 Dec 2026, no wallet). Also checked by hand on an iPhone in
   Safari and MetaMask, 31 Dec 2026.
3. Tap **"Now try Drew's"**. The same permit is refused by the access list on BSC testnet in 0.32 s
   ([report](reports/v0.6.0-prod-live-390.json)).

Cole and Drew are test wallets with made-up names. The demo permit is public on purpose; it opens only Cole's ExitFair
values, can't move money and ends 1 Mar 2027 ([docs/part4.md](docs/part4.md#the-demo-permit-public-on-purpose)).

## The problem

After a hack, victims hold claims that may pay out years later. A fund will pay cash now, at a discount. But if the
buyer can see your lowest price, they offer you exactly that. Victims can end up with the least they would accept.

## How a round works

1. **Open.** The fund publishes the victim list (a Merkle root) and a price cap, and locks a budget in the contract.
2. **Join.** Each victim encrypts their lowest price in the browser (5¢ to 40¢ per $1, or "never") and joins.
3. **Close.** After the deadline, the contract finds the highest price the budget can pay for everyone willing at that
   price. It works only on encrypted totals.
4. **Publish.** Zama decrypts only that one price. Anyone can post it with its proof.
5. **Pay.** Every wallet that isn't blocked by the token gets the same kind of encrypted transfer: the payout if they
   exited, an encrypted 0 if not. So the transfers alone don't show who exited.

```
victims ──encrypted lowest price──▶ ExitFair (BSC testnet)
                                       │ encrypted bucket totals
fund ──budget + victim list──────────▶ │ closeRound → one encrypted price
                                       ▼
                     Zama decrypts only the price ──▶ public round price
                                       ▼
                 settleBatch: encrypted payout (or 0) to every participant
```

## What is encrypted, what is public

| Value | Public? | Who can decrypt |
|---|---|---|
| Victim list, claim sizes, who joined | Public | Everyone |
| Price cap, deadline, budget added, round price | Public | Everyone |
| A victim's lowest price | Encrypted | That victim only |
| A victim's payout and claim left | Encrypted | That victim only (and token observers, see [PRIVACY](docs/PRIVACY.md)) |
| Bucket totals, leftover budget | Encrypted | Nobody: the contract only |

Details: [docs/PRIVACY.md](docs/PRIVACY.md) and [docs/CONTRACT.md](docs/CONTRACT.md#who-can-see-what).

## Proof

- **Contract:** [`0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7`](https://testnet.bscscan.com/address/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7),
  [verified source on Sourcify](https://repo.sourcify.dev/97/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7) (exact match).
- **6 finished rounds** on BSC testnet. Round prices: 20¢, 35¢, 10¢, 10¢, 15¢, 40¢. Every transaction:
  [docs/JUDGING.md](docs/JUDGING.md#every-round-on-bsc-testnet), raw events in
  [reports/docs-round-events.json](reports/docs-round-events.json).
- **Round 6** (8 people, $1,200 budget, price 40¢):
  [open](https://testnet.bscscan.com/tx/0x7858b92559749f3f154f294aec2d65c032cd72dd8a444a47d8d32f713d0bd817),
  [close](https://testnet.bscscan.com/tx/0x0a74a7596c3c2ed379c2d22af1ee533eed1f7a9158a6d35893d309308bc3eeef),
  [publish price](https://testnet.bscscan.com/tx/0xea806ca9493321b1ffd6a3d7d4f5bdc50c948ae5d65cf1327b407f9dd5ce6ec6),
  [pay 8 people](https://testnet.bscscan.com/tx/0xeeca709e2c0eddea758d3bcd89e934414e35a6b68e53a5d876595d035db25b53),
  [prepare Round 7](https://testnet.bscscan.com/tx/0x9704048f8905a78833b48d9b13062a7b845862b726ec520d799e9d2ec68b676d).
- **Tests** (run 31 Dec 2026 on `551d186` (v0.6.1)): Foundry 94 passed ([report](reports/v0.6.1-forge-test.txt)),
  Vitest 255 passed ([report](reports/v0.6.1-vitest.txt)), Playwright 244 passed, 0 failed, 2 skipped
  ([report](reports/v0.6.1-playwright.txt)).

## Limits, stated honestly

- **Not audited, testnet only.** Test tokens, test wallets.
- **Leftover budget is locked.** There is no withdrawal path today. Planned fix: [docs/MAINNET.md](docs/MAINNET.md).
- **Joining is public.** Who joined and their claim size are visible. Only the price, whether you exited and what you
  were paid are encrypted.
- **Small rounds leak clues.** The public price, claim sizes and budget can narrow down choices. The 5-person minimum
  helps but does not remove this.
- **Token observers.** The test cUSDC token can have observers who see every transfer amount. Today there are 0
  ([reading](reports/live-cusdc-readings.txt)).
- **The fund writes the victim list.** A dishonest fund could add fake victims. Checking it is Planned.
- **One fund key, manual round closing, at most 12 people per payout transaction** (HCU limit,
  [docs/COSTS.md](docs/COSTS.md)). Planned changes:
  [docs/MAINNET.md](docs/MAINNET.md).

## More

| File | What |
|---|---|
| [docs/JUDGING.md](docs/JUDGING.md) | The five Zama criteria with proof links, every round's price and transactions |
| [docs/PRIVACY.md](docs/PRIVACY.md) | What each person can see, and the demo permit |
| [docs/MAINNET.md](docs/MAINNET.md) | What is ready, and what must change first (Planned) |
| [docs/DEMO.md](docs/DEMO.md) | Run the app and tests from a clean copy |
| [docs/CONTRACT.md](docs/CONTRACT.md) | Contract functions, rules, ACL table, trust model, history |
| [docs/COSTS.md](docs/COSTS.md) | Measured gas and HCU |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Build, dependencies, deploy, BSC testnet addresses |
| [docs/part4.md](docs/part4.md) | The no-wallet payout demo |
| [web/README.md](web/README.md) | The web app's screens |

## License

MIT
