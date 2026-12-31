# Build, test and deploy

Moved from the README; nothing was removed. For a tested step-by-step run from a clean copy, see [DEMO.md](DEMO.md).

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
@fhevm/solidity 0.14.9. Details are in [`reports/NOTES.md`](../reports/NOTES.md).

### Deploy (BSC Testnet)

```sh
cp .env.example .env    # fill in PRIVATE_KEY and BSC_TESTNET_RPC_URL locally; .env is git-ignored
source .env
forge script script/DeployExitFair.s.sol:DeployExitFair --rpc-url "$BSC_TESTNET_RPC_URL" --broadcast
```

The script reads `PRIVATE_KEY` with `vm.envUint`, and optionally `FUND_ADDRESS` (the fund defaults to the
deployer). No keys are hard-coded anywhere.

The end-to-end live run (deploy, budget, 5 joins, close, finalize, settle, rebuild, Round 2) is
[`scripts/live-join/live-step2.mjs`](../scripts/live-join/live-step2.mjs) (run live on Dec 25, 2026, see [`reports/bsc-testnet-step2.md`](../reports/bsc-testnet-step2.md)); it refuses to run unless `LIVE_CONFIRM=1` is set and exits non-zero unless every expected payout, claim and log comparison matches. See the header of the
script for the environment variables.

