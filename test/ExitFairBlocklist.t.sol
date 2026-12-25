// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Vm} from "forge-std/Vm.sol";
import {euint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

import {ExitFair} from "../src/ExitFair.sol";
import {CUSDCMock} from "./mocks/CUSDCMock.sol";
import {ExitFairBase} from "./ExitFairBase.t.sol";

/// @notice Live cUSDCMock token controls (denylist + pause), mocked by test/mocks/CUSDCMock.sol.
///
///         "All pay" scenario (participant order = index): Ada(b2) Ben(b2) Chi(b2) Dee(enc 0) Eli(b2),
///         budget $800. Totals b>=2 = 70M units -> b2 costs 70M*10 = 700M <= 800M, b3 costs 1,050M > 800M,
///         so the round clears at b2 (10c): Ada 200M, Ben 100M, Chi 300M, Dee 0 (never exits), Eli 100M,
///         leftover 100M. Indices 0 (Ada), 2 (Chi) and 4 (Eli) would all be paid if not blocked.
contract ExitFairBlocklistTest is ExitFairBase {
    uint64 internal constant BUDGET_ALL_PAY = 800_000_000; // $800
    uint64 internal constant LEFTOVER_ALL_PAY = 100_000_000; // $100 when nobody is blocked

    /// @dev Expected round-1 payout (cUSDC base units) per participant index in the all-pay scenario.
    function _expectedPay(uint256 i) internal pure returns (uint64) {
        if (i == ADA) return 200_000_000;
        if (i == BEN) return 100_000_000;
        if (i == CHI) return 300_000_000;
        if (i == DEE) return 0;
        if (i == ELI) return 100_000_000;
        revert("not in scenario");
    }

    function _joinAllPay() internal {
        _join(ADA, 2);
        _join(BEN, 2);
        _join(CHI, 2);
        _join(DEE, 0);
        _join(ELI, 2);
    }

    /// @dev Opens round 1, joins the all-pay five, closes and finalizes at b2 (state Settling).
    function _allPayFinalized() internal {
        _open(root1, 8, BUDGET_ALL_PAY);
        _joinAllPay();
        assertEq(_closeAndFinalize(), 2, "all-pay scenario clears at b2 (10c)");
    }

    function _exitFairBalance() internal returns (uint64) {
        return plaintextOf(cusdc.confidentialBalanceOf(address(exitFair)));
    }

    function _settleOneRecorded() internal returns (Vm.Log[] memory logs) {
        vm.recordLogs();
        vm.prank(keeper);
        exitFair.settleBatch(1);
        logs = vm.getRecordedLogs();
    }

    function _cusdcLogCount(Vm.Log[] memory logs) internal view returns (uint256 n) {
        for (uint256 j = 0; j < logs.length; ++j) {
            if (logs[j].emitter == address(cusdc)) ++n;
        }
    }

    /// @dev settleBatch as `keeper`, asserting the exact 4-byte custom error and nothing else.
    function _expectSettleRevert(bytes4 selector, uint256 batch) internal {
        bytes memory err = _revertData(address(exitFair), keeper, abi.encodeCall(ExitFair.settleBatch, (batch)));
        assertEq(err.length, 4, "error has no arguments");
        assertEq(bytes4(err), selector, "exact error selector");
    }

    // =============================================================================================
    // Blocked victim at index 0 / 2 / 4: skipped, claim kept, everyone else paid exactly
    // =============================================================================================

    function _runBlockedVictim(uint256 blockedIdx) internal {
        _allPayFinalized();
        address bv = victims[blockedIdx];
        cusdc.setBlocked(bv, true);
        assertTrue(cusdc.isBlocked(bv));

        _settleAll(10);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settled), "round 1 Settled");
        assertEq(exitFair.getRound(1).settleCursor, 5, "cursor covered everyone");

        for (uint256 i = ADA; i <= ELI; ++i) {
            if (i == blockedIdx) continue;
            uint64 pay = _expectedPay(i);
            assertEq(_lastPayout(i), pay, "non-blocked lastPayout exact");
            assertEq(_cbal(i), pay, "non-blocked balance exact");
            assertEq(_rem(i), pay > 0 ? 0 : claims[i], "non-blocked claim");
        }

        // Blocked victim: claim unchanged, lastPayout = encrypted 0 (victim-readable only), never received cUSDC.
        assertEq(_rem(blockedIdx), claims[blockedIdx], "blocked remainingClaim unchanged");
        assertEq(_lastPayout(blockedIdx), 0, "blocked lastPayout decrypts to 0");
        _assertVictimOnly64(exitFair.lastPayoutOf(bv), blockedIdx, "blocked lastPayout victim-only");
        assertEq(euint64.unwrap(cusdc.confidentialBalanceOf(bv)), bytes32(0), "blocked victim never got a transfer");

        // Budget/leftover untouched by the blocked victim: it keeps their would-be payout.
        uint64 leftover = LEFTOVER_ALL_PAY + _expectedPay(blockedIdx);
        assertEq(_budget(), leftover, "leftover includes blocked victim's unpaid amount");
        assertEq(_exitFairBalance(), leftover, "budget == ExitFair balance");
        _assertContractOnly(exitFair.budgetHandle(), "leftover contract-only");

        // Rebuild carries the blocked claim forward (exiters 0, Dee never-exit), then Round 2 opens cleanly.
        _rebuildAll(8);
        assertEq(exitFair.getRound(1).rebuildCursor, 5);
        uint64[9] memory t = _totals(2);
        assertEq(t[1], 0, "r2 total b1");
        for (uint8 b = 2; b <= 8; ++b) {
            assertEq(t[b], claims[blockedIdx], "r2 totals = blocked victim's carried claim");
        }
        assertEq(_open(root1, 8, 0), 2);
        assertEq(uint8(exitFair.roundState(2)), uint8(ExitFair.RoundState.Open), "round 2 Open");
        assertEq(_budget(), leftover, "leftover rolls into round 2");
    }

    function test_Blocked_FirstParticipant_Skipped() public {
        _runBlockedVictim(ADA);
    }

    function test_Blocked_MiddleParticipant_Skipped() public {
        _runBlockedVictim(CHI);
    }

    function test_Blocked_LastParticipant_Skipped() public {
        _runBlockedVictim(ELI);
    }

    // =============================================================================================
    // Blocked in round 1, unblocked before round 2 settle -> paid in round 2
    // =============================================================================================

    function test_Blocked_UnblockedLater_PaidInRound2() public {
        _allPayFinalized();
        cusdc.setBlocked(victims[CHI], true);
        _settleAll(10);
        assertEq(_rem(CHI), CHI_CLAIM, "r1: Chi claim kept");
        assertEq(_lastPayout(CHI), 0, "r1: Chi lastPayout 0");
        assertEq(_budget(), 400_000_000, "r1 leftover = 100M + Chi's 300M");

        _rebuildAll(8);
        _open(root1, 8, 0);
        // r2 totals b>=2 = Chi 30M. b2: 300M <= 400M fits; b3: 450M > 400M. Clears at b2.
        assertEq(_closeAndFinalize(), 2, "round 2 clears at b2");

        cusdc.setBlocked(victims[CHI], false);
        assertFalse(cusdc.isBlocked(victims[CHI]));
        _settleAll(10);
        assertEq(uint8(exitFair.roundState(2)), uint8(ExitFair.RoundState.Settled));

        assertEq(_lastPayout(CHI), 300_000_000, "r2: Chi paid 30M * 10c");
        assertEq(_cbal(CHI), 300_000_000);
        assertEq(_rem(CHI), 0, "r2: Chi claim zeroed");
        // Round-1 exiters receive an encrypted 0 in round 2; their balances are unchanged.
        assertEq(_lastPayout(ADA), 0);
        assertEq(_lastPayout(BEN), 0);
        assertEq(_lastPayout(ELI), 0);
        assertEq(_lastPayout(DEE), 0);
        assertEq(_cbal(ADA), 200_000_000);
        assertEq(_cbal(BEN), 100_000_000);
        assertEq(_cbal(ELI), 100_000_000);
        assertEq(_rem(DEE), DEE_CLAIM);
        assertEq(_budget(), 100_000_000, "final leftover");
        assertEq(_exitFairBalance(), 100_000_000);
    }

    // =============================================================================================
    // Token paused: settleBatch reverts with zero state change, then resumes
    // =============================================================================================

    function test_TokenPaused_SettleReverts_ThenResumes() public {
        _allPayFinalized();
        vm.prank(keeper);
        exitFair.settleBatch(2); // Ada + Ben paid
        assertEq(exitFair.getRound(1).settleCursor, 2);
        uint64 budgetBefore = _budget();
        assertEq(budgetBefore, 500_000_000);
        bytes32 budgetHandleBefore = euint64.unwrap(exitFair.budgetHandle());

        cusdc.setPaused(true);
        assertTrue(cusdc.paused());
        vm.recordLogs();
        _expectSettleRevert(ExitFair.TokenPaused.selector, 10);
        assertEq(vm.getRecordedLogs().length, 0, "no logs from the reverted call");

        // Zero state change.
        assertEq(exitFair.getRound(1).settleCursor, 2, "cursor unchanged");
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settling), "still Settling");
        assertEq(euint64.unwrap(exitFair.budgetHandle()), budgetHandleBefore, "budget handle unchanged");
        assertEq(_budget(), budgetBefore);
        for (uint256 i = CHI; i <= ELI; ++i) {
            assertEq(euint64.unwrap(exitFair.lastPayoutOf(victims[i])), bytes32(0), "no payout recorded");
            assertEq(euint64.unwrap(cusdc.confidentialBalanceOf(victims[i])), bytes32(0), "no transfer");
        }
        assertEq(_exitFairBalance(), 500_000_000);

        cusdc.setPaused(false);
        _settleAll(10);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settled));
        for (uint256 i = ADA; i <= ELI; ++i) {
            assertEq(_lastPayout(i), _expectedPay(i), "payout exact after resume");
            assertEq(_cbal(i), _expectedPay(i));
        }
        assertEq(_budget(), LEFTOVER_ALL_PAY);
        assertEq(_exitFairBalance(), LEFTOVER_ALL_PAY);
    }

    // =============================================================================================
    // ExitFair itself blocked: settleBatch reverts with zero state change, then resumes
    // =============================================================================================

    function test_ContractBlocked_SettleReverts_ThenResumes() public {
        _allPayFinalized();
        bytes32 budgetHandleBefore = euint64.unwrap(exitFair.budgetHandle());

        cusdc.setBlocked(address(exitFair), true);
        vm.recordLogs();
        _expectSettleRevert(ExitFair.ContractBlocked.selector, 10);
        _expectSettleRevert(ExitFair.ContractBlocked.selector, 1);
        assertEq(vm.getRecordedLogs().length, 0, "no logs from the reverted calls");

        assertEq(exitFair.getRound(1).settleCursor, 0, "cursor unchanged");
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settling), "still Settling");
        assertEq(euint64.unwrap(exitFair.budgetHandle()), budgetHandleBefore, "budget handle unchanged");
        assertEq(_budget(), BUDGET_ALL_PAY);
        for (uint256 i = ADA; i <= ELI; ++i) {
            assertEq(euint64.unwrap(exitFair.lastPayoutOf(victims[i])), bytes32(0), "no payout recorded");
            assertEq(euint64.unwrap(cusdc.confidentialBalanceOf(victims[i])), bytes32(0), "no transfer");
        }

        // Paused takes precedence when both apply.
        cusdc.setPaused(true);
        _expectSettleRevert(ExitFair.TokenPaused.selector, 10);
        cusdc.setPaused(false);

        cusdc.setBlocked(address(exitFair), false);
        _settleAll(10);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settled));
        for (uint256 i = ADA; i <= ELI; ++i) {
            assertEq(_lastPayout(i), _expectedPay(i), "payout exact after unblock");
            assertEq(_rem(i), _expectedPay(i) > 0 ? 0 : claims[i]);
        }
        assertEq(_budget(), LEFTOVER_ALL_PAY);
        assertEq(_exitFairBalance(), LEFTOVER_ALL_PAY);
    }

    // =============================================================================================
    // Mock fidelity: the token itself rejects movements while paused / blocked (like the live token)
    // =============================================================================================

    function test_Mock_TokenRejectsPausedAndBlockedTransfers() public {
        _open(root1, 8, BUDGET_ALL_PAY); // ExitFair holds 800M cUSDC
        address bv = victims[ADA];
        euint64 amt = cusdc.confidentialBalanceOf(address(exitFair)); // a handle ExitFair is allowed to use

        cusdc.setBlocked(bv, true);
        vm.prank(address(exitFair));
        vm.expectRevert(abi.encodeWithSelector(CUSDCMock.BlockedAddress.selector, bv));
        cusdc.confidentialTransfer(bv, amt);

        cusdc.setBlocked(bv, false);
        cusdc.setBlocked(address(exitFair), true);
        vm.prank(address(exitFair));
        vm.expectRevert(abi.encodeWithSelector(CUSDCMock.BlockedAddress.selector, address(exitFair)));
        cusdc.confidentialTransfer(bv, amt);

        cusdc.setBlocked(address(exitFair), false);
        cusdc.setPaused(true);
        vm.prank(address(exitFair));
        vm.expectRevert(CUSDCMock.EnforcedPause.selector);
        cusdc.confidentialTransfer(bv, amt);

        // wrap (mint) is gated too: openRound with a budget cannot wrap while paused.
        _settleRoundOneCancelled();
        vm.prank(fund);
        vm.expectRevert(CUSDCMock.EnforcedPause.selector);
        exitFair.openRound(root1, 8, uint64(block.timestamp + 7 days), 1_000_000);
    }

    /// @dev Cancels round 1 (no joins) so a fresh openRound can be attempted.
    function _settleRoundOneCancelled() internal {
        vm.warp(_deadline());
        exitFair.closeRound();
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Cancelled));
    }

    // =============================================================================================
    // Logs: blocked exiter-candidate vs blocked holder are identical (both publicly blocked)
    // =============================================================================================

    /// @dev Spec order Ada(b2) Ben(b4) Chi(b8) Dee(enc 0) Eli(b6), budget $700 -> clears at b4: Ada would be paid
    ///      400M, Chi holds. Block both and settle one per tx: whole-transaction logs have identical shape, and
    ///      neither tx touches the token.
    function test_Blocked_LogsIdentical_ExiterCandidateVsHolder() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4);
        cusdc.setBlocked(victims[ADA], true);
        cusdc.setBlocked(victims[CHI], true);

        Vm.Log[] memory ada = _settleOneRecorded(); // blocked, would have exited
        _settleOneRecorded(); // Ben, paid normally
        Vm.Log[] memory chi = _settleOneRecorded(); // blocked holder

        assertEq(ada.length, chi.length, "same log count");
        for (uint256 j = 0; j < ada.length; ++j) {
            assertEq(ada[j].emitter, chi[j].emitter, "same emitter order");
            assertEq(ada[j].topics.length, chi[j].topics.length, "same topic count");
            assertEq(ada[j].topics[0], chi[j].topics[0], "same topic0 sequence");
        }
        assertEq(_cusdcLogCount(ada), 0, "no token logs for a blocked victim");
        assertEq(_cusdcLogCount(chi), 0, "no token logs for a blocked victim");
        assertEq(ada[ada.length - 1].emitter, address(exitFair));
        assertEq(ada[ada.length - 1].topics[0], ExitFair.ParticipantSettled.selector);
        assertEq(ada[ada.length - 1].topics[2], bytes32(uint256(uint160(victims[ADA]))));

        assertEq(_lastPayout(ADA), 0);
        assertEq(_lastPayout(CHI), 0);
        assertEq(_rem(ADA), ADA_CLAIM, "blocked exiter-candidate keeps claim");
        assertEq(_rem(CHI), CHI_CLAIM);
        assertEq(_lastPayout(BEN), 200_000_000, "Ben paid normally");
    }

    /// @dev A blocked victim's tx carries no cUSDC ConfidentialTransfer; the next (unblocked) one does.
    function test_Blocked_NoConfidentialTransferEventForBlockedVictim() public {
        _allPayFinalized();
        cusdc.setBlocked(victims[ADA], true);
        Vm.Log[] memory logs = _settleOneRecorded();
        for (uint256 j = 0; j < logs.length; ++j) {
            assertTrue(
                !(logs[j].emitter == address(cusdc) && logs[j].topics[0] == IERC7984.ConfidentialTransfer.selector),
                "no ConfidentialTransfer"
            );
        }
        // Next participant (Ben) gets the normal transfer.
        logs = _settleOneRecorded();
        assertEq(_cusdcLogCount(logs), 1, "one ConfidentialTransfer for Ben");
        assertEq(_lastPayout(BEN), 100_000_000);
    }
}
