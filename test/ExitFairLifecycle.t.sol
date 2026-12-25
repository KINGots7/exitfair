// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Vm} from "forge-std/Vm.sol";
import {euint8, euint64, externalEuint8} from "encrypted-types/EncryptedTypes.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {ERC20Mock} from "@openzeppelin/confidential-contracts/mocks/token/ERC20Mock.sol";

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ExitFair} from "../src/ExitFair.sol";
import {CUSDCMock} from "./mocks/CUSDCMock.sol";
import {ExitFairBase} from "./ExitFairBase.t.sol";

/// @notice Full Step 2 lifecycle: openRound(budget) -> join -> closeRound -> finalizePrice -> settleBatch ->
///         rebuildBatch -> next round. Scenario numbers (spec):
///         Round 1, budget $700 = 700_000_000 base units, cap 8:
///           Ada $2,000 @ b2 | Ben $1,000 @ b4 | Chi $3,000 @ b8 | Dee $2,000 @ enc 0 (never) | Eli $1,000 @ b6
///           totals (units): b1 0, b2 20M, b3 20M, b4 30M, b5 30M, b6 40M, b7 40M, b8 70M
///           cost = total * 5b: b4 = 30M*20 = 600M <= 700M ; b5 = 30M*25 = 750M > 700M -> clears at b4 (20c)
///           Ada 20M*20 = 400_000_000 ($400), Ben 10M*20 = 200_000_000 ($200), leftover 100_000_000
///         Round 2, +$300 -> budget 400_000_000:
///           rebuilt totals: b6 10M (Eli), b7 10M, b8 40M (Chi + Eli); Ada/Ben have 0 left, Dee never
///           b7 = 10M*35 = 350M <= 400M ; b8 = 40M*40 = 1.6B > 400M -> clears at b7 (35c); Eli 350_000_000
contract ExitFairLifecycleTest is ExitFairBase {
    uint64 internal constant BUDGET_R1 = 700_000_000; // $700
    uint64 internal constant BUDGET_R2 = 300_000_000; // $300

    /// @dev Round 1 up to (and including) settlement with the given batch size.
    function _round1(uint256 batch) internal {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4, "round 1 clears at bucket 4 (20c)");
        _settleAll(batch);
    }

    // ---------------------------------------------------------------------------------------------
    // Budget funding
    // ---------------------------------------------------------------------------------------------

    function test_OpenRound_WrapsBudget() public {
        _open(root1, 8, BUDGET_R1);
        assertEq(usdc.balanceOf(fund), FUND_USDC - BUDGET_R1, "fund paid USDC");
        assertEq(usdc.balanceOf(address(cusdc)), BUDGET_R1, "wrapper holds USDC");
        assertEq(usdc.balanceOf(address(exitFair)), 0, "nothing left unwrapped");
        assertEq(usdc.allowance(address(exitFair), address(cusdc)), 0, "approval consumed");
        assertEq(plaintextOf(cusdc.confidentialBalanceOf(address(exitFair))), BUDGET_R1, "ExitFair cUSDC");
        assertEq(_budget(), BUDGET_R1, "encrypted budget");
        assertEq(exitFair.getRound(1).addedBudget, BUDGET_R1, "added budget is public");
        assertEq(exitFair.totalBudgetAdded(), BUDGET_R1);
        _assertContractOnly(exitFair.budgetHandle(), "budget contract-only");
    }

    function test_Constructor_RejectsRateNot1() public {
        ERC20Mock dai = new ERC20Mock("DAI", "DAI", 18); // 18 decimals -> wrapper rate 1e12
        CUSDCMock cdai = new CUSDCMock(dai);
        assertEq(cdai.rate(), 1e12);
        vm.expectRevert(ExitFair.UnsupportedToken.selector);
        new ExitFair(fund, IERC7984ERC20Wrapper(address(cdai)));
    }

    // ---------------------------------------------------------------------------------------------
    // Full 5-victim Round 1
    // ---------------------------------------------------------------------------------------------

    function test_Round1_FullFiveVictims() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();

        uint64[9] memory t = _totals(1);
        uint64[9] memory expected = [uint64(0), 0, 20e6, 20e6, 30e6, 30e6, 40e6, 40e6, 70e6];
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(t[b], expected[b], "round 1 bucket totals");
        }

        _close();
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Closed));
        euint8 wh = exitFair.getRound(1).winnerHandle;
        assertTrue(acl.isAllowedForDecryption(euint8.unwrap(wh)), "winner is publicly decryptable");
        assertEq(decryptPublic(wh), 4);
        assertEq(_finalize(), 4);
        assertEq(exitFair.winningBucket(1), 4);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settling));

        _settleAll(5);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settled));

        // UNITS: payout = claimUnits * cents EXACTLY (no *100): $2,000 @ 20c = 20_000_000 * 20 = $400.000000.
        assertEq(_cbal(ADA), 400_000_000, "Ada receives $400");
        assertEq(uint256(ADA_CLAIM) * 20, 400_000_000, "scaling: units * cents");
        assertTrue(uint256(ADA_CLAIM) * 20 * 100 != _cbal(ADA), "not multiplied by 100");
        assertEq(_cbal(BEN), 200_000_000, "Ben receives $200");
        assertEq(_cbal(CHI), 0, "Chi holds");
        assertEq(_cbal(DEE), 0, "Dee (encrypted 0) never exits");
        assertEq(_cbal(ELI), 0, "Eli holds");

        assertEq(_lastPayout(ADA), 400_000_000);
        assertEq(_lastPayout(BEN), 200_000_000);
        assertEq(_lastPayout(CHI), 0);
        assertEq(_lastPayout(DEE), 0);
        assertEq(_lastPayout(ELI), 0);

        assertEq(_rem(ADA), 0, "Ada fully exited");
        assertEq(_rem(BEN), 0, "Ben fully exited");
        assertEq(_rem(CHI), CHI_CLAIM, "Chi unchanged");
        assertEq(_rem(DEE), DEE_CLAIM, "Dee unchanged");
        assertEq(_rem(ELI), ELI_CLAIM, "Eli unchanged");

        assertEq(_budget(), 100_000_000, "leftover $100");
        assertEq(plaintextOf(cusdc.confidentialBalanceOf(address(exitFair))), 100_000_000, "budget == balance");
        _assertContractOnly(exitFair.budgetHandle(), "leftover contract-only");
        for (uint8 b = 1; b <= 8; ++b) {
            _assertContractOnly(exitFair.bucketTotal(1, b), "totals contract-only");
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Round 2: rebuild -> new budget -> clear at a higher price
    // ---------------------------------------------------------------------------------------------

    function test_Round2_RebuildAndHigherPrice() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _closeAndFinalize();

        // openRound for round 2 is refused while settlement is incomplete...
        vm.prank(keeper);
        exitFair.settleBatch(2);
        vm.prank(fund);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.PreviousRoundNotDone.selector, uint256(1), ExitFair.RoundState.Settling)
        );
        exitFair.openRound(root1, 8, uint64(block.timestamp + 7 days), BUDGET_R2);
        // ...and rebuild cannot start before settlement either.
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settling)
        );
        exitFair.rebuildBatch(5);

        _settleAll(2);

        // ...and while the rebuild is incomplete.
        vm.prank(fund);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.RebuildIncomplete.selector, uint256(1), 0, 5));
        exitFair.openRound(root1, 8, uint64(block.timestamp + 7 days), BUDGET_R2);
        vm.prank(keeper);
        exitFair.rebuildBatch(2);
        vm.prank(keeper);
        exitFair.rebuildBatch(2);
        vm.prank(fund);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.RebuildIncomplete.selector, uint256(1), 4, 5));
        exitFair.openRound(root1, 8, uint64(block.timestamp + 7 days), BUDGET_R2);
        vm.prank(keeper);
        exitFair.rebuildBatch(2); // covers the last participant
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.RebuildAlreadyComplete.selector, uint256(1)));
        exitFair.rebuildBatch(1);

        uint64[9] memory t = _totals(2);
        uint64[9] memory expected = [uint64(0), 0, 0, 0, 0, 0, 10e6, 10e6, 40e6];
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(t[b], expected[b], "rebuilt round 2 totals");
        }

        assertEq(_open(root1, 8, BUDGET_R2), 2);
        assertEq(_budget(), 400_000_000, "leftover $100 + $300");
        assertEq(_closeAndFinalize(), 7, "round 2 clears at bucket 7 (35c)");
        _settleAll(5);

        assertEq(_lastPayout(ADA), 0, "Ada: no double exit");
        assertEq(_lastPayout(BEN), 0, "Ben: no double exit");
        assertEq(_lastPayout(ELI), 350_000_000, "Eli exits at 35c: 10M * 35");
        assertEq(_lastPayout(CHI), 0);
        assertEq(_lastPayout(DEE), 0);
        assertEq(_cbal(ADA), 400_000_000, "Ada balance unchanged");
        assertEq(_cbal(BEN), 200_000_000, "Ben balance unchanged");
        assertEq(_cbal(ELI), 350_000_000);
        assertEq(_cbal(CHI), 0);
        assertEq(_cbal(DEE), 0);
        assertEq(_rem(ELI), 0);
        assertEq(_rem(CHI), CHI_CLAIM);
        assertEq(_rem(DEE), DEE_CLAIM);
        assertEq(_rem(ADA), 0);
        assertEq(_rem(BEN), 0);
        assertEq(_budget(), 50_000_000, "leftover $50");

        // ACL after two rounds: totals and budget contract-only; each victim reads only their own state.
        _assertContractOnly(exitFair.budgetHandle(), "budget");
        for (uint8 b = 1; b <= 8; ++b) {
            _assertContractOnly(exitFair.bucketTotal(2, b), "round 2 totals");
        }
        for (uint256 i = 0; i <= ELI; ++i) {
            _assertVictimOnly64(exitFair.remainingClaimOf(victims[i]), i, "remainingClaim victim-only");
            _assertVictimOnly64(exitFair.lastPayoutOf(victims[i]), i, "lastPayout victim-only");
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Under 5 participants: cancel, carry totals forward, later clear
    // ---------------------------------------------------------------------------------------------

    function test_UnderFive_CancelsThenNextRoundClears() public {
        _open(root1, 8, BUDGET_R1);
        _join(ADA, 2);
        _join(BEN, 4);
        _join(CHI, 8);
        _join(DEE, 0);
        uint64[9] memory before = _totals(1);

        vm.warp(_deadline());
        resetHCU();
        vm.prank(keeper);
        vm.expectEmit(true, true, true, true, address(exitFair));
        emit ExitFair.RoundCancelled(1, 4);
        exitFair.closeRound();
        assertEq(lastHCU().transaction, 0, "cancel performs NO FHE computation");

        ExitFair.Round memory r = exitFair.getRound(1);
        assertEq(uint8(r.state), uint8(ExitFair.RoundState.Cancelled));
        assertEq(r.winningBucket, 0);
        assertEq(euint8.unwrap(r.winnerHandle), bytes32(0), "no winner handle");
        for (uint8 b = 1; b <= 8; ++b) {
            assertFalse(acl.isAllowedForDecryption(euint64.unwrap(exitFair.bucketTotal(1, b))), "total public");
        }
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(exitFair.budgetHandle())), "budget public");
        assertEq(_budget(), BUDGET_R1, "budget untouched");
        assertEq(_min(ADA), 2);
        assertEq(_min(DEE), 255);
        assertEq(_rem(ADA), ADA_CLAIM);
        assertEq(_rem(CHI), CHI_CLAIM);

        // No settlement, rebuild or finalize on a cancelled round.
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Cancelled)
        );
        exitFair.settleBatch(5);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Cancelled)
        );
        exitFair.rebuildBatch(5);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Cancelled)
        );
        exitFair.finalizePrice(0, hex"00");

        // Round 2 opens right away; its totals are the CARRIED-FORWARD round 1 totals (same handles).
        _open(root1, 8, 0);
        uint64[9] memory carried = _totals(2);
        for (uint8 b = 1; b <= 8; ++b) {
            assertEq(carried[b], before[b], "carried totals");
            assertEq(euint64.unwrap(exitFair.bucketTotal(2, b)), euint64.unwrap(exitFair.bucketTotal(1, b)));
        }
        _join(ELI, 6); // 5th participant joins round 2 and adds into round 2's totals
        assertEq(_closeAndFinalize(), 4, "same scenario as round 1 of the spec -> b4");
        _settleAll(5);
        assertEq(_cbal(ADA), 400_000_000);
        assertEq(_cbal(BEN), 200_000_000);
        assertEq(_cbal(ELI), 0);
        assertEq(_budget(), 100_000_000);
    }

    // ---------------------------------------------------------------------------------------------
    // No clear: winner 0 -> Settled immediately, budget rolls over
    // ---------------------------------------------------------------------------------------------

    function test_NoClear_BudgetRollsOver() public {
        _open(root1, 8, 50_000_000); // $50
        _join(ADA, 1); // b1 = 20M units * 5c = 100_000_000 > 50_000_000 -> nothing affordable (monotonic)
        _join(BEN, 4);
        _join(CHI, 8);
        _join(DEE, 0);
        _join(ELI, 6);

        _close();
        euint8 wh = exitFair.getRound(1).winnerHandle;
        (uint8 w, bytes memory proof) = decryptPublicWithSignatures(wh);
        assertEq(w, 0);
        vm.recordLogs();
        exitFair.finalizePrice(w, proof);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 j = 0; j < logs.length; ++j) {
            assertTrue(logs[j].emitter != address(cusdc), "no cUSDC transfer at all");
        }
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settled));
        assertEq(exitFair.winningBucket(1), 0);

        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settled)
        );
        exitFair.settleBatch(5);

        assertEq(_budget(), 50_000_000, "100% rolled over");
        _assertContractOnly(exitFair.budgetHandle(), "rolled-over budget contract-only");
        for (uint256 i = 0; i <= ELI; ++i) {
            assertEq(_rem(i), claims[i], "claims unchanged");
            assertEq(euint64.unwrap(cusdc.confidentialBalanceOf(victims[i])), bytes32(0), "no payout");
        }

        // Next round: rebuild (Settled) then a bigger budget clears. b4: 30M*20 = 600M <= 50M+600M.
        _rebuildAll(5);
        _open(root1, 8, 600_000_000);
        assertEq(_budget(), 650_000_000);
        // b1: 20M*5=100M, b2/b3 same totals, b4: 30M*20=600M <= 650M, b5: 30M*25=750M > 650M -> b4
        assertEq(_closeAndFinalize(), 4);
        _settleAll(5);
        assertEq(_cbal(ADA), 400_000_000);
        assertEq(_cbal(BEN), 200_000_000);
        assertEq(_budget(), 50_000_000);
    }

    // ---------------------------------------------------------------------------------------------
    // Insufficient cUSDC balance: sent 0 != owed -> claim NOT zeroed
    // ---------------------------------------------------------------------------------------------

    /// @dev MOCKED: CUSDCMock.testOnlyBurn burns 500_000_000 of ExitFair's cUSDC after the price is final, so
    ///      ExitFair holds 200_000_000 against a tracked budget of 700_000_000. The real OZ ERC7984 transfer logic
    ///      (FHESafeMath.tryDecrease) then sends an encrypted 0 for Ada (owed 400M > 200M balance) and the full
    ///      200M for Ben (owed 200M == balance).
    function test_InsufficientBalance_ClaimNotZeroed() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4);
        cusdc.testOnlyBurn(address(exitFair), 500_000_000);
        assertEq(plaintextOf(cusdc.confidentialBalanceOf(address(exitFair))), 200_000_000);

        _settleAll(5);

        assertEq(_lastPayout(ADA), 0, "Ada: nothing sent");
        assertEq(_rem(ADA), ADA_CLAIM, "Ada: claim NOT zeroed when sent != owed");
        assertEq(_cbal(ADA), 0);
        assertEq(_lastPayout(BEN), 200_000_000, "Ben paid in full");
        assertEq(_rem(BEN), 0, "Ben: zeroed");
        assertEq(_budget(), 500_000_000, "budget only reduced by what was actually sent");
        assertEq(plaintextOf(cusdc.confidentialBalanceOf(address(exitFair))), 0);

        // Ada can still exit in a later round (claim + minimum carried).
        _rebuildAll(5);
        uint64[9] memory t = _totals(2);
        assertEq(t[2], ADA_CLAIM, "Ada still in bucket 2+");
        assertEq(t[4], ADA_CLAIM, "Ben (exited) adds 0");
    }

    // ---------------------------------------------------------------------------------------------
    // Batched settlement by a random address
    // ---------------------------------------------------------------------------------------------

    function test_BatchedSettle_ExactlyOnce() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4);

        address rando = makeAddr("rando");
        vm.prank(rando);
        exitFair.settleBatch(2);
        assertEq(exitFair.getRound(1).settleCursor, 2);
        assertEq(_cbal(ADA), 400_000_000);
        assertEq(_cbal(BEN), 200_000_000);

        vm.prank(fund);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.PreviousRoundNotDone.selector, uint256(1), ExitFair.RoundState.Settling)
        );
        exitFair.openRound(root1, 8, uint64(block.timestamp + 7 days), 0);

        vm.prank(rando);
        exitFair.settleBatch(2);
        assertEq(exitFair.getRound(1).settleCursor, 4);
        vm.prank(rando);
        exitFair.settleBatch(2); // only 1 left
        assertEq(exitFair.getRound(1).settleCursor, 5);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Settled));

        vm.prank(rando);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settled)
        );
        exitFair.settleBatch(2);

        // Paid exactly once.
        assertEq(_cbal(ADA), 400_000_000);
        assertEq(_cbal(BEN), 200_000_000);
        assertEq(_budget(), 100_000_000);
        assertEq(plaintextOf(cusdc.confidentialBalanceOf(address(exitFair))), 100_000_000);

        // Next round cannot open until rebuilt.
        vm.prank(fund);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.RebuildIncomplete.selector, uint256(1), 0, 5));
        exitFair.openRound(root1, 8, uint64(block.timestamp + 7 days), 0);
    }

    function test_SettleBatch_ZeroAndWrongState_Revert() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        vm.expectRevert(ExitFair.ZeroBatchSize.selector);
        exitFair.settleBatch(0);
        vm.expectRevert(ExitFair.ZeroBatchSize.selector);
        exitFair.rebuildBatch(0);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Open));
        exitFair.settleBatch(5);
        _close();
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Closed)
        );
        exitFair.settleBatch(5);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Closed)
        );
        exitFair.rebuildBatch(5);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Closed)
        );
        exitFair.closeRound();
    }

    // ---------------------------------------------------------------------------------------------
    // Every participant receives a transfer; identical log shape for exiters and holders
    // ---------------------------------------------------------------------------------------------

    function test_EveryParticipantGetsTransfer_IdenticalLogShape() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 4);

        // Settle one participant per transaction: Ada, Ben exit; Chi, Dee, Eli hold.
        Vm.Log[][] memory perTx = new Vm.Log[][](5);
        for (uint256 i = 0; i < 5; ++i) {
            vm.recordLogs();
            vm.prank(keeper);
            exitFair.settleBatch(1);
            perTx[i] = vm.getRecordedLogs();
        }

        bytes32 transferSig = IERC7984.ConfidentialTransfer.selector;
        bytes32 settledSig = ExitFair.ParticipantSettled.selector;
        for (uint256 i = 0; i < 5; ++i) {
            uint256 transfers;
            uint256 settled;
            for (uint256 j = 0; j < perTx[i].length; ++j) {
                Vm.Log memory l = perTx[i][j];
                if (l.emitter == address(cusdc) && l.topics[0] == transferSig) {
                    ++transfers;
                    assertEq(l.topics[1], bytes32(uint256(uint160(address(exitFair)))), "from ExitFair");
                    assertEq(l.topics[2], bytes32(uint256(uint160(victims[i]))), "to participant");
                }
                if (l.emitter == address(exitFair) && l.topics[0] == settledSig) {
                    ++settled;
                    assertEq(l.topics.length, 3);
                    assertEq(l.topics[1], bytes32(uint256(1)));
                    assertEq(l.topics[2], bytes32(uint256(uint160(victims[i]))));
                    assertEq(l.data.length, 0, "no outcome data");
                }
            }
            assertEq(transfers, 1, "exactly one confidentialTransfer per participant");
            assertEq(settled, 1, "exactly one ParticipantSettled per participant");
        }

        // Exiter (Ada) vs holders: the same sequence of (emitter, event) for the whole transaction.
        // The last tx additionally ends with RoundSettled, so compare it on the common prefix.
        for (uint256 i = 1; i < 5; ++i) {
            uint256 n = perTx[0].length;
            if (i == 4) assertEq(perTx[4].length, n + 1, "last tx = same shape + RoundSettled");
            else assertEq(perTx[i].length, n, "same log count");
            for (uint256 j = 0; j < n; ++j) {
                assertEq(perTx[i][j].emitter, perTx[0][j].emitter, "same emitter sequence");
                assertEq(perTx[i][j].topics[0], perTx[0][j].topics[0], "same event sequence");
            }
        }
        assertEq(perTx[4][perTx[4].length - 1].topics[0], ExitFair.RoundSettled.selector);
        assertEq(_cbal(ADA), 400_000_000);
        assertEq(_cbal(BEN), 200_000_000);
    }

    // ---------------------------------------------------------------------------------------------
    // closeRound / finalizePrice negatives
    // ---------------------------------------------------------------------------------------------

    function test_CloseRound_BeforeDeadline_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        uint64 dl = _deadline();
        vm.warp(dl - 1);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.DeadlineNotReached.selector, uint256(1), dl));
        exitFair.closeRound();
    }

    function test_CloseRound_NoRound_Reverts() public {
        vm.expectRevert(abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(0), ExitFair.RoundState.None));
        exitFair.closeRound();
    }

    function test_CloseRound_OnlyWinnerPublic() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _close();
        assertTrue(acl.isAllowedForDecryption(euint8.unwrap(exitFair.getRound(1).winnerHandle)));
        for (uint8 b = 1; b <= 8; ++b) {
            _assertContractOnly(exitFair.bucketTotal(1, b), "totals stay private after close");
        }
        _assertContractOnly(exitFair.budgetHandle(), "budget stays private after close");
    }

    function test_CloseRound_PriceCapLimitsWinner() public {
        _open(root1, 3, BUDGET_R1); // budget would afford b4, cap is 3
        _joinSpecFive();
        assertEq(_closeAndFinalize(), 3);
        _settleAll(5);
        assertEq(_cbal(ADA), 300_000_000, "20M * 15c");
        assertEq(_cbal(BEN), 0, "Ben's minimum b4 is above the cap");
        assertEq(_budget(), 400_000_000);
    }

    function test_FinalizePrice_BeforeClose_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        vm.expectRevert(abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Open));
        exitFair.finalizePrice(4, hex"00");
    }

    function test_FinalizePrice_WrongCleartext_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _close();
        (uint8 w, bytes memory proof) = decryptPublicWithSignatures(exitFair.getRound(1).winnerHandle);
        assertEq(w, 4);
        // The KMS signed (handle, 4): any other cleartext recovers a non-KMS signer.
        vm.expectPartialRevert(FHE.KMSInvalidSigner.selector);
        exitFair.finalizePrice(5, proof);
        vm.expectPartialRevert(FHE.KMSInvalidSigner.selector);
        exitFair.finalizePrice(8, proof);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Closed), "still Closed");
        assertEq(exitFair.winningBucket(1), 0);
        exitFair.finalizePrice(4, proof); // the genuine result still works
        assertEq(exitFair.winningBucket(1), 4);
        vm.expectRevert(
            abi.encodeWithSelector(ExitFair.WrongRoundState.selector, uint256(1), ExitFair.RoundState.Settling)
        );
        exitFair.finalizePrice(4, proof); // no replay
    }

    function test_FinalizePrice_BadProof_Reverts() public {
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _close();
        (uint8 w, bytes memory proof) = decryptPublicWithSignatures(exitFair.getRound(1).winnerHandle);

        vm.expectRevert(FHE.EmptyDecryptionProof.selector);
        exitFair.finalizePrice(w, "");

        bytes memory tampered = bytes.concat(proof);
        tampered[65] = bytes1(uint8(0)); // first signature's v byte: neither 27 nor 28 -> invalid
        vm.expectRevert(ECDSA.ECDSAInvalidSignature.selector);
        exitFair.finalizePrice(w, tampered);

        bytes memory truncated = new bytes(30);
        truncated[0] = proof[0];
        vm.expectRevert(FHE.DeserializingDecryptionProofFail.selector);
        exitFair.finalizePrice(w, truncated);

        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Closed));
    }

    function test_FinalizePrice_ProofForOtherHandle_Reverts() public {
        // Deployment A clears at b4; deployment B (cap 3) clears at b3. B's proof is for B's handle only.
        _open(root1, 8, BUDGET_R1);
        _joinSpecFive();
        _close();

        ExitFair b = new ExitFair(fund, IERC7984ERC20Wrapper(address(cusdc)));
        vm.prank(fund);
        b.openRound(root1, 3, uint64(block.timestamp + 1 days), 0);
        for (uint256 i = 0; i <= ELI; ++i) {
            (externalEuint8 enc, bytes memory ip) = encryptUint8(4, address(b), victims[i]);
            bytes32[] memory p = _proof(i);
            vm.prank(victims[i]);
            b.join(claims[i], p, enc, ip);
        }
        vm.warp(block.timestamp + 1 days);
        b.closeRound();
        (uint8 wb, bytes memory proofB) = decryptPublicWithSignatures(b.getRound(1).winnerHandle);
        vm.expectPartialRevert(FHE.KMSInvalidSigner.selector);
        exitFair.finalizePrice(wb, proofB);
        assertEq(uint8(exitFair.roundState(1)), uint8(ExitFair.RoundState.Closed));
    }

    // ---------------------------------------------------------------------------------------------
    // Late joiner under a NEW Merkle root; one join per victim ever
    // ---------------------------------------------------------------------------------------------

    function test_LateJoinerNewRoot_ExistingUnchanged() public {
        _round1(5);
        _rebuildAll(3);
        _open(root2, 8, BUDGET_R2);
        assertEq(exitFair.currentRoundId(), 2);

        // Ada is listed in root 2 but has already joined -> AlreadyJoined.
        bytes32[] memory p = _proof2(ADA);
        (externalEuint8 enc, bytes memory ip) = encryptUint8(8, address(exitFair), victims[ADA]);
        vm.prank(victims[ADA]);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.AlreadyJoined.selector, victims[ADA]));
        exitFair.join(ADA_CLAIM, p, enc, ip);

        // Fay was in root 1 but never joined, and is not in root 2 -> InvalidProof.
        p = _proof(FAY);
        (enc, ip) = encryptUint8(8, address(exitFair), victims[FAY]);
        vm.prank(victims[FAY]);
        vm.expectRevert(ExitFair.InvalidProof.selector);
        exitFair.join(FAY_CLAIM, p, enc, ip);

        _join2(HAL, 8);
        assertEq(exitFair.participantCount(), 6);
        assertEq(exitFair.participants(2), 1);
        assertTrue(exitFair.hasEverJoined(victims[HAL]));

        // Existing victims unchanged by the new root / late join.
        assertEq(_rem(ADA), 0);
        assertEq(_rem(BEN), 0);
        assertEq(_rem(CHI), CHI_CLAIM);
        assertEq(_rem(DEE), DEE_CLAIM);
        assertEq(_rem(ELI), ELI_CLAIM);
        assertEq(_min(ADA), 2);
        assertEq(_min(CHI), 8);
        assertEq(_min(ELI), 6);
        assertEq(_rem(HAL), HAL_CLAIM);

        uint64[9] memory t = _totals(2);
        assertEq(t[6], 10e6);
        assertEq(t[7], 10e6);
        assertEq(t[8], 55e6, "Chi 30M + Eli 10M + Hal 15M");

        // Budget $400: b7 = 10M*35 = 350M fits, b8 = 55M*40 = 2.2B does not -> b7, Eli exits, Hal holds.
        assertEq(_closeAndFinalize(), 7);
        _settleAll(4);
        assertEq(_lastPayout(ELI), 350_000_000);
        assertEq(_lastPayout(HAL), 0);
        assertEq(_rem(HAL), HAL_CLAIM);
        assertEq(_cbal(HAL), 0);
    }

    function test_HasEverJoined_PersistsAcrossRounds() public {
        _round1(5);
        _rebuildAll(5);
        _open(root1, 8, 0);
        bytes32[] memory p = _proof(BEN);
        (externalEuint8 enc, bytes memory ip) = encryptUint8(8, address(exitFair), victims[BEN]);
        vm.prank(victims[BEN]);
        vm.expectRevert(abi.encodeWithSelector(ExitFair.AlreadyJoined.selector, victims[BEN]));
        exitFair.join(BEN_CLAIM, p, enc, ip);
        assertTrue(exitFair.hasEverJoined(victims[BEN]));
        assertEq(exitFair.participants(2), 0);
        assertEq(exitFair.participantCount(), 5);
    }
}
