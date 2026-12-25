# ExitFair Step 2 - BSC Testnet (97) live run

Generated 2026-12-25T19:47:22.163Z by `scripts/live-join/live-step2.mjs`. Raw data: `reports/bsc-testnet-step2.json`.

- ExitFair: `0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7` (deploy tx `0xf39738468223ddfcd8b8d6d6611ee92050012c84a7fc26ded9848f971979cf4e`)
- Source verified on Sourcify (exact_match, creation + runtime): https://repo.sourcify.dev/97/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7 (job 77accc96-7dd1-4e0d-a628-60767b4b5d5d)
- Note: Eli's leaf is the odd 5th leaf, promoted up the OpenZeppelin-style tree, so his proof has 1 sibling; the other 4 proofs have 3.
- Note: in each settle tx the first participant's log segment also carries the batch's shared encrypted-zero (`FHE.asEuint64(0)`) log, so its tail is compared.
- cUSDCMock: `0xbD875FBC6048461f703691793049Da082CeF9e78`, USDCMock: `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`, fund: `0xf653f189B94F1751C8FcB0BC9a656A32f9557326`
- Merkle root (5 leaves): `0x4bb0ce85a650aeeebbd33807e1dd9193670f7828d92af91f8c630b9318778f1e`

## Joins

| victim | address | min bucket | proof siblings | tx | gas |
|---|---|---|---|---|---|
| victim_ada | `0xA759141898789Ff43fb73937beA9356b9F60f62D` | 2 | 3 | `0x61e9bc3c2d36c1c66af1ac9a1d35a9dc1f981f65b15ee635bbb5ef8dc22cb957` | 1320526 |
| victim_ben | `0xB5540eEDe7eFcb05D1f3b2E32C09b3F041391ddB` | 4 | 3 | `0x1a87f50ada5cd5ccb05abd9aebfedf9d48d1a92ac6eac8481352a6871fa3cbac` | 1300292 |
| victim_chi | `0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4` | 8 | 3 | `0x98e7cca079e0ed193e90ac27019f1df7ca9691ffc67d8ed5f02e2d43ae956b00` | 1300328 |
| victim_dee | `0x659fdD4Ab2a1d7121c71a0E0BC7F040bA81DCddE` | encrypted 0 (never exit) | 3 | `0x7bcfb006c197b70d43fc5c337ca6f97aaeb3d208d3b970d39f125714ec7f3abe` | 1300306 |
| victim_eli | `0x0a5AD7269A07f338398f4f18cB644F37c3D2bE9C` | 6 | 1 | `0xbb58b847f2f8254667f2873a9323277a0f8566d4ea9a434d9a09718c7f05bd58` | 1298694 |

## Round 1 (round id 1)

- openRound: added budget 700000000 USDC base units, tx `0x35ef30d613516e141005b70f4dc6c4aaaeb6e4e2101745b8e4e9bbebe2ebfab7`
- closeRound tx `0x2e1845b02b0c019b55643a8bce91c67ec746c6f6b3c33a0f83a95fdcde9484f8`; finalizePrice tx `0xffbcfef082ee5bdfb9ecc8bfbeb44f1aa525728e851d1d25fc75d5a7c453a5ee` (public decrypt 11236 ms)
- **Round price: 20c. Sales volume is private.**
- settleBatch(10) tx `0x312c50051167e8de8cf7a626ffa99a2e80fe5ac40c7b9db597e2fcd1a00f7796` gas 3282920; token controls {"paused":false,"exitFairBlocked":false,"victimsBlocked":{"victim_ada":false,"victim_ben":false,"victim_chi":false,"victim_dee":false,"victim_eli":false}}
- rebuildBatch(8) tx `0xd4fcf70e8042af5b4d64193b94a1217ea2eedbcecc6556adc97d771db0271f57` gas 3717433

| victim | lastPayout (user-decrypted by the victim) |
|---|---|
| victim_ada | 400000000 |
| victim_ben | 200000000 |
| victim_chi | 0 |
| victim_dee | 0 |
| victim_eli | 0 |

## Round 2 (round id 2)

