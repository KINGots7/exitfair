# ExitFair Step 1 - live BSC Testnet (Chain ID 97), 3 separate victim wallets

Date: 2026-12-25 (WAT, UTC+1). Contract source: `src/ExitFair.sol`, unchanged since `4bf8e88` (design frozen).
RPC `https://bsc-testnet-rpc.publicnode.com`, 1 gwei legacy gas. All wallets are fresh, testnet-only; keys live
only outside the repo. Scripts: `scripts/live-join/{setup,live3,analyze3}.mjs` (they read keys from a local
wallet folder; none are committed).

## Roles (separate wallets)

| Role | Address |
|---|---|
| Fund + deployer (NOT a victim, not in the Merkle list) | `0xf653f189B94F1751C8FcB0BC9a656A32f9557326` |
| victim_ada ($2,000 = 20,000,000 units, encrypted minBucket 2 = 10¢) | `0xA759141898789Ff43fb73937beA9356b9F60f62D` |
| victim_ben ($1,000 = 10,000,000 units, encrypted minBucket 4 = 20¢) | `0xB5540eEDe7eFcb05D1f3b2E32C09b3F041391ddB` |
| victim_dee ($2,000 = 20,000,000 units, **encrypted 0** = never exit) | `0x659fdD4Ab2a1d7121c71a0E0BC7F040bA81DCddE` |
| victim_chi ($3,000 = 30,000,000 units, listed, does not join) | `0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4` |

