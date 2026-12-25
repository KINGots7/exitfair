// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {console} from "forge-std/console.sol";
import {Vm} from "forge-std/Vm.sol";
import {euint8, euint64, externalEuint8} from "encrypted-types/EncryptedTypes.sol";
import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

import {ExitFair} from "../src/ExitFair.sol";
import {ExitFairBase, ISignerSet} from "./ExitFairBase.t.sol";

/// @notice The reviewer's mandatory Step 2 fail list (test_Fail1..6) and exact scenarios (test_Scenario_*).
///         Participant order in the spec scenario is Ada(b2), Ben(b4), Chi(b8), Dee(enc 0), Eli(b6).
contract ExitFairReviewerTest is ExitFairBase {
    uint64 internal constant BUDGET_R1 = 700_000_000; // $700
    uint64 internal constant BUDGET_R2 = 300_000_000; // $300

    // ---------------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------------

    /// @dev Spec round 1 through settlement (clears at b4; Ada 400M, Ben 200M, leftover 100M).
    function _specRound1Settled() internal {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4);
        _settleAll(5);
    }

    /// @dev Settles exactly one participant (settleBatch(1)) and returns EVERY log recorded in that transaction.
    function _settleOneRecorded() internal returns (Vm.Log[] memory logs) {
        vm.recordLogs();
        vm.prank(keeper);
        exitFair.settleBatch(1);
        logs = vm.getRecordedLogs();
    }

    /// @dev Finds the cUSDC ConfidentialTransfer(from = ExitFair, to = v) in `logs`; returns its encrypted amount.
    function _transferTo(Vm.Log[] memory logs, address v) internal view returns (euint64 amount, uint256 count) {
        for (uint256 j = 0; j < logs.length; ++j) {
            Vm.Log memory l = logs[j];
            if (
                l.emitter == address(cusdc) && l.topics[0] == IERC7984.ConfidentialTransfer.selector
                    && l.topics[1] == bytes32(uint256(uint160(address(exitFair))))
                    && l.topics[2] == bytes32(uint256(uint160(v)))
            ) {
                amount = euint64.wrap(l.topics[3]);
                ++count;
            }
        }
    }

    /// @dev Same check as FHE.isPubliclyDecryptable (Impl: IACL(ACLAddress).isAllowedForDecryption(handle)). The
    ///      library reads the ACL address from the CALLER's storage, which a test contract never initialises, so
    ///      the identical ACL query is made directly against the stack's ACL.
    function _isPubliclyDecryptable(euint64 h) internal view returns (bool) {
        return acl.isAllowedForDecryption(euint64.unwrap(h));
    }

    function _isPubliclyDecryptable(euint8 h) internal view returns (bool) {
        return acl.isAllowedForDecryption(euint8.unwrap(h));
    }

    /// @dev (count, emitter order, topic0 sequence, topic count) of two whole transactions are identical.
    function _assertSameShape(Vm.Log[] memory a, Vm.Log[] memory b, uint256 n, string memory what) internal pure {
        for (uint256 j = 0; j < n; ++j) {
            assertEq(a[j].emitter, b[j].emitter, what);
            assertEq(a[j].topics.length, b[j].topics.length, what);
            assertEq(a[j].topics[0], b[j].topics[0], what);
        }
    }

    /// @dev Every bucket-total handle of every round so far (incl. a next round being rebuilt) and the budget
    ///      handle: ACL-allowed to ExitFair only, NOT publicly decryptable, and user/public decryption refused for
    ///      the fund, a victim and a random outsider.
    function _assertTotalsAndBudgetPrivate(string memory stage) internal {
        uint256 cur = exitFair.currentRoundId();
        uint256 last = cur;
        if (cur > 0 && exitFair.getRound(cur).rebuildCursor > 0) last = cur + 1;
        uint256 checked;
        for (uint256 r = 1; r <= last; ++r) {
            for (uint8 b = 1; b <= 8; ++b) {
                euint64 h = exitFair.bucketTotal(r, b);
                if (euint64.unwrap(h) == bytes32(0)) continue;
                assertFalse(_isPubliclyDecryptable(h), stage);
                _assertContractOnly(h, stage);
                ++checked;
            }
        }
        assertGt(checked, 0, "no bucket handles checked");
        euint64 bh = exitFair.budgetHandle();
        assertFalse(_isPubliclyDecryptable(bh), stage);
        _assertContractOnly(bh, stage);
    }

    // =============================================================================================
    // Fail 1: someone who exited in Round 1 receives strictly encrypted 0 in Round 2
    // =============================================================================================

    function test_Fail1_Round1ExiterGetsEncryptedZeroInRound2() public {
        _specRound1Settled();
        euint64 adaR1Payout = exitFair.lastPayoutOf(victims[ADA]);
        euint64 benR1Payout = exitFair.lastPayoutOf(victims[BEN]);
        assertEq(_cbal(ADA), 400_000_000);
        assertEq(_cbal(BEN), 200_000_000);

        _rebuildAll(5);
        _open(root1, 8, BUDGET_R2);
        assertEq(_closeAndFinalize(), 7);

        Vm.Log[] memory adaTx = _settleOneRecorded(); // Ada
        Vm.Log[] memory benTx = _settleOneRecorded(); // Ben
        _settleAll(5);

        // A real Round-2 transfer happened to each past exiter, and its encrypted amount is 0.
        (euint64 adaSent, uint256 nAda) = _transferTo(adaTx, victims[ADA]);
        (euint64 benSent, uint256 nBen) = _transferTo(benTx, victims[BEN]);
        assertEq(nAda, 1, "Ada received exactly one transfer in round 2");
        assertEq(nBen, 1, "Ben received exactly one transfer in round 2");
        assertEq(decrypt(adaSent, address(cusdc), victimKeys[ADA]), 0, "Ada round-2 transfer is encrypted 0");
        assertEq(decrypt(benSent, address(cusdc), victimKeys[BEN]), 0, "Ben round-2 transfer is encrypted 0");

        // lastPayout is a NEW handle (round 2) that decrypts to 0; balance unchanged; claim stays 0.
        assertTrue(euint64.unwrap(exitFair.lastPayoutOf(victims[ADA])) != euint64.unwrap(adaR1Payout));
        assertTrue(euint64.unwrap(exitFair.lastPayoutOf(victims[BEN])) != euint64.unwrap(benR1Payout));
        assertEq(_lastPayout(ADA), 0, "Ada round-2 lastPayout == 0");
        assertEq(_lastPayout(BEN), 0, "Ben round-2 lastPayout == 0");
        assertEq(_cbal(ADA), 400_000_000, "Ada balance unchanged");
        assertEq(_cbal(BEN), 200_000_000, "Ben balance unchanged");
        assertEq(_rem(ADA), 0, "Ada remainingClaim stays 0");
        assertEq(_rem(BEN), 0, "Ben remainingClaim stays 0");
        assertEq(_lastPayout(ELI), 350_000_000, "Eli is the round-2 exiter");
    }

    // =============================================================================================
    // Fail 2: a short / failed confidentialTransfer does NOT reduce remainingClaim (sent != owed)
    // =============================================================================================

    /// @dev MOCK: CUSDCMock.testOnlyBurn (test/mocks/CUSDCMock.sol), a test-only privileged burn on the otherwise
    ///      unmodified OZ ERC7984ERC20Wrapper. After the price is final it burns 300_000_001 of ExitFair's 700M, so
    ///      ExitFair holds 399_999_999 base units: ONE unit short of Ada's 400_000_000. The real ERC7984 transfer
    ///      (FHESafeMath.tryDecrease) sends an encrypted 0 to Ada; Ben's 200M then fits and is paid.
    function test_Fail2_ShortTransferDoesNotReduceClaim() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4);
        cusdc.testOnlyBurn(address(exitFair), 300_000_001);
        assertEq(plaintextOf(cusdc.confidentialBalanceOf(address(exitFair))), 399_999_999);

        Vm.Log[] memory adaTx = _settleOneRecorded();
        (euint64 adaSent, uint256 n) = _transferTo(adaTx, victims[ADA]);
        assertEq(n, 1, "the transfer was attempted");
        assertEq(decrypt(adaSent, address(cusdc), victimKeys[ADA]), 0, "sent = 0 while owed = 400_000_000");
        assertEq(_rem(ADA), ADA_CLAIM, "Ada remainingClaim NOT reduced");
        assertEq(_lastPayout(ADA), 0, "Ada lastPayout == sent == 0");
        assertEq(_cbal(ADA), 0);

        _settleAll(5);
        assertEq(_rem(BEN), 0, "Ben paid in full -> zeroed");
        assertEq(_lastPayout(BEN), 200_000_000);
        assertEq(_rem(ADA), ADA_CLAIM, "still not reduced after the batch completes");
        assertEq(_budget(), 500_000_000, "budget reduced only by what was actually sent");
        assertEq(plaintextOf(cusdc.confidentialBalanceOf(address(exitFair))), 199_999_999);
    }

    // =============================================================================================
    // Fail 3: settleBatch / rebuildBatch cannot repeat, skip, or run out of order
    // =============================================================================================

    function test_Fail3_RebuildBeforeSettled_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        vm.expectRevert(abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Open));
        exitFair.rebuildBatch(5);
        _close();
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Closed)
        );
        exitFair.rebuildBatch(5);
        _finalize();
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settling)
        );
        exitFair.rebuildBatch(5);
        exitFair.settleBatch(4); // partially settled is still not enough
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settling)
        );
        exitFair.rebuildBatch(5);
    }

    function test_Fail3_SettleBeforeFinalize_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        vm.expectRevert(abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Open));
        exitFair.settleBatch(5);
        _close();
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Closed)
        );
        exitFair.settleBatch(5);
    }

    function test_Fail3_SettleAfterDone_Reverts() public {
        _specRound1Settled();
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settled)
        );
        exitFair.settleBatch(1);
        _rebuildAll(5);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settled)
        );
        exitFair.settleBatch(1);
        // Round 2 open: settleBatch now targets round 2, which is Open - round 1 can never be re-settled.
        _open(root1, 8, 0);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(2), ExitFair.RoundState.Open));
        exitFair.settleBatch(1);
    }

    function test_Fail3_RebuildAfterDone_Reverts() public {
        _specRound1Settled();
        _rebuildAll(5);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.RebuildAlreadyComplete.selector, uint256(1)));
        exitFair.rebuildBatch(1);
        _open(root1, 8, 0);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(2), ExitFair.RoundState.Open));
        exitFair.rebuildBatch(1);
    }

    function test_Fail3_OpenRoundBeforeRebuildDone_Reverts() public {
        _specRound1Settled();
        uint64 dl = uint64(block.timestamp + 7 days);
        vm.prank(fund);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.RebuildIncomplete.selector, uint256(1), 0, 5));
        exitFair.openRound(root1, 8, dl, 0);
        for (uint256 k = 1; k < 5; ++k) {
            exitFair.rebuildBatch(1);
            vm.prank(fund);
            vm.expectRevert(abi.encodeWithSelector(ExitFair.RebuildIncomplete.selector, uint256(1), k, 5));
            exitFair.openRound(root1, 8, dl, 0);
        }
        exitFair.rebuildBatch(1);
        vm.prank(fund);
        assertEq(exitFair.openRound(root1, 8, dl, 0), 2);
    }

    function test_Fail3_CursorsAdvanceExactly_EachParticipantOnce() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4);

        // settleBatch(2), (2), (2): cursor 2, 4, 5; each participant appears exactly once, in list order.
        address[] memory seen = new address[](5);
        uint256 nSeen;
        uint256[3] memory expectedCursor = [uint256(2), 4, 5];
        for (uint256 call = 0; call < 3; ++call) {
            vm.recordLogs();
            vm.prank(keeper);
            exitFair.settleBatch(2);
            Vm.Log[] memory mine = _exitFairLogs(vm.getRecordedLogs());
            for (uint256 j = 0; j < mine.length; ++j) {
                if (mine[j].topics[0] == ExitFair.ParticipantSettled.selector) {
                    seen[nSeen++] = address(uint160(uint256(mine[j].topics[2])));
                }
            }
            assertEq(exitFair.getRound(1).settleCursor, expectedCursor[call], "settle cursor");
        }
        assertEq(nSeen, 5, "5 settlements total");
        for (uint256 i = 0; i < 5; ++i) {
            assertEq(seen[i], exitFair.participantList(i), "processed exactly once, in order");
        }
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settled)
        );
        exitFair.settleBatch(2);
        assertEq(_cbal(ADA), 400_000_000, "paid once");
        assertEq(_cbal(BEN), 200_000_000, "paid once");

        // rebuildBatch(2), (2), (2): cursor 2, 4, 5 (RebuildProgress events); a 4th call reverts.
        for (uint256 call = 0; call < 3; ++call) {
            vm.expectEmit(true, true, true, true, address(exitFair));
            emit ExitFair.RebuildProgress(2, expectedCursor[call], 5);
            exitFair.rebuildBatch(2);
            assertEq(exitFair.getRound(1).rebuildCursor, expectedCursor[call], "rebuild cursor");
        }
        vm.expectRevert(abi.encodeWithSelector(ExitFair.RebuildAlreadyComplete.selector, uint256(1)));
        exitFair.rebuildBatch(2);
        // Each participant added exactly once: b8 = Chi 30M + Eli 10M (Ada/Ben 0, Dee never).
        uint64[9] memory t = _totals(2);
        assertEq(t[8], 40_000_000);
        assertEq(t[6], 10_000_000);
        assertEq(t[5], 0);
    }

    function test_Fail3_OversizedBatchClampsToList() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _closeAndFinalize();
        exitFair.settleBatch(type(uint256).max - 10); // no overflow: start (0) + maxCount fits; clamps to 5
        assertEq(exitFair.getRound(1).settleCursor, 5);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settled));
        exitFair.rebuildBatch(1_000);
        assertEq(exitFair.getRound(1).rebuildCursor, 5);
    }

    // =============================================================================================
    // Fail 4: finalizePrice rejects another round's proof, a changed cleartext, and a second call
    // =============================================================================================

    function test_Fail4a_ProofFromAnotherRound_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _close();
        (uint8 w1, bytes memory proof1) = decryptPublicWithSignatures(exitFair.getRound(1).winnerHandle);
        assertEq(w1, 4);
        exitFair.finalizePrice(w1, proof1);
        _settleAll(5);
        _rebuildAll(5);
        _open(root1, 8, BUDGET_R2);
        _close();

        // Round 1's genuine (handle1, 4) proof, replayed against round 2's winner handle - with 4 and with 7.
        for (uint256 k = 0; k < 2; ++k) {
            uint8 claimed = k == 0 ? 4 : 7;
            bytes memory err =
                _revertData(address(exitFair), keeper, abi.encodeCall(ExitFair.finalizePrice, (claimed, proof1)));
            address signer = _decodeAddressError(err, FHE.KMSInvalidSigner.selector);
            assertFalse(_kmsVerifier().isSigner(signer), "recovered address is not a KMS signer");
            vm.expectRevert(abi.encodeWithSelector(FHE.KMSInvalidSigner.selector, signer));
            exitFair.finalizePrice(claimed, proof1);
        }
        assertEq(uint8(exitFair.roundState(2)), uint8(ExitFair.RoundState.Closed), "round 2 still Closed");
        assertEq(_finalize(), 7, "round 2's own proof works");
    }

    function test_Fail4b_TamperedCleartextOrProof_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _close();
        (uint8 w, bytes memory proof) = decryptPublicWithSignatures(exitFair.getRound(1).winnerHandle);
        assertEq(w, 4);

        uint8[4] memory wrong = [uint8(0), 3, 5, 8];
        for (uint256 k = 0; k < wrong.length; ++k) {
            bytes memory err =
                _revertData(address(exitFair), keeper, abi.encodeCall(ExitFair.finalizePrice, (wrong[k], proof)));
            address signer = _decodeAddressError(err, FHE.KMSInvalidSigner.selector);
            assertFalse(_kmsVerifier().isSigner(signer));
            vm.expectRevert(abi.encodeWithSelector(FHE.KMSInvalidSigner.selector, signer));
            exitFair.finalizePrice(wrong[k], proof);
        }

        bytes memory badV = bytes.concat(proof);
        badV[65] = bytes1(uint8(0)); // first signature's v byte
        vm.expectRevert(ECDSA.ECDSAInvalidSignature.selector);
        exitFair.finalizePrice(w, badV);
        vm.expectRevert(FHE.EmptyDecryptionProof.selector);
        exitFair.finalizePrice(w, "");

        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Closed));
        assertEq(exitFair.winningBucket(1), 0, "nothing published");
    }

    function test_Fail4c_SecondFinalize_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _close();
        (uint8 w, bytes memory proof) = decryptPublicWithSignatures(exitFair.getRound(1).winnerHandle);
        exitFair.finalizePrice(w, proof);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settling)
        );
        exitFair.finalizePrice(w, proof);
        _settleAll(5);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settled)
        );
        exitFair.finalizePrice(w, proof);
        assertEq(exitFair.winningBucket(1), 4);
    }

    function test_Fail4c_SecondFinalize_AfterZero_Reverts() public {
        _open(root1, 8, 0); // budget 0: total[1] > 0 so nothing is affordable -> winner 0 -> Settled at once
        _join(ADA, 1);
        _join(BEN, 4);
        _join(CHI, 8);
        _join(DEE, 0);
        _join(ELI, 6);
        _close();
        (uint8 w, bytes memory proof) = decryptPublicWithSignatures(exitFair.getRound(1).winnerHandle);
        assertEq(w, 0);
        exitFair.finalizePrice(w, proof);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settled)
        );
        exitFair.finalizePrice(w, proof);
    }

    // =============================================================================================
    // Fail 5: bucket totals and budget are never user- or publicly-decryptable, at every stage
    // =============================================================================================

    function test_Fail5_TotalsAndBudgetPrivate_EveryStage() public {
        _open(root1, 8, BUDGET_R1);
        _assertTotalsAndBudgetPrivate("after openRound 1");
        _joinSpecFive();
        _assertTotalsAndBudgetPrivate("after joins");
        _close();
        _assertTotalsAndBudgetPrivate("after closeRound");
        _finalize();
        _assertTotalsAndBudgetPrivate("after finalizePrice");
        exitFair.settleBatch(2);
        _assertTotalsAndBudgetPrivate("after settleBatch(2)");
        _settleAll(5);
        _assertTotalsAndBudgetPrivate("after settlement");
        exitFair.rebuildBatch(3);
        _assertTotalsAndBudgetPrivate("after rebuildBatch(3)");
        _rebuildAll(5);
        _assertTotalsAndBudgetPrivate("after rebuild");
        _open(root2, 8, BUDGET_R2);
        _assertTotalsAndBudgetPrivate("after openRound 2");
        _join2(HAL, 8);
        _assertTotalsAndBudgetPrivate("after round-2 late join");
        _close();
        _assertTotalsAndBudgetPrivate("after round-2 close");
        _finalize();
        _settleAll(3);
        _assertTotalsAndBudgetPrivate("after round-2 settlement");
        _rebuildAll(6);
        _assertTotalsAndBudgetPrivate("after round-3 rebuild");
        // Only the two winner handles ever became publicly decryptable.
        assertTrue(_isPubliclyDecryptable(exitFair.getRound(1).winnerHandle));
        assertTrue(_isPubliclyDecryptable(exitFair.getRound(2).winnerHandle));
    }

    // =============================================================================================
    // Fail 6: full settleBatch logs identical for an exiter vs a holder
    // =============================================================================================

    function test_Fail6_SettleLogsIdentical_ExiterVsHolder() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4);

        // One participant per tx. Everything recorded is compared: ExitFair, cUSDC, FHEVMExecutor and ACL logs.
        Vm.Log[] memory ada = _settleOneRecorded(); // exiter (400M)
        Vm.Log[] memory ben = _settleOneRecorded(); // exiter (200M)
        Vm.Log[] memory chi = _settleOneRecorded(); // holder (b8)
        Vm.Log[] memory dee = _settleOneRecorded(); // never-exit (encrypted 0)
        Vm.Log[] memory eli = _settleOneRecorded(); // holder (b6), last -> also RoundSettled

        assertGt(ada.length, 10, "executor/ACL logs are included");
        assertEq(chi.length, ada.length, "holder vs exiter: same log count");
        assertEq(dee.length, ada.length, "never-exit vs exiter: same log count");
        assertEq(ben.length, ada.length);
        _assertSameShape(ada, chi, ada.length, "exiter vs holder");
        _assertSameShape(ada, dee, ada.length, "exiter vs never-exit");
        _assertSameShape(ada, ben, ada.length, "exiter vs exiter");
        // The last tx is the same shape plus exactly one trailing RoundSettled.
        assertEq(eli.length, ada.length + 1);
        _assertSameShape(ada, eli, ada.length, "exiter vs last holder");
        assertEq(eli[eli.length - 1].emitter, address(exitFair));
        assertEq(eli[eli.length - 1].topics[0], ExitFair.RoundSettled.selector);

        // Sanity: the outcomes really differ.
        assertEq(_cbal(ADA), 400_000_000);
        assertEq(_cbal(CHI), 0);
        console.log("settleBatch(1) logs per participant (all emitters):", ada.length);
    }

    function test_Fail6_SettleLogsIdentical_Round2PastExiterVsExiterVsHolder() public {
        _specRound1Settled();
        _rebuildAll(5);
        _open(root1, 8, BUDGET_R2);
        assertEq(_closeAndFinalize(), 7);

        Vm.Log[] memory ada = _settleOneRecorded(); // past exiter -> encrypted 0
        _settleOneRecorded(); // Ben (past exiter)
        Vm.Log[] memory chi = _settleOneRecorded(); // holder
        _settleOneRecorded(); // Dee
        Vm.Log[] memory eli = _settleOneRecorded(); // round-2 exiter (350M), last
        assertEq(chi.length, ada.length);
        _assertSameShape(ada, chi, ada.length, "past exiter vs holder");
        assertEq(eli.length, ada.length + 1);
        _assertSameShape(ada, eli, ada.length, "past exiter vs new exiter");
        assertEq(_lastPayout(ELI), 350_000_000);
    }

    // =============================================================================================
    // Exact scenarios
    // =============================================================================================

    /// @dev Ada $2k @ b2, Ben $1k @ b4, Chi $3k @ b8, Dee $2k @ enc 0, Gus $2k @ enc 0 (two never-exit joiners).
    function _joinAdaBenChiPlusTwoNever() internal {
        _join(ADA, 2);
        _join(BEN, 4);
        _join(CHI, 8);
        _join(DEE, 0);
        _join(GUS, 0);
    }

    function test_Scenario_20cExample_TwoNeverExit() public {
        _open(root1, 8, BUDGET_R1);
        _joinAdaBenChiPlusTwoNever();
        // totals: b2 20M, b4..b7 30M, b8 60M. b4 = 30M*20 = 600M <= 700M; b5 = 30M*25 = 750M > 700M -> b4 (20c).
        assertEq(_closeAndFinalize(), 4);
        _settleAll(5);
        assertEq(_cbal(ADA), 400_000_000);
        assertEq(_cbal(BEN), 200_000_000);
        assertEq(_cbal(CHI), 0);
        assertEq(_cbal(DEE), 0);
        assertEq(_cbal(GUS), 0);
        assertEq(_lastPayout(GUS), 0);
        assertEq(_rem(GUS), GUS_CLAIM);
        assertEq(_min(GUS), 255);
        // Leftover, decrypted "as the contract": the harness reads the cleartext stack for a handle whose ONLY
        // ACL holder is ExitFair (asserted inside _budget / _assertContractOnly). Nobody else can decrypt it.
        assertEq(_budget(), 100_000_000, "leftover $100");
        _assertContractOnly(exitFair.budgetHandle(), "leftover contract-only");
    }

    function test_Scenario_FourParticipants_CancelsCleanly() public {
        _open(root1, 8, BUDGET_R1);
        _join(ADA, 2);
        _join(BEN, 4);
        _join(CHI, 8);
        _join(DEE, 0);
        vm.warp(_deadline());
        vm.recordLogs();
        resetHCU();
        exitFair.closeRound();
        assertEq(lastHCU().transaction, 0, "no price computed: zero FHE work");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1, "only RoundCancelled, no executor/ACL logs");
        assertEq(logs[0].topics[0], ExitFair.RoundCancelled.selector);

        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Cancelled));
        assertEq(exitFair.winningBucket(1), 0);
        assertEq(euint8.unwrap(exitFair.getRound(1).winnerHandle), bytes32(0));
        _assertTotalsAndBudgetPrivate("cancelled");
        for (uint256 i = 0; i <= DEE; ++i) {
            assertFalse(_isPubliclyDecryptable(exitFair.minBucketOf(victims[i])));
            assertFalse(_isPubliclyDecryptable(exitFair.remainingClaimOf(victims[i])));
            assertEq(_rem(i), claims[i]);
        }
        assertEq(_budget(), BUDGET_R1);
    }

    function test_Scenario_NoAffordableBucket_ClearsAtZero() public {
        _open(root1, 8, 99_999_999); // b1 = Ada 20M * 5 = 100_000_000 > 99_999_999 -> nothing affordable
        _join(ADA, 1);
        _join(BEN, 4);
        _join(CHI, 8);
        _join(DEE, 0);
        _join(ELI, 6);
        assertEq(_closeAndFinalize(), 0);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settled));
        assertEq(_budget(), 99_999_999, "100% preserved");
        for (uint256 i = 0; i <= ELI; ++i) {
            assertEq(_rem(i), claims[i]);
        }
    }

    /// @dev REVIEWER QUESTION. With every minimum = never-exit, every bucket total is 0, so cost 0 <= budget for
    ///      every b and the frozen rule (winner = last fitting b) reveals the CAP, not 0. Still $0 paid and 100% of
    ///      the budget preserved, because nobody is eligible (minBucket 255 > any bucket).
    function test_Scenario_EveryoneEncryptedZero_RevealsCap_ZeroPaid() public {
        _open(root1, 8, BUDGET_R1);
        _join(ADA, 0);
        _join(BEN, 0);
        _join(CHI, 0);
        _join(DEE, 0);
        _join(ELI, 0);
        uint64[9] memory t = _totals(1);
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(t[b], 0);
        }
        uint8 w = _closeAndFinalize();
        console.log("all-never-exit round: revealed winning bucket =", w);
        assertEq(w, 8, "frozen rule reveals the cap (8), not 0");
        _settleAll(5);
        for (uint256 i = 0; i <= ELI; ++i) {
            assertEq(_lastPayout(i), 0, "$0 paid");
            assertEq(_cbal(i), 0, "$0 paid");
            assertEq(_rem(i), claims[i], "claims untouched");
        }
        assertEq(_budget(), BUDGET_R1, "100% budget preserved");
        assertEq(plaintextOf(cusdc.confidentialBalanceOf(address(exitFair))), BUDGET_R1);
    }

    function test_Scenario_EveryoneEncryptedZero_Cap5_RevealsCap() public {
        _open(root1, 5, BUDGET_R1);
        _join(ADA, 0);
        _join(BEN, 0);
        _join(CHI, 0);
        _join(DEE, 0);
        _join(ELI, 0);
        assertEq(_closeAndFinalize(), 5, "reveals cap 5");
        _settleAll(5);
        assertEq(_budget(), BUDGET_R1);
    }

    function test_Scenario_PriceCapBelowBestAffordable() public {
        _open(root1, 3, BUDGET_R1); // b4 would be affordable; cap = b3 (15c)
        _joinAdaBenChiPlusTwoNever();
        assertEq(_closeAndFinalize(), 3, "clears at the cap, never above");
        _settleAll(5);
        assertEq(_cbal(ADA), 300_000_000, "20_000_000 * 15");
        assertEq(_cbal(BEN), 0, "Ben's minimum 20c is above the cap");
        assertEq(_cbal(CHI), 0);
        assertEq(_cbal(DEE), 0);
        assertEq(_cbal(GUS), 0);
        assertEq(_rem(BEN), BEN_CLAIM);
        assertEq(_budget(), 400_000_000);
    }
}