- openRound: added budget 300000000 USDC base units, tx `0x3929bc2aa504b4089e02e334edb24aabe751f3e420c334022fc433544b9dac0b`
- closeRound tx `0x693ea045fb05eff752cd36b7ff0601efcc1a40ff586a0d7d2cbb6540850104da`; finalizePrice tx `0x5f06d6c075bdf3526ed900360daa4493d5375264c287df6fec76683fac28eecd` (public decrypt 9049 ms)
- **Round price: 35c. Sales volume is private.**
- settleBatch(10) tx `0x77346ae649376c5d174571ccb414a403407d5de24f77e42d5749125f5e155d8c` gas 3070415; token controls {"paused":false,"exitFairBlocked":false,"victimsBlocked":{"victim_ada":false,"victim_ben":false,"victim_chi":false,"victim_dee":false,"victim_eli":false}}

| victim | lastPayout (user-decrypted by the victim) |
|---|---|
| victim_ada | 0 |
| victim_ben | 0 |
| victim_chi | 0 |
| victim_dee | 0 |
| victim_eli | 350000000 |

Ada exited in Round 1 and received an encrypted 0 in Round 2: lastPayout decrypts to **0**.

## Settle receipt logs: exiter vs holder

Each settle receipt is sliced at `ParticipantSettled` boundaries (the first segment of a tx also contains the batch's shared encrypted-zero prefix, so its tail is compared).

| round | A | B | logs A | logs B | per-contract counts A | per-contract counts B | identical topic0 sequence |
|---|---|---|---|---|---|---|---|
| round1 | victim_ben | victim_chi | 30 | 30 | `{"FHEVMExecutor":16,"ACL":12,"cUSDC":1,"ExitFair":1}` | `{"FHEVMExecutor":16,"ACL":12,"cUSDC":1,"ExitFair":1}` | true |
| round1 | victim_ben | victim_dee | 30 | 30 | `{"FHEVMExecutor":16,"ACL":12,"cUSDC":1,"ExitFair":1}` | `{"FHEVMExecutor":16,"ACL":12,"cUSDC":1,"ExitFair":1}` | true |
| round1 | victim_ada | victim_chi | 31 | 30 | `{"FHEVMExecutor":17,"ACL":12,"cUSDC":1,"ExitFair":1}` | `{"FHEVMExecutor":16,"ACL":12,"cUSDC":1,"ExitFair":1}` | true |
| round2 | victim_eli | victim_chi | 29 | 29 | `{"FHEVMExecutor":15,"ACL":12,"cUSDC":1,"ExitFair":1}` | `{"FHEVMExecutor":15,"ACL":12,"cUSDC":1,"ExitFair":1}` | true |
| round2 | victim_ben | victim_chi | 29 | 29 | `{"FHEVMExecutor":15,"ACL":12,"cUSDC":1,"ExitFair":1}` | `{"FHEVMExecutor":15,"ACL":12,"cUSDC":1,"ExitFair":1}` | true |
| round2 | victim_ada | victim_eli | 30 | 29 | `{"FHEVMExecutor":16,"ACL":12,"cUSDC":1,"ExitFair":1}` | `{"FHEVMExecutor":15,"ACL":12,"cUSDC":1,"ExitFair":1}` | true |

## Live cUSDCMock token state

| when | block | observerCount | observers | paused | rate | isBlocked(ExitFair) | isBlocked(victim_ada) | isBlocked(victim_ben) | isBlocked(victim_chi) | isBlocked(victim_dee) | isBlocked(victim_eli) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| after deploy, before Round 1 | 150591023 | 0 | [] | false | 1 | false | false | false | false | false | false |
| after Round 2 settle | 150593590 | 0 | [] | false | 1 | false | false | false | false | false | false |

## cUSDC balance deltas (victim user-decrypted)

| victim | R1 before | R1 after | R1 delta | R2 after | R2 delta |
|---|---|---|---|---|---|
| victim_ada | 0 | 400000000 | 400000000 | 400000000 | 0 |
| victim_ben | 0 | 200000000 | 200000000 | 200000000 | 0 |
| victim_chi | 0 | 0 | 0 | 0 | 0 |
| victim_dee | 0 | 0 | 0 | 0 | 0 |
| victim_eli | 0 | 0 | 0 | 350000000 | 350000000 |

## Final remainingClaim (victim user-decrypted)

| victim | remainingClaim |
|---|---|
| victim_ada | 0 |
| victim_ben | 0 |
| victim_chi | 30000000 |
| victim_dee | 20000000 |
| victim_eli | 0 |

## Real gas for every transaction

| step | tx | gas used |
|---|---|---|
| deploy ExitFair | [`0xf3973846…`](https://testnet.bscscan.com/tx/0xf39738468223ddfcd8b8d6d6611ee92050012c84a7fc26ded9848f971979cf4e) | 4643005 |
| USDC.mint | [`0x00bd39bf…`](https://testnet.bscscan.com/tx/0x00bd39bfbfbf9ea1822696bad3aaefbe415402a264162a884d6c2851e9d6b903) | 52575 |
| USDC.approve | [`0xbcb9c1eb…`](https://testnet.bscscan.com/tx/0xbcb9c1ebd8fafa58511429cb6d74f4ac84cb3ce67a797edf2a84cac8f765e303) | 46892 |
| tBNB top-up victim_chi | [`0x3dcd41ef…`](https://testnet.bscscan.com/tx/0x3dcd41ef3cf644f8db09ad85844949b2bde4759c77bc996baf0e6305a8a5a729) | 21000 |
| tBNB top-up victim_eli | [`0x097ba6cb…`](https://testnet.bscscan.com/tx/0x097ba6cb4558534ff6bd8a55763a71baa2bffe5969e9cd0161448c6642ccdb71) | 21000 |
| Round 1 openRound | [`0x35ef30d6…`](https://testnet.bscscan.com/tx/0x35ef30d613516e141005b70f4dc6c4aaaeb6e4e2101745b8e4e9bbebe2ebfab7) | 774371 |
| join victim_ada | [`0x61e9bc3c…`](https://testnet.bscscan.com/tx/0x61e9bc3c2d36c1c66af1ac9a1d35a9dc1f981f65b15ee635bbb5ef8dc22cb957) | 1320526 |
| join victim_ben | [`0x1a87f50a…`](https://testnet.bscscan.com/tx/0x1a87f50ada5cd5ccb05abd9aebfedf9d48d1a92ac6eac8481352a6871fa3cbac) | 1300292 |
| join victim_chi | [`0x98e7cca0…`](https://testnet.bscscan.com/tx/0x98e7cca079e0ed193e90ac27019f1df7ca9691ffc67d8ed5f02e2d43ae956b00) | 1300328 |
| join victim_dee | [`0x7bcfb006…`](https://testnet.bscscan.com/tx/0x7bcfb006c197b70d43fc5c337ca6f97aaeb3d208d3b970d39f125714ec7f3abe) | 1300306 |
| join victim_eli | [`0xbb58b847…`](https://testnet.bscscan.com/tx/0xbb58b847f2f8254667f2873a9323277a0f8566d4ea9a434d9a09718c7f05bd58) | 1298694 |
| Round 1 closeRound | [`0x2e1845b0…`](https://testnet.bscscan.com/tx/0x2e1845b02b0c019b55643a8bce91c67ec746c6f6b3c33a0f83a95fdcde9484f8) | 729158 |
| Round 1 finalizePrice | [`0xffbcfef0…`](https://testnet.bscscan.com/tx/0xffbcfef082ee5bdfb9ecc8bfbeb44f1aa525728e851d1d25fc75d5a7c453a5ee) | 374485 |
| Round 1 settleBatch #1 | [`0x312c5005…`](https://testnet.bscscan.com/tx/0x312c50051167e8de8cf7a626ffa99a2e80fe5ac40c7b9db597e2fcd1a00f7796) | 3282920 |
| Round 1 rebuildBatch #1 | [`0xd4fcf70e…`](https://testnet.bscscan.com/tx/0xd4fcf70e8042af5b4d64193b94a1217ea2eedbcecc6556adc97d771db0271f57) | 3717433 |
| Round 2 openRound | [`0x3929bc2a…`](https://testnet.bscscan.com/tx/0x3929bc2aa504b4089e02e334edb24aabe751f3e420c334022fc433544b9dac0b) | 493755 |
| Round 2 closeRound | [`0x693ea045…`](https://testnet.bscscan.com/tx/0x693ea045fb05eff752cd36b7ff0601efcc1a40ff586a0d7d2cbb6540850104da) | 729158 |
| Round 2 finalizePrice | [`0x5f06d6c0…`](https://testnet.bscscan.com/tx/0x5f06d6c075bdf3526ed900360daa4493d5375264c287df6fec76683fac28eecd) | 374485 |
| Round 2 settleBatch #1 | [`0x77346ae6…`](https://testnet.bscscan.com/tx/0x77346ae649376c5d174571ccb414a403407d5de24f77e42d5749125f5e155d8c) | 3070415 |

## Assertions: 57/57 passed

| check | expected | actual | result |
|---|---|---|---|
| round1 finalizePrice clear winner | 4 | 4 | PASS |
| round1 on-chain winningBucket | 4 | 4 | PASS |
| round1 roundState | Settled | Settled | PASS |
| round1 lastPayout victim_ada | 400000000 | 400000000 | PASS |
| round1 cUSDC balance delta victim_ada | 400000000 | 400000000 | PASS |
| round1 lastPayout victim_ben | 200000000 | 200000000 | PASS |
| round1 cUSDC balance delta victim_ben | 200000000 | 200000000 | PASS |
| round1 lastPayout victim_chi | 0 | 0 | PASS |
| round1 cUSDC balance delta victim_chi | 0 | 0 | PASS |
| round1 lastPayout victim_dee | 0 | 0 | PASS |
| round1 cUSDC balance delta victim_dee | 0 | 0 | PASS |
| round1 lastPayout victim_eli | 0 | 0 | PASS |
| round1 cUSDC balance delta victim_eli | 0 | 0 | PASS |
| round2 finalizePrice clear winner | 7 | 7 | PASS |
| round2 on-chain winningBucket | 7 | 7 | PASS |
| round2 roundState | Settled | Settled | PASS |
| round2 lastPayout victim_ada | 0 | 0 | PASS |
| round2 cUSDC balance delta victim_ada | 0 | 0 | PASS |
| round2 lastPayout victim_ben | 0 | 0 | PASS |
| round2 cUSDC balance delta victim_ben | 0 | 0 | PASS |
| round2 lastPayout victim_chi | 0 | 0 | PASS |
| round2 cUSDC balance delta victim_chi | 0 | 0 | PASS |
| round2 lastPayout victim_dee | 0 | 0 | PASS |
| round2 cUSDC balance delta victim_dee | 0 | 0 | PASS |
| round2 lastPayout victim_eli | 350000000 | 350000000 | PASS |
| round2 cUSDC balance delta victim_eli | 350000000 | 350000000 | PASS |
| final remainingClaim victim_ada | 0 | 0 | PASS |
| final remainingClaim victim_ben | 0 | 0 | PASS |
| final remainingClaim victim_chi | 30000000 | 30000000 | PASS |
| final remainingClaim victim_dee | 20000000 | 20000000 | PASS |
| final remainingClaim victim_eli | 0 | 0 | PASS |
| round1 logs victim_ben vs victim_chi: identical topic0 sequence | true | true | PASS |
| round1 logs victim_ben vs victim_chi: identical log counts per contract | true | true | PASS |
| round1 logs victim_ben vs victim_dee: identical topic0 sequence | true | true | PASS |
| round1 logs victim_ben vs victim_dee: identical log counts per contract | true | true | PASS |
| round1 logs victim_ada vs victim_chi: identical topic0 sequence | true | true | PASS |
| round1 logs victim_ada vs victim_chi: identical log counts per contract | true | true | PASS |
| round2 logs victim_eli vs victim_chi: identical topic0 sequence | true | true | PASS |
| round2 logs victim_eli vs victim_chi: identical log counts per contract | true | true | PASS |
| round2 logs victim_ben vs victim_chi: identical topic0 sequence | true | true | PASS |
| round2 logs victim_ben vs victim_chi: identical log counts per contract | true | true | PASS |
| round2 logs victim_ada vs victim_eli: identical topic0 sequence | true | true | PASS |
| round2 logs victim_ada vs victim_eli: identical log counts per contract | true | true | PASS |
| token start: paused | false | false | PASS |
| token start: isBlocked(ExitFair) | false | false | PASS |
| token start: isBlocked(victim_ada) | false | false | PASS |
| token start: isBlocked(victim_ben) | false | false | PASS |
| token start: isBlocked(victim_chi) | false | false | PASS |
| token start: isBlocked(victim_dee) | false | false | PASS |
| token start: isBlocked(victim_eli) | false | false | PASS |
| token end: paused | false | false | PASS |
| token end: isBlocked(ExitFair) | false | false | PASS |
| token end: isBlocked(victim_ada) | false | false | PASS |
| token end: isBlocked(victim_ben) | false | false | PASS |
| token end: isBlocked(victim_chi) | false | false | PASS |
| token end: isBlocked(victim_dee) | false | false | PASS |
| token end: isBlocked(victim_eli) | false | false | PASS |
