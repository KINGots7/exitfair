# ExitFair

**Confidential, uniform-price early exit for hack-recovery claims.** I'm building this solo for the Zama
"Confidential Onchain Finance" track of the BNB Privacy Hackathon.

After a hack, victims hold recovery claims that may pay out months or years later. A recovery fund is willing
to buy those claims now, at a discount. ExitFair lets every victim sell their claim early to the fund at **one
shared (uniform) price**. No victim has to reveal their minimum acceptable price, or even whether they exited.

- **Price ladder:** bucket `b = 1..8` means `b × 5¢` per $1 of claim (5¢ … 40¢). Bucket `0` = no round price.
- **Encrypted minimum:** each victim submits an encrypted minimum bucket `m`, meaning "I accept any price ≥ m".
  Out-of-range values (`0`, or `> 8`) are silently mapped to `255` = "never exit". There is no revert, so a
  failed transaction can't leak anything either.
- **Bucket totals:** for every bucket the contract keeps an encrypted running total of claims willing to exit
  at that price: `bucketTotal[b] = Σ remainingClaim over victims with m ≤ b`. `closeRound` picks the highest
  affordable bucket ≤ the price cap as the uniform round price.
- **Units:** claims are stored in **$0.0001 units** (`uint64`), so a payout is just `units × priceInCents`.
  No encrypted division is needed.

## Status

- **Step 1 (live on BSC Testnet 97):** an early `openRound` + encrypted `join()` spike. Deployed, joined from 3
  wallets, verified on Sourcify (see `reports/bsc-testnet-step1.md`). Superseded by the Step 2 contract below.
