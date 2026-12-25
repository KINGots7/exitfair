// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Vm} from "forge-std/Vm.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {ICleartextErrors} from "@fhevm/forge/ICleartextErrors.sol";
import {euint8, euint64, externalEuint8} from "encrypted-types/EncryptedTypes.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {ExitFair} from "../src/ExitFair.sol";
import {USDCMock} from "./mocks/USDCMock.sol";
import {CUSDCMock} from "./mocks/CUSDCMock.sol";

/// @dev Minimal OpenZeppelin-compatible Merkle tree (commutative keccak pair hash, double-hashed leaves).
library TestMerkle {
    function leaf(address account, uint64 claimSize) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(account, claimSize))));
    }

    function _hashPair(bytes32 a, bytes32 b) private pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    /// @dev Root of a binary tree built layer by layer; an odd last node is promoted unchanged.
    function root(bytes32[] memory leaves) internal pure returns (bytes32) {
        bytes32[] memory layer = leaves;
        while (layer.length > 1) {
            layer = _nextLayer(layer);
        }
        return layer[0];
    }

    function proof(bytes32[] memory leaves, uint256 index) internal pure returns (bytes32[] memory out) {
        bytes32[] memory tmp = new bytes32[](32);
        uint256 n;
        bytes32[] memory layer = leaves;
        while (layer.length > 1) {
            uint256 sibling = index ^ 1;
            if (sibling < layer.length) tmp[n++] = layer[sibling];
            layer = _nextLayer(layer);
            index /= 2;
        }
        out = new bytes32[](n);
        for (uint256 i = 0; i < n; ++i) {
            out[i] = tmp[i];
        }
    }

    function _nextLayer(bytes32[] memory layer) private pure returns (bytes32[] memory next) {
        next = new bytes32[]((layer.length + 1) / 2);
        for (uint256 i = 0; i < next.length; ++i) {
            uint256 l = 2 * i;
            next[i] = l + 1 < layer.length ? _hashPair(layer[l], layer[l + 1]) : layer[l];
        }
    }
}

/// @dev Read-only views on the cleartext stack's verifiers (present on the real contracts too).
interface ISignerSet {
    function isSigner(address account) external view returns (bool);
}

interface IExecutorAddresses {
    function getInputVerifierAddress() external view returns (address);
}

