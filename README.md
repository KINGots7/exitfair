# ExitFair

**Confidential, uniform-price early exit for hack-recovery claims.** I'm building this solo for the Zama
"Confidential Onchain Finance" track of the BNB Privacy Hackathon.

After a hack, victims hold recovery claims that may pay out months or years later. A recovery fund is willing
to buy those claims now, at a discount. ExitFair lets every victim sell their claim early to the fund at **one
shared (uniform) price**. No victim has to reveal their minimum acceptable price, or even whether they exited.

- **Price ladder:** bucket `b = 1..8` means `b × 5¢` per $1 of claim (5¢ … 40¢). Bucket `0` = "no clear".
- **Encrypted minimum:** each victim submits an encrypted minimum bucket `m`, meaning "I accept any price ≥ m".
  Out-of-range values (`0`, or `> 8`) are silently mapped to `255` = "never exit". There is no revert, so a
  failed transaction can't leak anything either.
- **Bucket totals:** for every bucket the contract keeps an encrypted running total of claims willing to exit
  at that price: `bucketTotal[b] = Σ claimSize over victims with m ≤ b`. Later steps pick the highest
  affordable bucket ≤ the price cap as the uniform clearing price.
- **Units:** claims are stored in **$0.0001 units** (`uint64`), so a payout is just `units × priceInCents`.
  No encrypted division is needed.

## Status

- **Step 1 (live on BSC Testnet 97):** `openRound` + encrypted `join()` spike. Deployed, joined from 3 wallets,
  verified on Sourcify (see `reports/bsc-testnet-step1.md`).
- **Step 2 (Foundry only, NOT deployed yet):** the full round lifecycle. It adds an `openRound` that wraps a
  public USDC budget into contract-only cUSDC, one join per victim ever, `closeRound` (5-participant minimum,
  encrypted winner, only the winner made publicly decryptable), `finalizePrice` (`FHE.checkSignatures`),
  permissionless batched `settleBatch` (an OZ ERC7984 `confidentialTransfer` to every participant) and
  `rebuildBatch`. 82 Foundry tests pass against fhevm-forge's cleartext stack with a local copy of the OZ
  `ERC7984ERC20Wrapper`. HCU per tx: settleBatch(5) 7.84M / depth 1.70M, rebuildBatch(5) 11.0M / 0.92M,
  closeRound (cap 8) 4.55M / 0.95M. Max safe batches are 12 (settle) and 9 (rebuild). See
  `reports/hcu-step2.txt` and `reports/NOTES.md`. The constructor is now `ExitFair(fund, cUSDC)` and
  `openRound` takes a 4th `addedBudget` argument.

## Step 1 scope: `openRound` + `join` spike

I implemented only:

- `openRound(merkleRoot, priceCapBucket, deadline)`. Fund only. It initialises 8 encrypted-zero bucket
  totals that only the contract may read.
- `join(claimSize, proof, encMinBucket, inputProof)`. It:
  - checks the Merkle proof, whose leaf binds `msg.sender` **and** `claimSize` (OpenZeppelin double-hash
    leaf);
  - allows one join per victim per round;
  - sanitises the encrypted minimum with `FHE.select`;
  - adds the claim branch-free to all 8 buckets;
  - stores the victim's encrypted minimum and remaining claim;
  - emits `Joined(roundId, victim, claimSize)` and nothing else.
- Handle getters: `bucketTotal`, `minBucketOf`, `remainingClaimOf`, `participants`, `hasJoined`,
  `roundInfo`.

No code path (event, revert, branch, or storage-write pattern) depends on the encrypted value.

Still to come (TODOs in `src/ExitFair.sol`):

- wrapping the fund's cUSDCMock budget;
- `closeRound` with a 5-participant minimum;
- `finalizePrice` (public decryption of the winning bucket only, verified with `FHE.checkSignatures`);
- `settleBatch` / `rebuildBatch`;
- auto-carried minimums;
- confidential cUSDCMock (ERC7984) payouts.

## Who can see what

| Data | Stored as | Who can read it |
|---|---|---|
| Victim list (Merkle root of `(address, claimSize)`) | `bytes32` | everyone |
| Claim size of a joiner | plaintext, in `Joined` | everyone |
| That someone joined, participant count | plaintext | everyone |
| Price cap, deadline, (later) starting budget, winning bucket | plaintext | everyone |
| A victim's minimum bucket | `euint8` | **that victim only** (+ the contract) |
| A victim's remaining claim (later: last payout) | `euint64` | **that victim only** (+ the contract) |
| Bucket totals (later: leftover budget) | `euint64` | **nobody**: ACL-allowed to the ExitFair contract only, never to the fund or a victim, never publicly decryptable |

The tests enforce all of this through the ACL (`isAllowed`, `isAllowedForDecryption`). They also check that
the framework's user and public decryption is refused for everyone else.

