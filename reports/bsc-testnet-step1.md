# ExitFair Step 1 - live BSC Testnet (Chain ID 97) verification

Date: 2026-12-25 (WAT, UTC+1). Contract source: `src/ExitFair.sol` at commit `4bf8e88` (unchanged).
Deployer / fund / test victim (fresh, testnet-only wallet): `0xf653f189B94F1751C8FcB0BC9a656A32f9557326`.
RPC: `https://bsc-testnet-rpc.publicnode.com`. Gas price: 1 gwei (legacy).

## Results

| Step | Result |
|---|---|
| Deploy `ExitFair` | [`0xebCE13E120461D15Dbd04d8B07528765408dc351`](https://testnet.bscscan.com/address/0xebCE13E120461D15Dbd04d8B07528765408dc351) - tx [`0x57ed2f88…bf31`](https://testnet.bscscan.com/tx/0x57ed2f8825be00020350a5be9f643c10e2136e63dde0fdbbf33383aa7350bf31), block 150,579,086, gas 2,172,878, status 1 |
| `openRound(root, 8, deadline)` | tx [`0xeb50e398…b281`](https://testnet.bscscan.com/tx/0xeb50e3988b866256929673c0d3ec3928c9b597b159e16ef6aa1a245864e6b281), block 150,579,114, gas 472,753, status 1. roundId 1, priceCapBucket 8, deadline 1798225118 (now+3600) |
| Real encrypted `join()` | tx [`0x83c360ed…c897`](https://testnet.bscscan.com/tx/0x83c360ed856bac94b0ffcb336d68b959fc3b93e2fe1714ec79aa93b4effec897), **block 150,579,182, gas used 1,251,451** (estimate 1,262,550), **status 1** |

Merkle tree: one leaf `(0xf653…7326, 20_000_000)` ($2,000 in $0.0001 units), OpenZeppelin double hash
`keccak256(bytes.concat(keccak256(abi.encode(victim, claimSize))))`. Single leaf, so root = leaf =
`0x8db5115f9571f9b7ac3ae705840ac96b918990d2cdbf28941da4dcfad36e9c98` and the proof is `[]`.

Encrypted input: `minBucket = 2` (10¢) as `euint8`, produced by `@zama-fhe/sdk` 3.10.0
(`ZamaSDK.encrypt`, `bscTestnet` preset from `@zama-fhe/sdk/chains`, `node()` relayer transport, Zama shared
testnet relayer `https://relayer.testnet.zama.org`, no API key). Encryption + proof took ~6.1 s.
Input handle `0x93a7d56baa1180f90ba96b2f414b2522f08eeab04f0000000000000000610200`, inputProof 230 bytes.
Script: `scripts/live-join/join.mjs` (reads `PRIVATE_KEY` from env).

## Post-join on-chain checks (`cast call`)

- `participants(1)` = **1**
- `hasJoined(1, 0xf653…7326)` = **true**
- ACL (`0x9Adac873Ae2f737AF011f0778305Cff0B220ac36`, `isAllowed` / `isAllowedForDecryption`):

| Handle | ExitFair | victim | public decrypt |
|---|---|---|---|
| `minBucketOf(victim)` | true | true | false |
| `remainingClaimOf(victim)` | true | true | false |
| `bucketTotal(1, 2)` | true | **false** | false |

- The join receipt has 45 logs: 1 from ExitFair (`Joined(roundId, victim, claimSize)` - public fields only), 32
  from the FHEVMExecutor (`0x24f6…ce08`, one per FHE op) and 12 ACL permission logs. The FHE op sequence is
  the same for every joiner (no branches on encrypted data).

## HCU (compute units)

- Live limit (HCULimit v0.5.0 `0x7bDfa66E82659de3e47C6bc69E97B82f7142441E`): **20,000,000 per tx / 5,000,000 depth**.
- The live tx passed HCULimit enforcement (it reverts on overflow). The chain exposes no per-tx HCU getter, so the
  figure is the fhevm-forge meter for the same code path: **2,390,096 HCU total (11.95%), 413,000 depth
  (8.26%)** - see `reports/hcu.txt` (measured on the 2nd joiner; the live tx was the 1st joiner).

## Wallet

tBNB balance after deploy + openRound + join: **0.286102918 tBNB** (started 0.29; spent 0.003897082).

## Deviations / notes

- A first deploy broadcast went out with a 1 wei fee (forge's estimate on this RPC) and sat pending. It was
  replaced at the same nonce with a 1 gwei legacy tx (`--start-fresh --legacy --with-gas-price 1gwei`); the
  1 wei tx (`0x3a3b2d62…5fc4`) never mined. Nothing in the contract changed.
- Nothing is mocked in this live run: real FHE ciphertext, real ZK input proof, real BSC Testnet coprocessor ACL.
- Step 1 contract has no budget/cUSDCMock, settlement or rounds 2+ yet (see `reports/NOTES.md`).
- CI: `forge build --sizes` failed on fhevm-forge's test-only `FhevmVm` helper (~515 KB, over EIP-170); the
  workflow now runs `forge build`. ExitFair itself is 9,354 bytes.
