# Step 3 Part 1 - Round 4 live join proof (victim_gus)

Date: 2026-12-26 (WAT, UTC+1). Branch step3-ui. Base commit 7e34849. src/ExitFair.sol unchanged. main untouched.
None of the four post-Round-4 pre-merge fixes were applied.

## Round 3 close, settle, rebuild (fund wallet 0xf653f189B94F1751C8FcB0BC9a656A32f9557326)

| step | tx | status | gas | block |
|---|---|---|---|---|
| closeRound() | 0x79249539bffb771a0920ae0ad59e18412088655eeb66bfd24cad48598f3b44e1 | 1 | 729158 | 150644065 |
| finalizePrice(2, proof) | 0x37705cdf860f471a7fdec123185a41b056e40345f910137f40f6c4ecfdcb7358 | 1 | 374461 | 150644095 |
| settleBatch(10) | 0x0526f07397e6444eca247fa2e34a1ab085f4fa34f221546ef43267acc022b670 | 1 | 3698160 | 150644105 |
| rebuildBatch(8) | 0x0263958ddf9fe586d8c3b6ea3fe4daa0b70555a20b856a13f6a6b2224c8412ee | 1 | 4399066 | 150644115 |

- Public decryption of the Round 3 winner handle (sdk.decryption.decryptPublicValues) gave winning bucket 2 (10 cents), in 9.2 s.
- After closeRound: Round 3 Closed. After finalizePrice: Settling. After settleBatch(10): Settled, settleCursor 6. After rebuildBatch(8): rebuildCursor 6 of 6 participants.

## victim_gus

- Public address: 0x1C4282bf1A0937d8253f1Dbe25331fbbE2644B19 (testnet-only wallet, stored outside the repo).
- Funding: 0.02 tBNB from the fund wallet, tx 0x523fe356644c2d65bc6fdb73f2f814dac34ec01bb22025b34991e1c364603973, status 1, block 150644135. Sent before Round 4 was opened.

## Round 4

- 7-leaf list in tree order: ada 20,000,000; ben 10,000,000; chi 30,000,000; dee 20,000,000; eli 10,000,000; fay 15,000,000; gus 15,000,000 (claim units of $0.0001).
- Merkle scheme: OpenZeppelin-compatible double-hashed leaves, sorted-pair hashing, odd last node promoted. The same code recomputed the Round 3 root 0x8b306696158ae4b371e325ece89119efb1bf8a10bf075676858398f2b03be52c (match), and every Round 4 proof verified.
- openRound(root, 8, now + 7200, 0): tx 0x07db2e569c4c52592d76ebd1268a8a3de85e27cb36f76d1c35991233e976ea03, status 1, gas 83697, block 150644160.
- Root: 0xa8a9bd473e42bcba72559e7a72c860c3bfc8af7d7dfdaaf149cdd15e6f6cc7f0. On-chain merkleRoot of Round 4 matches.
- Deadline: 1798258038 = 2026-12-26 04:07:18 UTC = 05:07:18 WAT.
- After openRound: currentRoundId 4, Round 4 Open.

## Deployment

- Commit 9459da3 on step3-ui updates only web/lib/round-leaves.ts (Round 4 7-leaf public list, ROUND_LEAVES_ROUND_ID = 4).
- Vercel's Git webhook did not start a build within about 2 minutes, so the preview was created through the Vercel connector for step3-ui at 9459da3, without a target (preview, target null).
- Preview: https://exitfair-1lzkgdlsx-temp3st.vercel.app/?_vercel_share=SnBBGBPO48m5rM2wqzWu42awYXNIdTvB
- HTTP 200. cross-origin-opener-policy: same-origin. cross-origin-embedder-policy: require-corp. crossOriginIsolated true in headless Chrome.
- The deployed JS bundle contains the victim_gus address, and the page showed "Round 4 - Open" and "On the Round 4 list" for victim_gus.

## Live browser join (headless Google Chrome, injected window.ethereum backed by victim_gus; key stays in Node)

- Before: hasEverJoined(victim_gus) false. Page: Round 4 / Open.
- Connected victim_gus: "BSC testnet", "You have a spot in Round 4".
- Chose minimum bucket 3 (15 cents). Capsule state: choosing.
- Sealed in this browser in 8.9 s. Capsule state after encryption: sealed (closed).
- Ticked the final checkbox and clicked Join Round 4.
- join() tx: 0x88a95277f97f3a9a46bad7b7403247855f0860b04fe8c23e0ad87c510f447dbe
  https://testnet.bscscan.com/tx/0x88a95277f97f3a9a46bad7b7403247855f0860b04fe8c23e0ad87c510f447dbe
  status 1, gasUsed 1299515, block 150644829, chain 97, from victim_gus, to ExitFair, nonce 0.
- Page showed "You're in Round 4", "Joined in block 150644829". Capsule state joined. White band pulse counter went from 0 to 1 on confirmation.
- Tabs: no tab or nav switch between choosing the price and "You're in Round 4". No hash change was recorded, only one browser page was open, and the nav links (Replay / Join / Live round) were not clicked.

## Reload with victim_gus still connected

- The injected provider kept the authorization in Node, so eth_accounts returned victim_gus after reload (silent reconnect, no Connect click). The wallet address showed 65 ms after reload.
- "BSC testnet" shown: yes. Heading: "This wallet has already joined". Round 4 / Open.
- "Open my capsule": NOT enabled immediately. In the proof run, the button was present and disabled 70 ms after reload; it was enabled once the encryption/decryption SDK reported ready. A separate read-only reload timing check (no transaction) measured: button appeared at 1377 ms after reload, disabled, SDK loading; button enabled at 2113 ms, the same moment the SDK became ready. The button is disabled while sdkStatus !== "ready" (JoinPanel).
- Capsule before decrypt after reload: joined (not open).

## Post-reload decrypt in the browser

- Clicked "Open my capsule". Decryption took 4.9 s, no retries.
- minBucket: 3 (shown as 15 cents)
- remainingClaim: 15000000 (shown as $1,500)
- lastPayout: empty / "None yet" (no payout yet; victim_gus joined in Round 4 and Round 4 is still Open)
- Capsule history after reload: joined -> open (with decrypted values shown). The capsule opened only after decryption.
- After: hasEverJoined(victim_gus) true, participantCount 7, Round 4 joins 1.

## Screenshot

reports/step3-part1-round4-join.png: the page after reload and decrypt, capsule open showing 15 cents, values 15 cents / $1,500 / None yet.

## Checks

- Page and console key-leak check (compared in memory): no private key found.
- Console errors: 2 resource loads blocked by COEP (NotSameOriginAfterDefaultedToSameOriginByCoep); the flow completed.

## CI

- GitHub Actions CI for 9459da3 failed: the Web app job failed in Unit tests (Vitest). test/merkle.test.ts still asserts the Round 3 list (ROUND_LEAVES_ROUND_ID 3n, 6 leaves, Round 3 root). 3 of 92 unit tests failed. The Foundry job passed. The task limited the change to web/lib/round-leaves.ts, so the test file was not updated.