- **Step 2 (live on BSC Testnet 97):** the full round lifecycle in `src/ExitFair.sol` (source unchanged since
  `cc8d368`). 94 Foundry tests pass against fhevm-forge's cleartext stack (`reports/forge-test-step2.txt`).
  - Contract: [`0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7`](https://testnet.bscscan.com/address/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7),
    source verified on Sourcify (exact match): https://repo.sourcify.dev/97/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7
  - Live run (`scripts/live-join/live-step2.mjs`): 5 victim wallets, Round 1 (700 USDC budget, round price bucket 4 = 20c:
    Ada 400 USDC, Ben 200 USDC, Chi/Dee/Eli 0) and Round 2 (+300 USDC, round price bucket 7 = 35c: Eli 350 USDC, Ada/Ben
    as past exiters an encrypted 0). Final claims: Ada/Ben/Eli 0, Chi and Dee unchanged. Exiter and holder settle logs
    identical. All 57 scripted assertions passed; full results and real gas per call in `reports/bsc-testnet-step2.md`.

- **Part 4 (web app): open a real payout, no wallet needed.** The home page decrypts Cole's real Round 6 payout
  live through Zama ($1,200 / $0 / 40¢) with a read-only demo permit, and shows the same permit refused for Drew.
  Details and tests: `docs/part4.md`.

### The demo permit (public on purpose)

`web/public/demo/cole-permit.json` holds only a demo-only ML-KEM transport key pair (not a wallet key) and an EIP-712
decryption permit that Cole's test wallet signed for it. It is public on purpose:

- **What it opens: Cole's ExitFair values only.** It names only the ExitFair contract on BSC testnet, and Zama
  decrypts only the handles the on-chain ACL lets Cole decrypt there. Anyone else's values are refused.
- **It can't move money.** It is a read-only decryption permission: no transaction, approval or wallet control.
- **It can't be cancelled.** A signed permit can't be revoked early.
- **It ends 1 Mar 2027** (2027-03-01 00:33:51 UTC: 60 days from 2026-12-31 00:33:51 UTC).

A script checked that the file and the commit contain no wallet private key (output in `docs/part4.md`). The secret
scan (`scripts/secret-scan.mjs`, run before every push) allows only this one file.

## The contract (Step 2)

Constructor: `ExitFair(fund, cUSDC)`. `cUSDC` must be an OpenZeppelin `ERC7984ERC20Wrapper` with `rate() == 1`
(cUSDCMock on BSC Testnet); the USDC underlying is read from it.

| Function | Who | What it does |
|---|---|---|
| `openRound(merkleRoot, priceCapBucket, deadline, addedBudget)` | fund | Opens the next round. Pulls `addedBudget` USDC (public) from the fund and wraps it into ExitFair's own cUSDC balance; the running budget is an encrypted, contract-only `euint64`. Round N ≥ 2 needs round N-1 Cancelled (totals carried forward) or Settled with the rebuild finished. |
| `join(claimSize, proof, encMinBucket, inputProof)` | victim | **One join per victim, ever.** Checks the Merkle proof (leaf binds `msg.sender` and `claimSize`), sanitises the encrypted minimum (0 or > 8 → 255 = never exit, no revert), adds the claim branch-free to all 8 buckets. The minimum and remaining claim are carried into every later round automatically. |
| `closeRound()` | anyone, after the deadline | Fewer than `MIN_PARTICIPANTS = 5` participants → Cancelled, no FHE work. Otherwise computes the encrypted winning bucket and makes **only that handle** publicly decryptable. |
| `finalizePrice(bucket, decryptionProof)` | anyone | Verifies the KMS public-decryption proof (`FHE.checkSignatures`) and publishes the round price. Bucket 0 = no price; the budget rolls over. |
| `settleBatch(maxCount)` | anyone | Pays the next `maxCount` participants at the round price with an ERC7984 `confidentialTransfer` (holders and past exiters get an encrypted 0). A claim is zeroed only if the amount actually sent equals the amount owed. Reverts with `TokenPaused` / `ContractBlocked` (no state change) if the token is paused or ExitFair is blocked; skips publicly blocked victims (see below). |
| `rebuildBatch(maxCount)` | anyone, after Settled | Rebuilds the next round's 8 bucket totals from every participant's current (encrypted) minimum and remaining claim. |

**Recommended batch sizes on BSC Testnet: `settleBatch(10)`, `rebuildBatch(8)`.** Measured HCU per tx
(limits 20,000,000 total / 5,000,000 depth): settleBatch(10) 15.68M / 2.78M, rebuildBatch(8) 17.60M / 1.41M,
settleBatch(5) 7.84M / 1.70M, settleBatch(1) 1.57M / 0.83M, closeRound (cap 8) 4.55M / 0.95M, join 2.39M / 0.41M.
Max safe sizes are 12 (settle) and 9 (rebuild). See `reports/hcu-step2.txt`.

**App wording.** After a round, the app shows e.g. **"Round price: 40c. Sales volume is private."** The public
winning bucket is the round price only and implies nothing about volume (the frozen rule can reveal a price at
which nobody was willing to sell, with zero volume).

## Who can see what

| Data | Stored as | Who can read it (ExitFair ACL) |
|---|---|---|
| Victim list (Merkle root of `(address, claimSize)`) | `bytes32` | everyone |
| Claim size of a joiner | plaintext, in `Joined` | everyone |
| That someone joined, participant count | plaintext | everyone |
| Price cap, deadline, added budget per round, round price (winning bucket) | plaintext | everyone |
| A victim's minimum bucket | `euint8` | **that victim only** (+ the contract) |
| A victim's remaining claim and last payout | `euint64` | **that victim only** (+ the contract) |
| Bucket totals, running / leftover budget | `euint64` | **ExitFair contract only** in ExitFair's ACL: never allowed to the fund or a victim, never publicly decryptable |

The tests enforce all of this through the ACL (`isAllowed`, `isAllowedForDecryption`), and check that the
framework's user and public decryption is refused for everyone else. This table covers ExitFair's own ACL
only; the payout token has its own trust model, below.

## Trust & disclosure

- **(a) Token observers can see payouts and the leftover.** The cUSDCMock token supports *observers*, who can
  decrypt every holder's balance and every transfer amount. An observer could see each payout (and so who
  exited) and ExitFair's leftover budget via ExitFair's cUSDC balance. Live BSC Testnet readings at time of
  writing (2026-12-25): `observerCount() = 0`, `observers() = []` on the cUSDCMock proxy
  `0xbD875FBC6048461f703691793049Da082CeF9e78` (implementation `0xc2200ccdb8900a7678f0223528536332c2496795`).
  See `reports/live-cusdc-readings.txt`. This can change at any time.
