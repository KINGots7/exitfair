# ExitFair for judges

[Watch the demo video (2:43)](https://youtu.be/o35MdFvRDEw)

The five Zama criteria, in order. Each has a short answer and links to proof. Everything is on BSC testnet (chain 97).
ExitFair is not audited and not on mainnet.

Contract: [`0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7`](https://testnet.bscscan.com/address/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7),
[verified source](https://repo.sourcify.dev/97/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7) (Sourcify, exact match).
Live app: https://exitfair.vercel.app/

## 1. Use case

After a hack, victims wait months or years for a recovery. A recovery fund will pay cash now at a discount. If the
buyer can see a victim's lowest price, they have no reason to offer more. ExitFair runs a sealed, uniform-price round:
each victim's lowest price is encrypted, and everyone who exits is paid the same round price.

- How a round works: [README](../README.md#how-a-round-works)
- The price rule (8 buckets, 5¢ each, highest affordable bucket wins): [CONTRACT.md](CONTRACT.md#design)
- Six rounds, five different prices: [table below](#every-round-on-bsc-testnet)

## 2. Confidentiality design

Only one value is ever made public: the round price. Lowest prices, payouts, claims left, bucket totals and the leftover
budget stay encrypted. A bad input (0 or above 8) becomes "never exit" without a revert, so a failed join leaks nothing.
Every wallet that isn't blocked by the token gets the same kind of transfer, so the transfers alone don't show who
exited.

- Who can decrypt what (ACL table): [CONTRACT.md](CONTRACT.md#who-can-see-what)
- What each person can see, and what small rounds give away: [PRIVACY.md](PRIVACY.md)
- Drew's payout refused by the on-chain ACL, live on production: [reports/v0.6.0-prod-live-390.json](../reports/v0.6.0-prod-live-390.json)
- The ACL rules are enforced in Foundry tests (94 passed): [reports/v0.6.1-forge-test.txt](../reports/v0.6.1-forge-test.txt)

## 3. Functionality

The full lifecycle works on BSC testnet: open, encrypted join, close (encrypted price search), public decryption of the
price with a KMS proof, encrypted payouts, and carrying every encrypted choice into the next round.

- Six finished rounds, every transaction: [table below](#every-round-on-bsc-testnet)
- Round 1 and 2 scripted run, 57 of 57 assertions passed: [reports/bsc-testnet-step2.md](../reports/bsc-testnet-step2.md#assertions-5757-passed)
- Real gas per step: [COSTS.md](COSTS.md#real-gas-on-bsc-testnet)
- Tests run 31 Dec 2026 on `551d186` (v0.6.1): Foundry 94 passed ([report](../reports/v0.6.1-forge-test.txt)), Vitest
  255 passed ([report](../reports/v0.6.1-vitest.txt)), Playwright 244 passed, 0 failed, 2 skipped
  ([report](../reports/v0.6.1-playwright.txt))

## 4. User experience

A judge can see real decryption in 60 seconds without a wallet. Victims join in a few taps: the browser encrypts the
lowest price. The fund screen shows only the next valid step. Slow or failed network calls say what failed and never
show a saved result as live.

- No-wallet demo: Cole's payout opened live in 7.0 s at 390px phone width in desktop Chrome, 6.0 s at 320px and 6.0 s
  on desktop; Drew refused in 0.32 s ([390](../reports/v0.6.0-prod-live-390.json),
  [320](../reports/v0.6.0-prod-live-320.json), [1280](../reports/v0.6.0-prod-live-1280.json)). Also checked by hand on
  an iPhone in Safari and MetaMask, 31 Dec 2026.
- The demo and its rules: [part4.md](part4.md)
- Screens (Replay, Join, Live round, Fund): [web/README.md](../web/README.md)
- Run it yourself: [DEMO.md](DEMO.md)

## 5. Mainnet readiness

The contract logic is complete and measured on testnet. Several things must change before mainnet. All of them are
Planned, not built.

- What is ready and what must change: [MAINNET.md](MAINNET.md)
- Gas and HCU limits, safe batch sizes: [COSTS.md](COSTS.md)
- Token trust model (observers, pause, denylist): [CONTRACT.md](CONTRACT.md#trust--disclosure)

## Every round on BSC testnet

Price = winning bucket × 5¢ per $1 of claim. Budgets are in test USDC. "New joins" are the `join()` transactions in that
round; earlier joiners carry over automatically. The "settle" link is the `settleBatch` that finished the round
(`RoundSettled`), and "rebuild" is the `rebuildBatch` that prepared the next round. Source: `RoundOpened`, `Joined`,
`RoundClosed`, `PriceFinalized`, `RoundSettled` and `RebuildProgress` events read from the contract by RPC on 31 Dec 2026,
blocks 150,590,977 to 151,661,250 ([reports/docs-round-events.json](../reports/docs-round-events.json)).

| Round | Budget added | Price (bucket × 5¢) | Open | New joins | Close | Publish price | Pay out | Prepare next |
|---|---|---|---|---|---|---|---|---|
| 1 | $700 | bucket 4 = **20¢** | [open](https://testnet.bscscan.com/tx/0x35ef30d613516e141005b70f4dc6c4aaaeb6e4e2101745b8e4e9bbebe2ebfab7) | [1](https://testnet.bscscan.com/tx/0x61e9bc3c2d36c1c66af1ac9a1d35a9dc1f981f65b15ee635bbb5ef8dc22cb957), [2](https://testnet.bscscan.com/tx/0x1a87f50ada5cd5ccb05abd9aebfedf9d48d1a92ac6eac8481352a6871fa3cbac), [3](https://testnet.bscscan.com/tx/0x98e7cca079e0ed193e90ac27019f1df7ca9691ffc67d8ed5f02e2d43ae956b00), [4](https://testnet.bscscan.com/tx/0x7bcfb006c197b70d43fc5c337ca6f97aaeb3d208d3b970d39f125714ec7f3abe), [5](https://testnet.bscscan.com/tx/0xbb58b847f2f8254667f2873a9323277a0f8566d4ea9a434d9a09718c7f05bd58) | [close](https://testnet.bscscan.com/tx/0x2e1845b02b0c019b55643a8bce91c67ec746c6f6b3c33a0f83a95fdcde9484f8) | [finalize](https://testnet.bscscan.com/tx/0xffbcfef082ee5bdfb9ecc8bfbeb44f1aa525728e851d1d25fc75d5a7c453a5ee) | [settle](https://testnet.bscscan.com/tx/0x312c50051167e8de8cf7a626ffa99a2e80fe5ac40c7b9db597e2fcd1a00f7796) | [rebuild](https://testnet.bscscan.com/tx/0xd4fcf70e8042af5b4d64193b94a1217ea2eedbcecc6556adc97d771db0271f57) |
| 2 | $300 | bucket 7 = **35¢** | [open](https://testnet.bscscan.com/tx/0x3929bc2aa504b4089e02e334edb24aabe751f3e420c334022fc433544b9dac0b) | none | [close](https://testnet.bscscan.com/tx/0x693ea045fb05eff752cd36b7ff0601efcc1a40ff586a0d7d2cbb6540850104da) | [finalize](https://testnet.bscscan.com/tx/0x5f06d6c075bdf3526ed900360daa4493d5375264c287df6fec76683fac28eecd) | [settle](https://testnet.bscscan.com/tx/0x77346ae649376c5d174571ccb414a403407d5de24f77e42d5749125f5e155d8c) | [rebuild](https://testnet.bscscan.com/tx/0xb811a9a93d0d99ffb26458f69ff851c65eb216241a628593ec1494637b60d56e) |
| 3 | $0 | bucket 2 = **10¢** | [open](https://testnet.bscscan.com/tx/0xe697f599731b50c871a4c896230fe911cd6d4fb4fe1562c0c1faaabb526b81c3) | [1](https://testnet.bscscan.com/tx/0xc5ed6c914ebc88e2eeb132620a6b0b9e6109fdb26bf1648a3bfde4a2867b0823) | [close](https://testnet.bscscan.com/tx/0x79249539bffb771a0920ae0ad59e18412088655eeb66bfd24cad48598f3b44e1) | [finalize](https://testnet.bscscan.com/tx/0x37705cdf860f471a7fdec123185a41b056e40345f910137f40f6c4ecfdcb7358) | [settle](https://testnet.bscscan.com/tx/0x0526f07397e6444eca247fa2e34a1ab085f4fa34f221546ef43267acc022b670) | [rebuild](https://testnet.bscscan.com/tx/0x0263958ddf9fe586d8c3b6ea3fe4daa0b70555a20b856a13f6a6b2224c8412ee) |
| 4 | $0 | bucket 2 = **10¢** | [open](https://testnet.bscscan.com/tx/0x07db2e569c4c52592d76ebd1268a8a3de85e27cb36f76d1c35991233e976ea03) | [1](https://testnet.bscscan.com/tx/0x88a95277f97f3a9a46bad7b7403247855f0860b04fe8c23e0ad87c510f447dbe) | [close](https://testnet.bscscan.com/tx/0x75a634307caa389b49c4bdf01d17de8b02801e860282e646574e12448499b9ee) | [finalize](https://testnet.bscscan.com/tx/0x6daf6bc69422b5db6370505083f79d29e9f767ac524986f2e27a3e35ea85fbe0) | [settle](https://testnet.bscscan.com/tx/0x68691b8b36acb924f4525fda08c54643ecc1cf2a64661b19ae5df609f7a03e81) | [rebuild](https://testnet.bscscan.com/tx/0xcfc9392885a921671fe0492805765075e59061ae47365f56dc803f31c35c89d6) |
| 5 | $700 | bucket 3 = **15¢** | [open](https://testnet.bscscan.com/tx/0x08942d8724175a5276722fcce116f37bd88f68a2e1d82c6279b2b0c2e3b7f60b) | [1](https://testnet.bscscan.com/tx/0xdeaeb9ee704712fa688e32d0422426dee4aaa57164eb15cf6bf1a80e985cba9a) | [close](https://testnet.bscscan.com/tx/0x51e738d3098ee73d32ca26b4b72e792eba88a77c3e0d24d0c86a4d2bdabacafa) | [finalize](https://testnet.bscscan.com/tx/0x431b5e5cbb8475787e94ea66b50e5ccf21721f2ccbac162d11899d7d32722f54) | [settle](https://testnet.bscscan.com/tx/0x81258c5a89d7975bd489a29ba03e8b562b89bf8dcf66e4d722ba058aac7439a4) | [rebuild](https://testnet.bscscan.com/tx/0x679dc6eb5d7f3bbf8268c6e2e3ac27deb4f5a674bc886346c1343df7014cfb0e) |
| 6 | $1,200 | bucket 8 = **40¢** | [open](https://testnet.bscscan.com/tx/0x7858b92559749f3f154f294aec2d65c032cd72dd8a444a47d8d32f713d0bd817) | none | [close](https://testnet.bscscan.com/tx/0x0a74a7596c3c2ed379c2d22af1ee533eed1f7a9158a6d35893d309308bc3eeef) | [finalize](https://testnet.bscscan.com/tx/0xea806ca9493321b1ffd6a3d7d4f5bdc50c948ae5d65cf1327b407f9dd5ce6ec6) | [settle](https://testnet.bscscan.com/tx/0xeeca709e2c0eddea758d3bcd89e934414e35a6b68e53a5d876595d035db25b53) | [rebuild](https://testnet.bscscan.com/tx/0x9704048f8905a78833b48d9b13062a7b845862b726ec520d799e9d2ec68b676d) |

Participants by round (every past participant is settled again each round: a payout or an encrypted 0): 5, 5, 6, 7, 8, 8. Total budget added: $2,900
(`totalBudgetAdded()` = 2,900,000,000 in $0.000001 units).

Rounds 3 and 4 added no new budget. They tested new people joining, using the budget left from earlier rounds. A
round price is the highest price the budget could cover. It does not mean anyone exited at that price.

More detail per round: Rounds 1 and 2 in [reports/bsc-testnet-step2.md](../reports/bsc-testnet-step2.md), the Round 4
join from the web app in [reports/step3-part1-round4-join.md](../reports/step3-part1-round4-join.md), Round 6 gas in
[COSTS.md](COSTS.md#real-gas-on-bsc-testnet).