Victim gas funding (0.02 tBNB each from the fund wallet): ada [`0x837b0d72…69ce`](https://testnet.bscscan.com/tx/0x837b0d7286302ae7094c4f6518c25931c97d6880a7d9793be7f780ca571969ce),
ben [`0x198e6a86…b940`](https://testnet.bscscan.com/tx/0x198e6a8601ea1a3f09f106cec6c48cfaaab7a9b2d47761bddedee6667fc9b940), dee [`0x82d6f56b…d15e`](https://testnet.bscscan.com/tx/0x82d6f56b2bc5248360695de38a57a2c1d65098618eaf9eaec72405b62586d15e).

## Contract

- **ExitFair:** [`0xA8Dba991514db3F901c0D593141ABeF9c5f4de35`](https://testnet.bscscan.com/address/0xA8Dba991514db3F901c0D593141ABeF9c5f4de35) - deploy [`0x05ef9204…dd3e`](https://testnet.bscscan.com/tx/0x05ef920429cb342f3bb070016e0578fbfdbaef45287ee6ac4c134fcdc981dd3e), block 150580541, gas 2,172,878, constructor `fund = 0xf653…7326`.
- **Source verification:** Sourcify **exact_match** (creation + runtime), [repo.sourcify.dev/97/0xA8Dba991514db3F901c0D593141ABeF9c5f4de35](https://repo.sourcify.dev/97/0xA8Dba991514db3F901c0D593141ABeF9c5f4de35).
  BscScan verification was **not** done: `forge verify-contract --verifier etherscan` stops with
  `ETHERSCAN_API_KEY must be set` (BscScan now uses the Etherscan V2 API, which needs a key). A free Etherscan key would finish it.
- **openRound(root, 8, deadline):** [`0x3e78255d…bdbf`](https://testnet.bscscan.com/tx/0x3e78255dbfc6cfab0cf4e8c014a44d319fe9397a04b5b2ee918c2ffaf6c9bdbf), gas 472,753, status 1, deadline 1798229364 (block time + 7200 s).

## Merkle tree (4 leaves, every proof has 2 siblings)

Leaf = `keccak256(bytes.concat(keccak256(abi.encode(address, uint64 claimSize))))`, sorted-pair hashing (OpenZeppelin `MerkleProof`).
Root: `0x24499483c22d0f2a7f0b1ca5f5a35010ecd109f32d8187b347164507142c3143`

| Victim | Leaf | Proof[0] | Proof[1] |
|---|---|---|---|
| victim_ada | `0x6fd382dd5ac0b7897ac82297f663e5da9ee6595d6f0449b315211a1989a6a512` | `0x4d933d3374e4bae5ae8156cabf8d965c61d2a498c6f2461190e41c7ce43cbddb` | `0x6153031cb75d0e0517a5809c09385a93be3deaa050bb54e2cfe7ccf6d1384f7f` |
| victim_ben | `0x4d933d3374e4bae5ae8156cabf8d965c61d2a498c6f2461190e41c7ce43cbddb` | `0x6fd382dd5ac0b7897ac82297f663e5da9ee6595d6f0449b315211a1989a6a512` | `0x6153031cb75d0e0517a5809c09385a93be3deaa050bb54e2cfe7ccf6d1384f7f` |
| victim_dee | `0x2b0b659ff8bca6eebf4d8d1b35fd3a02c8a819c9e8f307167d310e81b34a50df` | `0xf306e624b7d003900b0cf9a6c0adbbf3fb5687613f37d0f5f63bd0792265456f` | `0xfc9586160aa662145aacf3f43204ac19bc3dcbd921cff4734d75fa7b9fc01454` |
| victim_chi | `0xf306e624b7d003900b0cf9a6c0adbbf3fb5687613f37d0f5f63bd0792265456f` | `0x2b0b659ff8bca6eebf4d8d1b35fd3a02c8a819c9e8f307167d310e81b34a50df` | `0xfc9586160aa662145aacf3f43204ac19bc3dcbd921cff4734d75fa7b9fc01454` |

## The 3 live encrypted joins

Each victim encrypted its own minimum with `@zama-fhe/sdk` 3.10.0 (`bscTestnet` preset, Zama shared testnet relayer,
`userAddress` = that victim, `contractAddress` = ExitFair) and sent `join(claimSize, proof, handle, inputProof)` from its own wallet.

| Victim | Wallet | join tx | Block | Gas used | Status |
|---|---|---|---|---|---|
| victim_ada | `0xA759141898789Ff43fb73937beA9356b9F60f62D` | [`0xc898e259…d088`](https://testnet.bscscan.com/tx/0xc898e2594a602165df4af0db882f7631c9a5738bb423cafe5fc0dee8346fd088) | 150580575 | 1,253,117 | 1 |
| victim_ben | `0xB5540eEDe7eFcb05D1f3b2E32C09b3F041391ddB` | [`0x6c32f7eb…6752`](https://testnet.bscscan.com/tx/0x6c32f7eba2015aa311c24a1867a0d79bb227b4e3b72ce6d9de65f07116596752) | 150580595 | 1,267,083 | 1 |
| victim_dee | `0x659fdD4Ab2a1d7121c71a0E0BC7F040bA81DCddE` | [`0x8c841ece…a8ed`](https://testnet.bscscan.com/tx/0x8c841eceec1a27892d8480b3c3331076ff0fd5afb4ea606f062770ddf066a8ed) | 150580614 | 1,267,085 | 1 |

Post-join state (`eth_call`): `participants(1) = 3`; `hasJoined(1, ada/ben/dee) = true/true/true`.

ACL (`isAllowed` / `isAllowedForDecryption` on the live ACL `0x9Adac873…ac36`):

| Handle | ExitFair | the victim | another victim | fund | public decrypt |
|---|---|---|---|---|---|
| `minBucketOf` (ada, ben, dee) | true | true | false | false | false |
| `remainingClaimOf` (ada, ben, dee) | true | true | - | false | false |
| `bucketTotal(1, 1..8)` | true | false (ada checked) | - | false | false |

## Side-by-side receipt logs (`eth_getTransactionReceipt`)

| | victim_ada (bucket 2) | victim_ben (bucket 4) | victim_dee (encrypted 0) |
|---|---|---|---|
| Total logs | 45 | 45 | 45 |
| ExitFair `0xA8Db…` | 1 | 1 | 1 |
| FHEVMExecutor `0x24f6…ce08` | 32 | 32 | 32 |
| ACL `0x9Ada…ac36` | 12 | 12 | 12 |
| InputVerifier `0xDd37…c424` | 0 | 0 | 0 |
| topic0 sequence | reference | identical to ada | identical to ada |
| `Joined` data (claimSize) | `0x…01312d00` (20,000,000) | `0x…00989680` (10,000,000) | `0x…01312d00` (20,000,000) |
| `Joined` topics | 3 (sig, roundId, victim) | 3 | 3 |
| Gas used | 1,253,117 | 1,267,083 | 1,267,085 |
| Calldata bytes / zero bytes | 516 / 198 | 516 / 200 | 516 / 199 |

**ada (bucket 2) vs dee (encrypted 0):** same claim size, so the comparison is clean - identical log count (45),
identical topic0 sequence (all 45 positions), identical `Joined` data. The only public difference between the three
joins is `claimSize`, which the spec makes public.

**Gas:** ben (bucket 4) and dee (encrypted 0) differ by **2 gas**, which is calldata (the ciphertext handle/proof have
200 vs 199 zero bytes, random per encryption). ada is ~13,968 gas lower because she joined **first** in the round:
the earlier single-wallet run's first joiner also used ~1.25M (1,251,451), while the 2nd and 3rd joiners here both use
~1.267M. So gas tracks join order, not the encrypted value. InputVerifier emits no logs on a valid input.

topic0 key: FHEVMExecutor `0xdc370db3`, `0x38c3a63c`, `0xdef2e704` (×9), `0xe42486b0`, `0x063ccd1b` (×3), `0x60be9d61` (×9), `0xdb9050d6` (×8); ACL `0xe2e1dece` (×12); ExitFair `Joined` `0xdcb8a487`.

Full sequence, position by position (ada as reference):

| # | Contract | topic0 | ben | dee |
|---|---|---|---|---|
| 0 | FHEVMExecutor | `0xdc370db3` | same | same |
| 1 | FHEVMExecutor | `0x38c3a63c` | same | same |
| 2 | FHEVMExecutor | `0xdef2e704` | same | same |
| 3 | FHEVMExecutor | `0xe42486b0` | same | same |
| 4 | FHEVMExecutor | `0x063ccd1b` | same | same |
| 5 | FHEVMExecutor | `0x60be9d61` | same | same |
| 6 | FHEVMExecutor | `0x063ccd1b` | same | same |
| 7 | FHEVMExecutor | `0x063ccd1b` | same | same |
| 8 | FHEVMExecutor | `0xdef2e704` | same | same |
| 9 | FHEVMExecutor | `0x60be9d61` | same | same |
| 10 | FHEVMExecutor | `0xdb9050d6` | same | same |
| 11 | ACL | `0xe2e1dece` | same | same |
| 12 | FHEVMExecutor | `0xdef2e704` | same | same |
| 13 | FHEVMExecutor | `0x60be9d61` | same | same |
| 14 | FHEVMExecutor | `0xdb9050d6` | same | same |
| 15 | ACL | `0xe2e1dece` | same | same |
| 16 | FHEVMExecutor | `0xdef2e704` | same | same |
| 17 | FHEVMExecutor | `0x60be9d61` | same | same |
| 18 | FHEVMExecutor | `0xdb9050d6` | same | same |
| 19 | ACL | `0xe2e1dece` | same | same |
| 20 | FHEVMExecutor | `0xdef2e704` | same | same |
| 21 | FHEVMExecutor | `0x60be9d61` | same | same |
| 22 | FHEVMExecutor | `0xdb9050d6` | same | same |
| 23 | ACL | `0xe2e1dece` | same | same |
| 24 | FHEVMExecutor | `0xdef2e704` | same | same |
| 25 | FHEVMExecutor | `0x60be9d61` | same | same |
| 26 | FHEVMExecutor | `0xdb9050d6` | same | same |
| 27 | ACL | `0xe2e1dece` | same | same |
| 28 | FHEVMExecutor | `0xdef2e704` | same | same |
| 29 | FHEVMExecutor | `0x60be9d61` | same | same |
| 30 | FHEVMExecutor | `0xdb9050d6` | same | same |
| 31 | ACL | `0xe2e1dece` | same | same |
| 32 | FHEVMExecutor | `0xdef2e704` | same | same |
| 33 | FHEVMExecutor | `0x60be9d61` | same | same |
| 34 | FHEVMExecutor | `0xdb9050d6` | same | same |
| 35 | ACL | `0xe2e1dece` | same | same |
| 36 | FHEVMExecutor | `0xdef2e704` | same | same |
| 37 | FHEVMExecutor | `0x60be9d61` | same | same |
| 38 | FHEVMExecutor | `0xdb9050d6` | same | same |
| 39 | ACL | `0xe2e1dece` | same | same |
| 40 | ACL | `0xe2e1dece` | same | same |
| 41 | ACL | `0xe2e1dece` | same | same |
| 42 | ACL | `0xe2e1dece` | same | same |
| 43 | ACL | `0xe2e1dece` | same | same |
| 44 | ExitFair | `0xdcb8a487` | same | same |

Raw per-tx data: `reports/bsc-testnet-step1-logs.json`.

## Live cross-wallet replay check

`eth_call` from victim_chi (listed, not joined, own valid claim + Merkle proof) replaying victim_dee's live
`handle + inputProof`: **reverts with `InvalidSigner(address)`** (`0xbf18af43`, from the InputVerifier
implementation `0x1896b059…bb45`). The input proof is bound to the wallet it was made for. This is read-only (no tx sent).
The same property is covered locally by `test_CrossWalletEncryptedInput_Reverts`.

## HCU (compute units)

Live HCULimit v0.5.0 (`0x7bDfa66E…441E`): 20,000,000 per tx / 5,000,000 depth. All 3 joins passed it. Meter figure
for one join (fhevm-forge, same code path): **2,390,096 HCU (11.95%), 413,000 depth (8.26%)** - `reports/hcu.txt`.

## Superseded single-wallet run

The first live run (`0xebCE13E1…c351`, one wallet as fund + victim, 1-leaf root, empty proof) is superseded by this report.
Its join was tx `0x83c360ed…c897` (1,251,451 gas).

## Not done / notes

- BscScan source verification needs an Etherscan API key (Sourcify is done).
- Step 1 contract still has no budget, settlement or round-2 logic (Step 2).
