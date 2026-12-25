// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Vm} from "forge-std/Vm.sol";
import {euint8, euint64, externalEuint8} from "encrypted-types/EncryptedTypes.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ExitFair} from "../src/ExitFair.sol";
import {IInputVerifier} from "@fhevm/forge/interfaces/IInputVerifier.sol";
import {ExitFairBase, TestMerkle, ISignerSet} from "./ExitFairBase.t.sol";

/// @notice Step 1 join() tests, adapted to Step 2 (one join per victim ever, constructor with cUSDC, budget arg).
contract ExitFairJoinTest is ExitFairBase {
    uint64 internal deadline;

    function setUp() public override {
        super.setUp();
        deadline = uint64(block.timestamp + 7 days);
        vm.prank(fund);
        exitFair.openRound(root1, 8, deadline, 0);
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
        assertEq(exitFair.participantCount(), 3);
        assertEq(exitFair.participantList(0), victims[ADA]);
        assertEq(exitFair.participantList(2), victims[CHI]);
        assertEq(exitFair.totalClaimUnits(), 60_000_000);
    }

    function test_OpenRound_TotalsStartAtEncryptedZero() public {
        uint64[9] memory t = _totals();
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(t[b], 0);
        }
        assertEq(_budget(), 0, "no budget added");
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
        assertEq(_min(i), 255, "stored as 255");
        assertEq(_rem(i), claims[i]);
        assertTrue(exitFair.hasEverJoined(victims[i]));
    }

    function test_Sanitise_Zero() public {
        _assertSanitised(DEE, 0);
    }

    function test_Sanitise_Nine() public {
        _assertSanitised(ELI, 9);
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
        assertEq(_min(BEN), submitted);
    }

    // ---------------------------------------------------------------------------------------------
    // 3. Duplicate join
    // ---------------------------------------------------------------------------------------------

    function test_DuplicateJoin_Reverts() public {
        _join(ADA, 2);
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(5, address(exitFair), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.AlreadyJoined.selector, victims[ADA]));
        exitFair.join(ADA_CLAIM, p, enc, inputProof);
        assertEq(exitFair.participantCount(), 1, "pushed once");
    }

    // ---------------------------------------------------------------------------------------------
    // 4. Merkle proof binding
    // ---------------------------------------------------------------------------------------------

    function test_SomeoneElsesProof_Reverts() public {
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[BEN]);
        vm.prank(victims[BEN]);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(ADA_CLAIM, p, enc, inputProof);
    }

    function test_WrongClaimSize_Reverts() public {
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
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), outsider);
        vm.prank(outsider);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(ADA_CLAIM, p, enc, inputProof);

        vm.prank(outsider);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(1_000_000, new bytes32[](0), enc, inputProof);
        assertEq(exitFair.participantCount(), 0);
    }

    function test_Root2VictimCannotUseRoot1() public {
        // Hal is only listed in root 2; round 1 uses root 1.
        bytes32[] memory p = _proof2(HAL);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[HAL]);
        vm.prank(victims[HAL]);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(HAL_CLAIM, p, enc, inputProof);
    }

    function test_CrossWalletEncryptedInput_Reverts() public {
        // Ben submits his own valid (claim, proof) but replays an encrypted minimum bound to Ada. The input proof's
        // coprocessor signature covers (handles, contract, user = Ada); the InputVerifier rebuilds the EIP-712
        // digest with user = Ben, recovers a different address and reverts InvalidSigner(recovered).
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[ADA]);
        bytes32[] memory p = _proof(BEN);
        bytes memory callData = abi.encodeCall(ExitFair.join, (BEN_CLAIM, p, enc, inputProof));

        bytes memory err = _revertData(address(exitFair), victims[BEN], callData);
        address recovered = _decodeAddressError(err, IInputVerifier.InvalidSigner.selector);
        ISignerSet iv = _inputVerifier();
        assertFalse(iv.isSigner(recovered), "recovered address is NOT a coprocessor signer");
        assertTrue(recovered != address(0));

        // Replay with the EXACT revert data (selector + recovered signer).
        vm.prank(victims[BEN]);
        vm.expectRevert(abi.encodeWithSelector(IInputVerifier.InvalidSigner.selector, recovered));
        exitFair.join(BEN_CLAIM, p, enc, inputProof);

        // Control: the same input submitted by Ada (the bound user) is accepted.
        bytes32[] memory pa = _proof(ADA);
        vm.prank(victims[ADA]);
        exitFair.join(ADA_CLAIM, pa, enc, inputProof);

        assertFalse(exitFair.hasEverJoined(victims[BEN]), "ben must not be joined");
        assertEq(exitFair.participantCount(), 1, "only Ada joined");
    }

    // ---------------------------------------------------------------------------------------------
    // 5. ACL privacy
    // ---------------------------------------------------------------------------------------------

    function test_ACL_BucketTotalsAndBudget_ContractOnly() public {
        _join(ADA, 2);
        _join(BEN, 4);
        _join(CHI, 8);
        for (uint8 b = 1; b <= 8; ++b) {
            _assertContractOnly(exitFair.bucketTotal(1, b), "bucket total must be contract-only");
        }
        _assertContractOnly(exitFair.budgetHandle(), "budget must be contract-only");
    }

    function test_ACL_VictimPrivateState() public {
        _join(ADA, 2);
        _join(BEN, 4);

        euint8 adaMin = exitFair.minBucketOf(victims[ADA]);
        euint64 adaRem = exitFair.remainingClaimOf(victims[ADA]);
        assertEq(_min(ADA), 2);
        assertEq(_rem(ADA), ADA_CLAIM);

        assertTrue(acl.isAllowed(euint8.unwrap(adaMin), address(exitFair)));
        assertTrue(acl.isAllowed(euint8.unwrap(adaMin), victims[ADA]));
        assertFalse(acl.isAllowedForDecryption(euint8.unwrap(adaMin)), "minBucket public");
        address[3] memory others = [victims[BEN], fund, outsider];
        uint256[3] memory otherKeys = [victimKeys[BEN], fundKey, outsiderKey];
        for (uint256 i = 0; i < others.length; ++i) {
            assertFalse(acl.isAllowed(euint8.unwrap(adaMin), others[i]), "minBucket leaked");
            _expectUserDenied(euint8.unwrap(adaMin), others[i]);
            this.extDecrypt8(adaMin, otherKeys[i]);
        }
        _assertVictimOnly64(adaRem, ADA, "remainingClaim must be victim-only");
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

    function _joinAndCaptureLogs(uint256 i, uint8 minBucket) internal returns (Vm.Log[] memory all) {
        address v = victims[i];
        bytes32[] memory p = _proof(i);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(minBucket, address(exitFair), v);
        vm.recordLogs();
        vm.prank(v);
        exitFair.join(claims[i], p, enc, inputProof);
        all = vm.getRecordedLogs();
    }

    function test_JoinedEvent_IdenticalForBucket2And8() public {
        Vm.Log[] memory aAll = _joinAndCaptureLogs(ADA, 2); // Ada: 20_000_000 units, min bucket 2
        Vm.Log[] memory gAll = _joinAndCaptureLogs(GUS, 8); // Gus: 20_000_000 units, min bucket 8
        Vm.Log[] memory a = _exitFairLogs(aAll);
        Vm.Log[] memory g = _exitFairLogs(gAll);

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
        assertEq(keccak256(a[0].data), keccak256(g[0].data));

        // The whole transaction (FHEVM executor + ACL logs included) has the same shape for both minimums.
        assertEq(aAll.length, gAll.length, "same total log count");
        for (uint256 j = 0; j < aAll.length; ++j) {
            assertEq(aAll[j].emitter, gAll[j].emitter, "same emitter sequence");
            assertEq(aAll[j].topics[0], gAll[j].topics[0], "same event sequence");
        }
    }

    // ---------------------------------------------------------------------------------------------
    // 7. Round state & openRound validation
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
        ExitFair fresh = new ExitFair(fund, IERC7984ERC20Wrapper(address(cusdc)));
        bytes32[] memory p = _proof(ADA);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(fresh), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(ExitFair.NoOpenRound.selector);
        fresh.join(ADA_CLAIM, p, enc, inputProof);
    }

    function test_JoinAfterClose_Reverts() public {
        _join(ADA, 2);
        vm.warp(deadline);
        exitFair.closeRound(); // 1 participant -> cancelled
        bytes32[] memory p = _proof(BEN);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(exitFair), victims[BEN]);
        vm.prank(victims[BEN]);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Cancelled)
        );
        exitFair.join(BEN_CLAIM, p, enc, inputProof);
    }

    function test_Constructor_Validation() public {
        vm.expectRevert(ExitFair.ZeroAddress.selector);
        new ExitFair(address(0), IERC7984ERC20Wrapper(address(cusdc)));
        vm.expectRevert(ExitFair.ZeroAddress.selector);
        new ExitFair(fund, IERC7984ERC20Wrapper(address(0)));
        assertEq(address(exitFair.cUSDC()), address(cusdc));
        assertEq(address(exitFair.usdc()), address(usdc));
        assertEq(exitFair.fund(), fund);
    }

    function test_OpenRound_OnlyFund() public {
        vm.prank(outsider);
        vm.expectRevert(ExitFair.NotFund.selector);
        exitFair.openRound(root1, 8, deadline + 1 days, 0);
    }

    function test_OpenRound_Validation() public {
        ExitFair fresh = new ExitFair(fund, IERC7984ERC20Wrapper(address(cusdc)));
        vm.startPrank(fund);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidPriceCap.selector, uint8(0)));
        fresh.openRound(root1, 0, deadline, 0);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidPriceCap.selector, uint8(9)));
        fresh.openRound(root1, 9, deadline, 0);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidDeadline.selector, uint64(block.timestamp)));
        fresh.openRound(root1, 8, uint64(block.timestamp), 0);
        vm.expectRevert(ExitFair.InvalidMerkleRoot.selector);
        fresh.openRound(bytes32(0), 8, deadline, 0);
        vm.stopPrank();
    }

    function test_OpenRound_WhileOpen_Reverts() public {
        vm.prank(fund);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.PreviousRoundNotDone.selector, uint256(1), ExitFair.RoundState.Open)
        );
        exitFair.openRound(root1, 8, deadline + 1 days, 0);

        // Still refused after the deadline while the round has not been closed.
        vm.warp(deadline + 1);
        vm.prank(fund);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.PreviousRoundNotDone.selector, uint256(1), ExitFair.RoundState.Open)
        );
        exitFair.openRound(root1, 8, deadline + 1 days, 0);
    }

    function test_OpenRound_WithoutApproval_Reverts() public {
        ExitFair fresh = new ExitFair(fund, IERC7984ERC20Wrapper(address(cusdc)));
        vm.prank(fund);
        vm.expectPartialRevert(IERC20Errors.ERC20InsufficientAllowance.selector);
        fresh.openRound(root1, 8, deadline, 1);
    }

    function test_OpenRound_BudgetOverflow_Reverts() public {
        // Cumulative public budget is capped at type(uint64).max (the encrypted budget is a euint64).
        ExitFair fresh = new ExitFair(fund, IERC7984ERC20Wrapper(address(cusdc)));
        usdc.mint(fund, type(uint64).max);
        vm.startPrank(fund);
        usdc.approve(address(fresh), type(uint256).max);
        fresh.openRound(root1, 8, deadline, type(uint64).max - 1);
        vm.warp(deadline);
        fresh.closeRound(); // 0 participants -> Cancelled
        vm.expectRevert(ExitFair.BudgetOverflow.selector);
        fresh.openRound(root1, 8, deadline + 7 days, 2);
        vm.stopPrank();
        assertEq(fresh.totalBudgetAdded(), type(uint64).max - 1);
    }

    function test_Join_ClaimCapExceeded_Reverts() public {
        ExitFair fresh = new ExitFair(fund, IERC7984ERC20Wrapper(address(cusdc)));
        uint64 cap = fresh.MAX_TOTAL_CLAIM_UNITS();
        // Two-leaf tree: outsider with cap + 1 units (rejected), keeper with exactly cap units (accepted).
        bytes32[] memory lv = new bytes32[](2);
        lv[0] = TestMerkle.leaf(outsider, cap + 1);
        lv[1] = TestMerkle.leaf(keeper, cap);
        vm.prank(fund);
        fresh.openRound(TestMerkle.root(lv), 8, deadline, 0);

        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(2, address(fresh), outsider);
        bytes32[] memory p0 = TestMerkle.proof(lv, 0);
        vm.prank(outsider);
        vm.expectRevert(ExitFair.ClaimCapExceeded.selector);
        fresh.join(cap + 1, p0, enc, inputProof);

        (enc, inputProof) = encryptUint8(2, address(fresh), keeper);
        bytes32[] memory p1 = TestMerkle.proof(lv, 1);
        vm.prank(keeper);
        fresh.join(cap, p1, enc, inputProof);
        assertEq(fresh.totalClaimUnits(), cap);
    }

    function test_BucketTotal_InvalidIndex_Reverts() public {
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidBucket.selector, uint8(0)));
        exitFair.bucketTotal(1, 0);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.InvalidBucket.selector, uint8(9)));
        exitFair.bucketTotal(1, 9);
    }

    function test_MaxTotalClaimUnits_Bound() public view {
        // total * 40 (top price) must fit in uint64 so FHE.mul never wraps.
        uint256 cap = exitFair.MAX_TOTAL_CLAIM_UNITS();
        assertLe(cap * 40, type(uint64).max);
        assertGt((cap + 1) * 40, type(uint64).max);
    }
}