## Deployment target: BSC Testnet (chain 97)

`ExitFair` inherits `ZamaMultiChainConfig` from `@fhevm/solidity/config/ZamaConfig.sol` (0.14.9). I checked
the installed source: chain 97 resolves to `_getBscTestnetConfig()` with exactly the ACL, FHEVMExecutor and
KMSVerifier addresses below. The InputVerifier and ProtocolConfig addresses match fhevm-forge's built-in
`bnb_smart_chain_testnet` chain entry (`StdFhevmChains.sol`).

| Contract | Address |
|---|---|
| ACL | `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` |
| FHEVMExecutor | `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` |
| KMSVerifier | `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` |
| InputVerifier | `0xDd378841F0125656b97818d9d371e1027Df4c424` |
| HCULimit (v0.5.0) | `0x7bDfa66E82659de3e47C6bc69E97B82f7142441E` |
| ProtocolConfig | `0xC320dd3d4e15D8E4c20dff42fE09Aa936A88b3ED` |
| cUSDCMock (ERC7984) | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| USDCMock (underlying) | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |

The cUSDCMock and USDCMock addresses are taken from the registry.zama.org token list.

**HCU limits (live HCULimit):** `getMaxHCUPerTx() = 20,000,000`, `getMaxHCUDepthPerTx() = 5,000,000`.

## Measured cost

| | HCU total | HCU depth | Gas (forge, cleartext stack) |
|---|---|---|---|
| `join()` (one call, all 8 buckets) | **2,390,096** (12.0% of the 20M limit) | **413,000** (8.3% of the 5M limit) | median **1,106,877**, max 1,403,739 |
| `openRound()` | 256 | 32 | 495,417 |
| Deployment | | | 2,172,924 (11,681 bytes) |

The gas figures come from `forge test --gas-report` against fhevm-forge's in-memory cleartext stack, so they
are indicative only. Real BSC Testnet gas will differ, because the FHEVM executor and ACL there are different
contracts. The full outputs are in `reports/`.

## Build and test

Requires [Foundry](https://getfoundry.sh) (I use forge 1.11.0, solc 0.8.27). Make sure the Foundry `forge` is first on
`PATH`.

```sh
git submodule update --init --recursive   # lib/ (forge install deps)
forge soldeer install                     # dependencies/@fhevm-solidity-0.14.9 (from soldeer.lock)
forge build
forge test -vv
forge test --gas-report
```

Pinned dependencies:

| Dependency | Version | Where |
|---|---|---|
| forge-std | v1.11.0 | `lib/` |
| encrypted-types | v0.4.0 | `lib/` |
| @fhevm/forge (`zama-ai/fhevm-forge`) | v0.14.1 | `lib/fhevm-forge` |
| @fhevm/solidity | 0.14.9 | soldeer, `dependencies/` |
| OpenZeppelin contracts | v5.6.1 | `lib/`, used for `MerkleProof` |
| OpenZeppelin confidential-contracts | v0.5.3 | `lib/`, `IERC7984ERC20Wrapper` (Step 2; solc 0.8.27) |

On OpenZeppelin confidential-contracts: no tag targets @fhevm/solidity 0.14.x yet, and v0.5.3 needs solc
`^0.8.27`. Step 2 bumped `solc_version` to 0.8.27; ERC7984 compiles and runs in the tests against
@fhevm/solidity 0.14.9. Details are in `reports/NOTES.md`.

### Deploy (BSC Testnet)

```sh
cp .env.example .env    # fill in PRIVATE_KEY and BSC_TESTNET_RPC_URL locally; .env is git-ignored
source .env
forge script script/DeployExitFair.s.sol:DeployExitFair --rpc-url "$BSC_TESTNET_RPC_URL" --broadcast
```

The script reads `PRIVATE_KEY` with `vm.envUint`, and optionally `FUND_ADDRESS` (the fund defaults to the
deployer). No keys are hard-coded anywhere.

## Known limitations and disclosures

- **Joining is public.** Anyone can see who joined a round and their claim size. Only the minimum price,
  and later whether you exited and what you were paid, stays encrypted.
- **Small rounds leak clues.** With few participants, the eventual public winning bucket plus public claim
  sizes and budget can narrow down individual choices. That is why a round needs 5 participants
  to clear (enforced by `closeRound` in Step 2).
- **The fund controls the victim list.** It publishes the Merkle root, so a malicious fund could add fake
  victims (sock puppets) to shape the clearing price. The list should be published and verifiable off-chain
  against the hack's records.
- **Unwrapping reveals amounts.** Payouts will be confidential cUSDCMock (ERC7984). A victim who unwraps to
  plain USDCMock reveals the amount at that point.
- **Spike quality.** This is Step 1 of a hackathon build and it is unaudited. Gas figures come from the test
  stack, not from BSC Testnet.

## License

MIT