/// @dev Shared fixture: local USDC (6 dec) + unmodified OZ ERC7984ERC20Wrapper (cUSDC, rate 1) + ExitFair.
///      Root 1 lists ada..gus. Root 2 (a later round) lists ada (again) and the late joiner hal.
abstract contract ExitFairBase is TestFhevm {
    // Claim sizes in $0.0001 units.
    uint64 internal constant ADA_CLAIM = 20_000_000; // $2,000
    uint64 internal constant BEN_CLAIM = 10_000_000; // $1,000
    uint64 internal constant CHI_CLAIM = 30_000_000; // $3,000
    uint64 internal constant DEE_CLAIM = 20_000_000; // $2,000
    uint64 internal constant ELI_CLAIM = 10_000_000; // $1,000
    uint64 internal constant FAY_CLAIM = 4_000_000; // $400
    uint64 internal constant GUS_CLAIM = ADA_CLAIM; // same claim as Ada, used for event-leak comparisons
    uint64 internal constant HAL_CLAIM = 15_000_000; // $1,500 (root 2 only)

    uint256 internal constant ADA = 0;
    uint256 internal constant BEN = 1;
    uint256 internal constant CHI = 2;
    uint256 internal constant DEE = 3;
    uint256 internal constant ELI = 4;
    uint256 internal constant FAY = 5;
    uint256 internal constant GUS = 6;
    uint256 internal constant HAL = 7;

    // Live BSC Testnet HCULimit v0.5.0 (0x7bDfa66E82659de3e47C6bc69E97B82f7142441E).
    uint256 internal constant MAX_HCU_PER_TX = 20_000_000;
    uint256 internal constant MAX_HCU_DEPTH_PER_TX = 5_000_000;

    uint64 internal constant FUND_USDC = 10_000_000_000; // $10,000 (6 decimals)

    ExitFair internal exitFair;
    USDCMock internal usdc;
    CUSDCMock internal cusdc;
    IACL internal acl;

    address internal fund;
    uint256 internal fundKey;
    address internal outsider;
    uint256 internal outsiderKey;
    address internal keeper; // random permissionless caller

    address[] internal victims;
    uint256[] internal victimKeys;
    uint64[] internal claims;

    bytes32[] internal leaves1;
    bytes32 internal root1;
    bytes32[] internal leaves2;
    uint256[] internal leaves2Victim; // leaves2[k] belongs to victims[leaves2Victim[k]]
    bytes32 internal root2;

    function setUp() public virtual override {
        super.setUp();
        (fund, fundKey) = makeAddrAndKey("fund");
        (outsider, outsiderKey) = makeAddrAndKey("outsider");
        keeper = makeAddr("keeper");

        _addVictim("ada", ADA_CLAIM);
        _addVictim("ben", BEN_CLAIM);
        _addVictim("chi", CHI_CLAIM);
        _addVictim("dee", DEE_CLAIM);
        _addVictim("eli", ELI_CLAIM);
        _addVictim("fay", FAY_CLAIM);
        _addVictim("gus", GUS_CLAIM);
        _addVictim("hal", HAL_CLAIM);
        for (uint256 i = 0; i <= GUS; ++i) {
            leaves1.push(TestMerkle.leaf(victims[i], claims[i]));
        }
        root1 = TestMerkle.root(leaves1);
        leaves2.push(TestMerkle.leaf(victims[ADA], ADA_CLAIM));
        leaves2Victim.push(ADA);
        leaves2.push(TestMerkle.leaf(victims[HAL], HAL_CLAIM));
        leaves2Victim.push(HAL);
        root2 = TestMerkle.root(leaves2);

        acl = IACL(fhevm.protocol().acl);
        usdc = new USDCMock();
        cusdc = new CUSDCMock(usdc);
        exitFair = new ExitFair(fund, IERC7984ERC20Wrapper(address(cusdc)));

        usdc.mint(fund, FUND_USDC);
        vm.prank(fund);
        usdc.approve(address(exitFair), type(uint256).max);
    }

    // ---------------------------------------------------------------------------------------------
    // Setup helpers
    // ---------------------------------------------------------------------------------------------

    function _addVictim(string memory label, uint64 claimSize) internal {
        (address a, uint256 k) = makeAddrAndKey(label);
        victims.push(a);
        victimKeys.push(k);
        claims.push(claimSize);
    }

    function _proof(uint256 i) internal view returns (bytes32[] memory) {
        return TestMerkle.proof(leaves1, i);
    }

    function _proof2(uint256 i) internal view returns (bytes32[] memory) {
        for (uint256 k = 0; k < leaves2Victim.length; ++k) {
            if (leaves2Victim[k] == i) return TestMerkle.proof(leaves2, k);
        }
        revert("not in root 2");
    }

    function _open(bytes32 root, uint8 cap, uint64 addedBudget) internal returns (uint256 r) {
        vm.prank(fund);
        r = exitFair.openRound(root, cap, uint64(block.timestamp + 7 days), addedBudget);
    }

    function _deadline() internal view returns (uint64 dl) {
        (,, dl,) = exitFair.roundInfo(exitFair.currentRoundId());
    }

    /// @dev Joins with a root-1 proof.
    function _join(uint256 i, uint8 minBucket) internal {
        _joinWith(i, minBucket, _proof(i));
    }

    /// @dev Joins with a root-2 proof.
    function _join2(uint256 i, uint8 minBucket) internal {
        _joinWith(i, minBucket, _proof2(i));
    }

    function _joinWith(uint256 i, uint8 minBucket, bytes32[] memory p) internal {
        address v = victims[i];
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(minBucket, address(exitFair), v);
        vm.prank(v);
        exitFair.join(claims[i], p, enc, inputProof);
    }

    /// @dev The spec's Round 1: Ada@2 (10c), Ben@4 (20c), Chi@8 (40c), Dee@encrypted 0, Eli@6 (30c).
    function _joinSpecFive() internal {
        _join(ADA, 2);
        _join(BEN, 4);
        _join(CHI, 8);
        _join(DEE, 0);
        _join(ELI, 6);
    }

    function _close() internal {
        vm.warp(_deadline());
        vm.prank(keeper);
        exitFair.closeRound();
    }

    /// @dev Public decryption of the winner (KMS proof from the cleartext stack) and finalizePrice by a keeper.
    function _finalize() internal returns (uint8 winner) {
        euint8 h = exitFair.getRound(exitFair.currentRoundId()).winnerHandle;
        bytes memory proof;
        (winner, proof) = decryptPublicWithSignatures(h);
        vm.prank(keeper);
        exitFair.finalizePrice(winner, proof);
    }

    function _closeAndFinalize() internal returns (uint8 winner) {
        _close();
        winner = _finalize();
    }

    function _settleAll(uint256 batch) internal {
        uint256 r = exitFair.currentRoundId();
        while (exitFair.roundState(r) == ExitFair.RoundState.Settling) {
            vm.prank(keeper);
            exitFair.settleBatch(batch);
        }
    }

    function _rebuildAll(uint256 batch) internal {
        uint256 r = exitFair.currentRoundId();
        while (exitFair.getRound(r).rebuildCursor < exitFair.participantCount()) {
            vm.prank(keeper);
            exitFair.rebuildBatch(batch);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Read helpers
    // ---------------------------------------------------------------------------------------------

    /// @dev Contract-side view of all 8 totals of `r` (the contract is the only ACL holder; plaintextOf reads the
    ///      cleartext stack directly, which is how the contract's own FHE ops see them).
    function _totals(uint256 r) internal returns (uint64[9] memory t) {
        for (uint8 b = 1; b <= 8; ++b) {
            euint64 h = exitFair.bucketTotal(r, b);
            assertTrue(acl.isAllowed(euint64.unwrap(h), address(exitFair)), "contract must hold bucket total");
            t[b] = plaintextOf(h);
        }
    }

    function _totals() internal returns (uint64[9] memory) {
        return _totals(exitFair.currentRoundId());
    }

    function _budget() internal returns (uint64) {
        euint64 h = exitFair.budgetHandle();
        assertTrue(acl.isAllowed(euint64.unwrap(h), address(exitFair)), "contract must hold budget");
        return plaintextOf(h);
    }

    /// @dev Victim `i` user-decrypts their own remaining claim / minimum / last payout / cUSDC balance.
    function _rem(uint256 i) internal returns (uint64) {
        return decrypt(exitFair.remainingClaimOf(victims[i]), address(exitFair), victimKeys[i]);
    }

    function _min(uint256 i) internal returns (uint8) {
        return decrypt(exitFair.minBucketOf(victims[i]), address(exitFair), victimKeys[i]);
    }

    function _lastPayout(uint256 i) internal returns (uint64) {
        return decrypt(exitFair.lastPayoutOf(victims[i]), address(exitFair), victimKeys[i]);
    }

    function _cbal(uint256 i) internal returns (uint64) {
        return decrypt(cusdc.confidentialBalanceOf(victims[i]), address(cusdc), victimKeys[i]);
    }

    // External wrappers so vm.expectRevert targets exactly the framework's decryption call.
    function extDecrypt8(euint8 h, uint256 key) external returns (uint8) {
        return decrypt(h, address(exitFair), key);
    }

    function extDecrypt64(euint64 h, uint256 key) external returns (uint64) {
        return decrypt(h, address(exitFair), key);
    }

    function extDecryptPublic64(euint64 h) external returns (uint64) {
        return decryptPublic(h);
    }

    function _expectUserDenied(bytes32 handle, address user) internal {
        vm.expectRevert(
            abi.encodeWithSelector(ICleartextErrors.CleartextErrorUserNotAuthorizedForDecrypt.selector, handle, user)
        );
    }

    /// @dev Asserts a handle is ACL-allowed to ExitFair ONLY: not the fund, an outsider, any victim, nor public;
    ///      and that user decryption by the fund / a victim / an outsider and public decryption are refused.
    function _assertContractOnly(euint64 h, string memory what) internal {
        bytes32 raw = euint64.unwrap(h);
        assertTrue(acl.isAllowed(raw, address(exitFair)), what);
        assertFalse(acl.isAllowed(raw, fund), what);
        assertFalse(acl.isAllowed(raw, outsider), what);
        assertFalse(acl.isAllowed(raw, keeper), what);
        for (uint256 i = 0; i < victims.length; ++i) {
            assertFalse(acl.isAllowed(raw, victims[i]), what);
        }
        assertFalse(acl.isAllowedForDecryption(raw), what);

        _expectUserDenied(raw, fund);
        this.extDecrypt64(h, fundKey);
        _expectUserDenied(raw, victims[ADA]);
        this.extDecrypt64(h, victimKeys[ADA]);
        _expectUserDenied(raw, outsider);
        this.extDecrypt64(h, outsiderKey);
        vm.expectRevert(
            abi.encodeWithSelector(ICleartextErrors.CleartextErrorHandleNotAllowedForPublicDecryption.selector, raw)
        );
        this.extDecryptPublic64(h);
    }

    /// @dev Asserts victim `i` alone (plus the contract) can read `h`; another victim, fund, outsider cannot.
    function _assertVictimOnly64(euint64 h, uint256 i, string memory what) internal {
        bytes32 raw = euint64.unwrap(h);
        assertTrue(acl.isAllowed(raw, address(exitFair)), what);
        assertTrue(acl.isAllowed(raw, victims[i]), what);
        assertFalse(acl.isAllowedForDecryption(raw), what);
        uint256 other = i == ADA ? BEN : ADA;
        address[3] memory others = [victims[other], fund, outsider];
        uint256[3] memory otherKeys = [victimKeys[other], fundKey, outsiderKey];
        for (uint256 k = 0; k < 3; ++k) {
            assertFalse(acl.isAllowed(raw, others[k]), what);
            _expectUserDenied(raw, others[k]);
            this.extDecrypt64(h, otherKeys[k]);
        }
    }

    /// @dev Performs `data` on `target` as `sender`, asserts it reverts, and returns the raw revert data.
    function _revertData(address target, address sender, bytes memory data) internal returns (bytes memory err) {
        vm.prank(sender);
        bool ok;
        (ok, err) = target.call(data);
        assertFalse(ok, "call must revert");
    }

    /// @dev Decodes `Err(address)` revert data, asserting the selector and the exact 4 + 32 byte length.
    function _decodeAddressError(bytes memory err, bytes4 selector) internal pure returns (address a) {
        assertEq(err.length, 36, "Err(address) revert data length");
        assertEq(bytes4(err), selector, "revert selector");
        assembly ("memory-safe") {
            a := mload(add(err, 36))
        }
    }

    function _inputVerifier() internal view returns (ISignerSet) {
        return ISignerSet(IExecutorAddresses(fhevm.protocol().executor).getInputVerifierAddress());
    }

    function _kmsVerifier() internal view returns (ISignerSet) {
        return ISignerSet(fhevm.protocol().kmsVerifier);
    }

    function _exitFairLogs(Vm.Log[] memory all) internal view returns (Vm.Log[] memory mine) {
        uint256 n;
        for (uint256 j = 0; j < all.length; ++j) {
            if (all[j].emitter == address(exitFair)) ++n;
        }
        mine = new Vm.Log[](n);
        n = 0;
        for (uint256 j = 0; j < all.length; ++j) {
            if (all[j].emitter == address(exitFair)) mine[n++] = all[j];
        }
    }
}