- **(b) The token owner can block addresses or pause transfers.** The cUSDCMock owner
  (`0xE3c1b892FfC56d7653c7F9c76Bc2D91AEe768d17` on testnet) controls a denylist and a pause switch, and the token
  rejects transfers while paused or if the sender or recipient is blocked. ExitFair handles this:
  - a **blocked victim** is skipped by `settleBatch`: no transfer, claim kept, budget unchanged,
    `lastPayout` = encrypted 0, and they are carried into the next round. Blocked status is public on the token,
    so the different code path reveals nothing about their choice;
  - a **paused token** or a **blocked ExitFair** makes `settleBatch` revert (`TokenPaused` / `ContractBlocked`)
    with no state change, until it is resolved. A paused token or blocked ExitFair also makes `openRound` with
    a budget revert (the wrap fails).
- **(c) The leftover budget has no withdrawal path.** It stays in ExitFair and rolls into later rounds.
- **(d) `MIN_PARTICIPANTS` counts all past participants**, including victims who already fully exited in an
  earlier round, so a later round can reach 5 with fewer active sellers.
- **Joining is public.** Anyone can see who joined and their claim size. Only the minimum price, whether you
  exited and what you were paid stay encrypted in ExitFair.
- **Small rounds leak clues.** The public round price plus public claim sizes and budget can narrow down
  individual choices. The 5-participant minimum mitigates but does not eliminate this.
- **The fund controls the victim list.** It publishes the Merkle root, so a malicious fund could add fake
  victims (sock puppets) to shape the price. The list should be verifiable off-chain against the hack's records.
- **Unwrapping reveals amounts.** A victim who unwraps cUSDC to USDC reveals the amount at that point.
- **Unaudited hackathon code.** Gas and HCU figures come from the test stack, not from BSC Testnet.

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
| `join()` (all 8 buckets) | 2,390,096 | 413,000 | see `reports/gas-report-step2.txt` |
| `closeRound()` cap 8 | 4,552,288 | 954,000 | |
| `settleBatch(1)` | 1,568,096 | 827,000 | |
| `settleBatch(1)`, blocked victim | 64 | 32 | |
| `settleBatch(5)` | 7,840,352 | 1,695,000 | |
| `settleBatch(10)` (recommended) | 15,680,672 | 2,780,000 | |
| `rebuildBatch(8)` (recommended) | 17,600,032 | 1,409,000 | |

ExitFair runtime size: 20,187 bytes (EIP-170 limit 24,576). Gas comes from fhevm-forge's in-memory cleartext
stack and is indicative only; real BSC Testnet gas will differ. Full outputs are in `reports/`.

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
| OpenZeppelin confidential-contracts | v0.5.3 | `lib/`, `IERC7984ERC20Wrapper` (solc 0.8.27) |

On OpenZeppelin confidential-contracts: no tag targets @fhevm/solidity 0.14.x yet, and v0.5.3 needs solc
`^0.8.27`, so `solc_version` is 0.8.27; ERC7984 compiles and runs in the tests against
@fhevm/solidity 0.14.9. Details are in `reports/NOTES.md`.

### Deploy (BSC Testnet)

```sh
cp .env.example .env    # fill in PRIVATE_KEY and BSC_TESTNET_RPC_URL locally; .env is git-ignored
source .env
forge script script/DeployExitFair.s.sol:DeployExitFair --rpc-url "$BSC_TESTNET_RPC_URL" --broadcast
```

The script reads `PRIVATE_KEY` with `vm.envUint`, and optionally `FUND_ADDRESS` (the fund defaults to the
deployer). No keys are hard-coded anywhere.

The end-to-end live run (deploy, budget, 5 joins, close, finalize, settle, rebuild, Round 2) is
`scripts/live-join/live-step2.mjs` (run live on Dec 25, 2026, see `reports/bsc-testnet-step2.md`); it refuses to run unless `LIVE_CONFIRM=1` is set and exits non-zero unless every expected payout, claim and log comparison matches. See the header of the
script for the environment variables.

## License

MIT
