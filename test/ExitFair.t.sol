// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/console.sol";
import {Vm} from "forge-std/Vm.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {ICleartextErrors} from "@fhevm/forge/ICleartextErrors.sol";
import {euint8, euint64, externalEuint8} from "encrypted-types/EncryptedTypes.sol";

import {ExitFair} from "../src/ExitFair.sol";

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

contract ExitFairTest is TestFhevm {
    // Claim sizes in $0.0001 units.
    uint64 internal constant ADA_CLAIM = 20_000_000; // $2,000
    uint64 internal constant BEN_CLAIM = 10_000_000; // $1,000
    uint64 internal constant CHI_CLAIM = 30_000_000; // $3,000
    uint64 internal constant DEE_CLAIM = 5_000_000; // $500
    uint64 internal constant EVE_CLAIM = 7_000_000; // $700
    uint64 internal constant FAY_CLAIM = 4_000_000; // $400
    uint64 internal constant GUS_CLAIM = ADA_CLAIM; // same claim as Ada, used for the event-leak comparison

    // Live BSC Testnet HCULimit v0.5.0 (0x7bDfa66E82659de3e47C6bc69E97B82f7142441E).
    uint256 internal constant MAX_HCU_PER_TX = 20_000_000;
    uint256 internal constant MAX_HCU_DEPTH_PER_TX = 5_000_000;

    ExitFair internal exitFair;
    IACL internal acl;

    address internal fund;
    uint256 internal fundKey;
    address internal outsider;
    uint256 internal outsiderKey;

    address[] internal victims;
    uint256[] internal victimKeys;
    uint64[] internal claims;
    bytes32[] internal leaves;
    bytes32 internal merkleRoot;

    uint256 internal constant ADA = 0;
    uint256 internal constant BEN = 1;
    uint256 internal constant CHI = 2;
    uint256 internal constant DEE = 3;
    uint256 internal constant EVE = 4;
    uint256 internal constant FAY = 5;
    uint256 internal constant GUS = 6;

    uint64 internal deadline;

    function setUp() public override {
        super.setUp();
        (fund, fundKey) = makeAddrAndKey("fund");
        (outsider, outsiderKey) = makeAddrAndKey("outsider");

        _addVictim("ada", ADA_CLAIM);
        _addVictim("ben", BEN_CLAIM);
        _addVictim("chi", CHI_CLAIM);
        _addVictim("dee", DEE_CLAIM);
        _addVictim("eve", EVE_CLAIM);
        _addVictim("fay", FAY_CLAIM);
        _addVictim("gus", GUS_CLAIM);
        merkleRoot = TestMerkle.root(leaves);

        acl = IACL(fhevm.protocol().acl);
        exitFair = new ExitFair(fund);

        deadline = uint64(block.timestamp + 7 days);
        vm.prank(fund);
        exitFair.openRound(merkleRoot, 8, deadline);
    }

    // ---------------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------------

    function _addVictim(string memory label, uint64 claimSize) internal {
        (address a, uint256 k) = makeAddrAndKey(label);
        victims.push(a);
        victimKeys.push(k);
        claims.push(claimSize);
        leaves.push(TestMerkle.leaf(a, claimSize));
    }

    function _proof(uint256 i) internal view returns (bytes32[] memory) {
        return TestMerkle.proof(leaves, i);
    }

    function _join(uint256 i, uint8 minBucket) internal {
        address v = victims[i];
        bytes32[] memory p = _proof(i);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(minBucket, address(exitFair), v);
        vm.prank(v);
        exitFair.join(claims[i], p, enc, inputProof);
    }

    /// @dev Contract-side view of all 8 totals (the contract is the only ACL holder; plaintextOf reads the
    ///      cleartext stack directly, which is how the contract's own later FHE ops would see them).
    function _totals() internal returns (uint64[9] memory t) {
        uint256 r = exitFair.currentRoundId();
        for (uint8 b = 1; b <= 8; ++b) {
            euint64 h = exitFair.bucketTotal(r, b);
            assertTrue(acl.isAllowed(euint64.unwrap(h), address(exitFair)), "contract must hold bucket total");
            t[b] = plaintextOf(h);
        }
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

    // ---------------------------------------------------------------------------------------------
    // 1. Exact bucket totals
    // ---------------------------------------------------------------------------------------------

    function test_BucketTotals_AdaBenChi() public {
        _join(ADA, 2); // 10c
        _join(BEN, 4); // 20c
        _join(CHI, 8); // 40c

        uint64[9] memory t = _totals();
        assertEq(t[1], 0, "b1");
        assertEq(t[2], 20_000_000, "b2");
        assertEq(t[3], 20_000_000, "b3");
        for (uint8 b = 4; b <= 7; ++b) {
            assertEq(t[b], 30_000_000, "b4..b7");
        }
        assertEq(t[8], 60_000_000, "b8");
        assertEq(exitFair.participants(1), 3);
    }

    function test_OpenRound_TotalsStartAtEncryptedZero() public {
        uint64[9] memory t = _totals();
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(t[b], 0);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // 2. Invalid minimums are sanitised to 255 and add nothing
    // ---------------------------------------------------------------------------------------------

    function _assertSanitised(uint256 i, uint8 submitted) internal {
        _join(ADA, 2); // non-empty baseline
        uint64[9] memory before = _totals();

        _join(i, submitted);

        uint64[9] memory afterT = _totals();
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(afterT[b], before[b], "invalid minimum must add 0 to every bucket");
        }
        assertEq(decrypt(exitFair.minBucketOf(victims[i]), address(exitFair), victimKeys[i]), 255, "stored as 255");
        assertEq(decrypt(exitFair.remainingClaimOf(victims[i]), address(exitFair), victimKeys[i]), claims[i]);
        assertTrue(exitFair.hasJoined(1, victims[i]));
    }

    function test_Sanitise_Zero() public {
        _assertSanitised(DEE, 0);
    }

    function test_Sanitise_Nine() public {
        _assertSanitised(EVE, 9);
    }

    function test_Sanitise_255() public {
        _assertSanitised(FAY, 255);
    }

    function testFuzz_Sanitise_OutOfRange(uint8 submitted) public {
        vm.assume(submitted == 0 || submitted > 8);
        _assertSanitised(DEE, submitted);
    }

    function testFuzz_ValidMinimum_FillsExactBuckets(uint8 submitted) public {
        submitted = uint8(bound(submitted, 1, 8));
        _join(BEN, submitted);
        uint64[9] memory t = _totals();
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(t[b], b >= submitted ? BEN_CLAIM : 0);
        }
        assertEq(decrypt(exitFair.minBucketOf(victims[BEN]), address(exitFair), victimKeys[BEN]), submitted);
    }

    // ---------------------------------------------------------------------------------------------
    // 3. Duplicate join
    // ---------------------------------------------------------------------------------------------

    function test_DuplicateJoin_Reverts() public {
        _join(ADA, 2);
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(5, address(exitFair), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.AlreadyJoined.selector, uint256(1), victims[ADA]));
        exitFair.join(ADA_CLAIM, p, enc, inputProof);
    }

    // ---------------------------------------------------------------------------------------------
    // 4. Merkle proof binding
    // ---------------------------------------------------------------------------------------------

    function test_SomeoneElsesProof_Reverts() public {
        // Ben replays Ada's valid (address, claim, proof) triple.
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[BEN]);
        vm.prank(victims[BEN]);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(ADA_CLAIM, p, enc, inputProof);
    }

    function test_WrongClaimSize_Reverts() public {
        // Ada uses her own proof but inflates her claim.
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(ADA_CLAIM + 1, p, enc, inputProof);
    }

    function test_GarbageProof_Reverts() public {
        bytes32[] memory p = new bytes32[](3);
        p[0] = keccak256("garbage-0");
        p[1] = keccak256("garbage-1");
        p[2] = keccak256("garbage-2");
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(ADA_CLAIM, p, enc, inputProof);
    }

    function test_EmptyProof_Reverts() public {
        bytes32[] memory p = new bytes32[](0);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(ADA_CLAIM, p, enc, inputProof);
    }

    function test_Outsider_Reverts() public {
        // Outsider tries Ada's proof and claim, and an arbitrary claim with an empty proof.
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), outsider);
        vm.prank(outsider);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(ADA_CLAIM, p, enc, inputProof);

        vm.prank(outsider);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(1_000_000, new bytes32[](0), enc, inputProof);
        assertEq(exitFair.participants(1), 0);
    }

    function test_CrossWalletEncryptedInput_Reverts() public {
        // Ben submits his own valid (claim, proof) but replays an encrypted minimum bound to Ada.
        uint256 round = exitFair.currentRoundId();
        uint256 participantsBefore = exitFair.participants(round);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[ADA]);
        bytes32[] memory p = _proof(BEN);
        vm.prank(victims[BEN]);
        vm.expectRevert();
        exitFair.join(BEN_CLAIM, p, enc, inputProof);
        assertFalse(exitFair.hasJoined(round, victims[BEN]), "ben must not be joined");
        assertEq(exitFair.participants(round), participantsBefore, "participants unchanged");
    }

    // ---------------------------------------------------------------------------------------------
    // 5. ACL privacy
    // ---------------------------------------------------------------------------------------------

    function test_ACL_BucketTotals_ContractOnly() public {
        _join(ADA, 2);
        _join(BEN, 4);
        _join(CHI, 8);

        for (uint8 b = 1; b <= 8; ++b) {
            euint64 h = exitFair.bucketTotal(1, b);
            bytes32 raw = euint64.unwrap(h);
            assertTrue(acl.isAllowed(raw, address(exitFair)), "contract allowed");
            assertFalse(acl.isAllowed(raw, fund), "fund NOT allowed");
            assertFalse(acl.isAllowed(raw, outsider), "outsider NOT allowed");
            for (uint256 i = 0; i < victims.length; ++i) {
                assertFalse(acl.isAllowed(raw, victims[i]), "victim NOT allowed");
            }
            assertFalse(acl.isAllowedForDecryption(raw), "NOT publicly decryptable");
        }

        // Framework decryption attempts are refused with the ACL's not-authorised error.
        euint64 h8 = exitFair.bucketTotal(1, 8);
        bytes32 raw8 = euint64.unwrap(h8);
        _expectUserDenied(raw8, fund);
        this.extDecrypt64(h8, fundKey);
        for (uint256 i = 0; i < victims.length; ++i) {
            _expectUserDenied(raw8, victims[i]);
            this.extDecrypt64(h8, victimKeys[i]);
        }
        _expectUserDenied(raw8, outsider);
        this.extDecrypt64(h8, outsiderKey);
        vm.expectRevert(
            abi.encodeWithSelector(ICleartextErrors.CleartextErrorHandleNotAllowedForPublicDecryption.selector, raw8)
        );
        this.extDecryptPublic64(h8);
    }

    function test_ACL_VictimPrivateState() public {
        _join(ADA, 2);
        _join(BEN, 4);

        euint8 adaMin = exitFair.minBucketOf(victims[ADA]);
        euint64 adaRem = exitFair.remainingClaimOf(victims[ADA]);

        // Ada can user-decrypt her own state.
        assertEq(decrypt(adaMin, address(exitFair), victimKeys[ADA]), 2);
        assertEq(decrypt(adaRem, address(exitFair), victimKeys[ADA]), ADA_CLAIM);

        // ACL: only the contract and Ada.
        assertTrue(acl.isAllowed(euint8.unwrap(adaMin), address(exitFair)));
        assertTrue(acl.isAllowed(euint8.unwrap(adaMin), victims[ADA]));
        assertTrue(acl.isAllowed(euint64.unwrap(adaRem), victims[ADA]));
        address[3] memory others = [victims[BEN], fund, outsider];
        for (uint256 i = 0; i < others.length; ++i) {
            assertFalse(acl.isAllowed(euint8.unwrap(adaMin), others[i]), "minBucket leaked");
            assertFalse(acl.isAllowed(euint64.unwrap(adaRem), others[i]), "remainingClaim leaked");
        }
        assertFalse(acl.isAllowedForDecryption(euint8.unwrap(adaMin)), "minBucket public");
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(adaRem)), "remainingClaim public");

        // Another victim, the fund and an outsider cannot user-decrypt Ada's minimum.
        uint256[3] memory otherKeys = [victimKeys[BEN], fundKey, outsiderKey];
        for (uint256 i = 0; i < otherKeys.length; ++i) {
            _expectUserDenied(euint8.unwrap(adaMin), others[i]);
            this.extDecrypt8(adaMin, otherKeys[i]);
            _expectUserDenied(euint64.unwrap(adaRem), others[i]);
            this.extDecrypt64(adaRem, otherKeys[i]);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // 6. Joined event leaks nothing
    // ---------------------------------------------------------------------------------------------

    function test_JoinedEvent_ExactFields() public {
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[ADA]);
        vm.expectEmit(true, true, true, true, address(exitFair));
        emit ExitFair.Joined(1, victims[ADA], ADA_CLAIM);
        vm.prank(victims[ADA]);
        exitFair.join(ADA_CLAIM, p, enc, inputProof);
    }

    function _joinAndCaptureLogs(uint256 i, uint8 minBucket) internal returns (Vm.Log[] memory mine) {
        address v = victims[i];
        bytes32[] memory p = _proof(i);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(minBucket, address(exitFair), v);
        vm.recordLogs();
        vm.prank(v);
        exitFair.join(claims[i], p, enc, inputProof);
        Vm.Log[] memory all = vm.getRecordedLogs();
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

    function test_JoinedEvent_IdenticalForBucket2And8() public {
        Vm.Log[] memory a = _joinAndCaptureLogs(ADA, 2); // Ada: 20_000_000 units, min bucket 2
        Vm.Log[] memory g = _joinAndCaptureLogs(GUS, 8); // Gus: 20_000_000 units, min bucket 8

        // Exactly one log from ExitFair per join: Joined(roundId, victim, claimSize).
        assertEq(a.length, 1, "ada: exactly one ExitFair log");
        assertEq(g.length, 1, "gus: exactly one ExitFair log");
        bytes32 sig = keccak256("Joined(uint256,address,uint64)");
        for (uint256 k = 0; k < 2; ++k) {
            Vm.Log memory l = k == 0 ? a[0] : g[0];
            assertEq(l.topics.length, 3);
            assertEq(l.topics[0], sig);
            assertEq(l.topics[1], bytes32(uint256(1)));
            assertEq(l.data, abi.encode(uint64(ADA_CLAIM)));
        }
        assertEq(a[0].topics[2], bytes32(uint256(uint160(victims[ADA]))));
        assertEq(g[0].topics[2], bytes32(uint256(uint160(victims[GUS]))));

        // Nothing depending on the minimum: same signature, same round topic, byte-identical data.
        assertEq(a[0].topics[0], g[0].topics[0]);
        assertEq(a[0].topics[1], g[0].topics[1]);
        assertEq(keccak256(a[0].data), keccak256(g[0].data));
    }

    // ---------------------------------------------------------------------------------------------
    // 7. Round state
    // ---------------------------------------------------------------------------------------------

    function test_JoinAfterDeadline_Reverts() public {
        vm.warp(deadline);
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.DeadlinePassed.selector, uint256(1), deadline));
        exitFair.join(ADA_CLAIM, p, enc, inputProof);
    }

    function test_JoinNoRound_Reverts() public {
        ExitFair fresh = new ExitFair(fund);
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(fresh), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(ExitFair.NoOpenRound.selector);
        fresh.join(ADA_CLAIM, p, enc, inputProof);
    }

    function test_OpenRound_OnlyFund() public {
        vm.warp(deadline);
        vm.prank(outsider);
        vm.expectRevert(ExitFair.NotFund.selector);
        exitFair.openRound(merkleRoot, 8, deadline + 1 days);
    }

    function test_OpenRound_Validation() public {
        vm.warp(deadline);
        vm.startPrank(fund);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidPriceCap.selector, uint8(0)));
        exitFair.openRound(merkleRoot, 0, deadline + 1 days);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidPriceCap.selector, uint8(9)));
        exitFair.openRound(merkleRoot, 9, deadline + 1 days);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidDeadline.selector, deadline));
        exitFair.openRound(merkleRoot, 8, deadline);
        vm.expectRevert(ExitFair.InvalidMerkleRoot.selector);
        exitFair.openRound(bytes32(0), 8, deadline + 1 days);
        vm.stopPrank();
    }

    function test_OpenRound_WhileOpen_Reverts() public {
        vm.prank(fund);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.RoundStillOpen.selector, uint256(1)));
        exitFair.openRound(merkleRoot, 8, deadline + 1 days);
    }

    function test_SecondRound_FreshTotalsAndJoinFlags() public {
        _join(ADA, 2);
        vm.warp(deadline);
        vm.prank(fund);
        uint256 r2 = exitFair.openRound(merkleRoot, 4, deadline + 7 days);
        assertEq(r2, 2);
        assertFalse(exitFair.hasJoined(2, victims[ADA]));
        assertTrue(exitFair.hasJoined(1, victims[ADA]));
        uint64[9] memory t = _totals();
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(t[b], 0);
        }
        (bytes32 root, uint8 cap, uint64 dl, uint32 count) = exitFair.roundInfo(2);
        assertEq(root, merkleRoot);
        assertEq(cap, 4);
        assertEq(dl, deadline + 7 days);
        assertEq(count, 0);
    }

    function test_BucketTotal_InvalidIndex_Reverts() public {
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidBucket.selector, uint8(0)));
        exitFair.bucketTotal(1, 0);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidBucket.selector, uint8(9)));
        exitFair.bucketTotal(1, 9);
    }

    // ---------------------------------------------------------------------------------------------
    // 8. HCU measurement
    // ---------------------------------------------------------------------------------------------

    function test_HCU_OneJoin() public {
        _join(ADA, 2); // warm: buckets already non-trivial

        address v = victims[CHI];
        bytes32[] memory p = _proof(CHI);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(8, address(exitFair), v);

        resetHCU();
        vm.prank(v);
        exitFair.join(CHI_CLAIM, p, enc, inputProof);
        FhevmHCUMeter memory hcu = lastHCU();

        console.log("join() HCU total (transaction):", hcu.transaction);
        console.log("join() HCU depth (maxHandle):  ", hcu.maxHandle);
        console.log("limit HCU per tx:              ", MAX_HCU_PER_TX);
        console.log("limit HCU depth per tx:        ", MAX_HCU_DEPTH_PER_TX);

        assertGt(hcu.transaction, 0, "meter must register FHE work");
        assertLt(hcu.transaction, MAX_HCU_PER_TX, "join exceeds BSC Testnet HCU per-tx limit");
        assertLt(hcu.maxHandle, MAX_HCU_DEPTH_PER_TX, "join exceeds BSC Testnet HCU depth limit");
    }

    function test_HCU_OpenRound() public {
        vm.warp(deadline);
        resetHCU();
        vm.prank(fund);
        exitFair.openRound(merkleRoot, 8, deadline + 7 days);
        FhevmHCUMeter memory hcu = lastHCU();
        console.log("openRound() HCU total:", hcu.transaction);
        console.log("openRound() HCU depth:", hcu.maxHandle);
        assertLt(hcu.transaction, MAX_HCU_PER_TX);
        assertLt(hcu.maxHandle, MAX_HCU_DEPTH_PER_TX);
    }
}
