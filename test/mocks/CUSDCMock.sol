// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

/// @notice TEST-ONLY local copy of cUSDCMock: the unmodified OpenZeppelin Confidential Contracts 0.5.3
///         ERC7984ERC20Wrapper (non-upgradeable variant; live is an ERC1967 proxy to the upgradeable one, same
///         logic) over a 6-decimal ERC20, so rate() == 1 and decimals() == 6 as on BSC Testnet.
/// @dev    The ONLY addition is `testOnlyBurn`, a privileged hook used by exactly one test to simulate a
///         balance shortfall (ExitFair holding less cUSDC than its tracked budget). With a shortfall, the real
///         ERC7984 `_update` path (FHESafeMath.tryDecrease) transfers an encrypted 0 instead of the requested
///         amount - that is the behaviour under test. Nothing else is mocked.
contract CUSDCMock is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    constructor(IERC20 underlying_) ERC7984("cUSDCMock", "cUSDC", "") ERC7984ERC20Wrapper(underlying_) {}

    /// @notice TEST-ONLY: burns `amount` of `from`'s confidential balance (through the normal _update path).
    function testOnlyBurn(address from, uint64 amount) external {
        euint64 a = FHE.asEuint64(amount);
        _burn(from, a);
    }
}
