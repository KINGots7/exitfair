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
/// @dev    Test-only additions:
///         - `testOnlyBurn`, a privileged hook used by exactly one test to simulate a balance shortfall (ExitFair
///           holding less cUSDC than its tracked budget). With a shortfall, the real ERC7984 `_update` path
///           (FHESafeMath.tryDecrease) transfers an encrypted 0 instead of the requested amount.
///         - A denylist (`setBlocked` / `isBlocked`) and a global pause (`setPaused` / `paused`), mirroring the live
///           cUSDCMock's public `isBlocked(address)` and `paused()`: every balance movement (confidentialTransfer*,
///           wrap = mint, unwrap / burn) reverts while paused or when the sender or recipient is blocked.
///           The setters have no access control (test-only; live they are owner-only).
contract CUSDCMock is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    error EnforcedPause();
    error BlockedAddress(address account);

    event BlockedSet(address indexed account, bool blocked);
    event PausedSet(bool paused);

    mapping(address account => bool) private _blocked;
    bool private _paused;

    constructor(IERC20 underlying_) ERC7984("cUSDCMock", "cUSDC", "") ERC7984ERC20Wrapper(underlying_) {}

    /// @notice TEST-ONLY: burns `amount` of `from`'s confidential balance (through the normal _update path).
    function testOnlyBurn(address from, uint64 amount) external {
        euint64 a = FHE.asEuint64(amount);
        _burn(from, a);
    }

    /// @notice TEST-ONLY: adds/removes `account` to/from the denylist.
    function setBlocked(address account, bool blocked) external {
        _blocked[account] = blocked;
        emit BlockedSet(account, blocked);
    }

    /// @notice TEST-ONLY: pauses/unpauses every balance movement.
    function setPaused(bool paused_) external {
        _paused = paused_;
        emit PausedSet(paused_);
    }

    function isBlocked(address account) public view returns (bool) {
        return _blocked[account];
    }

    function paused() public view returns (bool) {
        return _paused;
    }

    /// @dev Same gate as the live token: no movement while paused or if either party is blocked.
    function _update(address from, address to, euint64 amount) internal virtual override returns (euint64) {
        if (_paused) revert EnforcedPause();
        if (_blocked[from]) revert BlockedAddress(from);
        if (_blocked[to]) revert BlockedAddress(to);
        return super._update(from, to, amount);
    }
}
