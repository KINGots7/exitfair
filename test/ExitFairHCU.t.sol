// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {console} from "forge-std/console.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {externalEuint8} from "encrypted-types/EncryptedTypes.sol";

import {ExitFair} from "../src/ExitFair.sol";
import {ExitFairBase, TestMerkle} from "./ExitFairBase.t.sol";

/// @notice HCU per transaction against the live BSC Testnet HCULimit (20,000,000 total / 5,000,000 depth).
///         Measured with fhevm-forge's metering stack: resetHCU() -> ONE call -> lastHCU().
contract ExitFairHCUTest is ExitFairBase {
    function _report(string memory what, FhevmHCUMeter memory hcu) internal pure {
        console.log(what);
        console.log("  HCU total (transaction):", hcu.transaction);
        console.log("  HCU depth (maxHandle):  ", hcu.maxHandle);
    }

    function _assertUnderLimits(FhevmHCUMeter memory hcu, string memory what) internal pure {
        assertGt(hcu.transaction, 0, "meter must register FHE work");
        assertLt(hcu.transaction, MAX_HCU_PER_TX, what);
        assertLt(hcu.maxHandle, MAX_HCU_DEPTH_PER_TX, what);
    }

    function test_HCU_OpenRound_WithBudget() public {
        resetHCU();
        _open(root1, 8, 700_000_000);
        FhevmHCUMeter memory hcu = lastHCU();
        _report("openRound(cap 8, +$700 wrapped) [round 1]", hcu);
        _assertUnderLimits(hcu, "openRound over HCU limit");
    }

    function test_HCU_Join() public {
        _open(root1, 8, 700_000_000);
        _join(ADA, 2); // warm: buckets already non-trivial

        address v = victims[CHI];
        bytes32[] memory p = _proof(CHI);
        (externalEuint8 enc, bytes memory inputProof) = encryptUint8(8, address(exitFair), v);
        resetHCU();
        vm.prank(v);
        exitFair.join(CHI_CLAIM, p, enc, inputProof);
        FhevmHCUMeter memory hcu = lastHCU();
        _report("join() [all 8 buckets]", hcu);
        console.log("  limit HCU per tx:       ", MAX_HCU_PER_TX);
        console.log("  limit HCU depth per tx: ", MAX_HCU_DEPTH_PER_TX);
        _assertUnderLimits(hcu, "join over HCU limit");
    }

    function test_HCU_CloseRound_Cap8() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        vm.warp(_deadline());
        resetHCU();
        exitFair.closeRound();
        FhevmHCUMeter memory hcu = lastHCU();
        _report("closeRound() [cap 8, 5 participants]", hcu);
        _assertUnderLimits(hcu, "closeRound over HCU limit");
    }

    function test_HCU_SettleBatch5_Round1() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        _closeAndFinalize();
        resetHCU();
        exitFair.settleBatch(5);
        FhevmHCUMeter memory hcu = lastHCU();
        _report("settleBatch(5) [round 1: 2 exit, 3 hold, fresh recipient balances]", hcu);
        _assertUnderLimits(hcu, "settleBatch(5) over HCU limit");
    }

    function test_HCU_SettleBatch5_Round2() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        _closeAndFinalize();
        _settleAll(5);
        _rebuildAll(5);
        _open(root1, 8, 300_000_000);
        _closeAndFinalize();
        resetHCU();
        exitFair.settleBatch(5);
        FhevmHCUMeter memory hcu = lastHCU();
        _report("settleBatch(5) [round 2: 1 exit, 4 encrypted-0, existing balances]", hcu);
        _assertUnderLimits(hcu, "settleBatch(5) over HCU limit");
    }

    function test_HCU_SettleBatch1() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        _closeAndFinalize();
        resetHCU();
        exitFair.settleBatch(1); // Ada (exiter); the FHE path is identical for every participant
        FhevmHCUMeter memory hcu = lastHCU();
        _report("settleBatch(1) [1 participant]", hcu);
        _assertUnderLimits(hcu, "settleBatch(1) over HCU limit");
    }

    function test_HCU_SettleBatch1_BlockedVictim() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        _closeAndFinalize();
        cusdc.setBlocked(victims[ADA], true); // would-be exiter, skipped: no transfer
        resetHCU();
        exitFair.settleBatch(1);
        FhevmHCUMeter memory hcu = lastHCU();
        _report("settleBatch(1) [blocked victim: skipped, lastPayout = encrypted 0]", hcu);
        _assertUnderLimits(hcu, "settleBatch(1) blocked over HCU limit");
    }

    function test_HCU_SettleBatch5_OneBlocked() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        _closeAndFinalize();
        cusdc.setBlocked(victims[CHI], true);
        resetHCU();
        exitFair.settleBatch(5);
        FhevmHCUMeter memory hcu = lastHCU();
        _report("settleBatch(5) [round 1, 1 of 5 blocked]", hcu);
        _assertUnderLimits(hcu, "settleBatch(5) one blocked over HCU limit");
    }

    /// @dev Recommended live batch sizes: settleBatch(10) and rebuildBatch(8) on the 16-participant pool.
    function test_HCU_RecommendedBatches_Settle10_Rebuild8() public {
        _bigPoolSettling();
        resetHCU();
        exitFair.settleBatch(10);
        FhevmHCUMeter memory hcu = lastHCU();
        _report("settleBatch(10) [recommended, 16-pool]", hcu);
        _assertUnderLimits(hcu, "settleBatch(10) over HCU limit");
        exitFair.settleBatch(10); // finish (6 left)
        resetHCU();
        exitFair.rebuildBatch(8);
        hcu = lastHCU();
        _report("rebuildBatch(8) [recommended, 16-pool, first call]", hcu);
        _assertUnderLimits(hcu, "rebuildBatch(8) over HCU limit");
    }

    function test_HCU_RebuildBatch1() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        _closeAndFinalize();
        _settleAll(5);
        resetHCU();
        exitFair.rebuildBatch(1); // first call: also initialises the 8 next-round totals to encrypted 0
        FhevmHCUMeter memory hcu = lastHCU();
        _report("rebuildBatch(1) [1 participant x 8 buckets, first call]", hcu);
        _assertUnderLimits(hcu, "rebuildBatch(1) over HCU limit");
        resetHCU();
        exitFair.rebuildBatch(1); // subsequent call
        hcu = lastHCU();
        _report("rebuildBatch(1) [1 participant x 8 buckets, later call]", hcu);
        _assertUnderLimits(hcu, "rebuildBatch(1) over HCU limit");
    }

    function test_HCU_RebuildBatch5() public {
        _open(root1, 8, 700_000_000);
        _joinSpecFive();
        _closeAndFinalize();
        _settleAll(5);
        resetHCU();
        exitFair.rebuildBatch(5);
        FhevmHCUMeter memory hcu = lastHCU();
        _report("rebuildBatch(5) [5 participants x 8 buckets]", hcu);
        _assertUnderLimits(hcu, "rebuildBatch(5) over HCU limit");
    }

    // ---------------------------------------------------------------------------------------------
    // Max safe batch sizes (measured, 16-participant pool)
    // ---------------------------------------------------------------------------------------------

    uint256 internal constant POOL = 16;

    /// @dev Fresh pool of POOL synthetic victims (claims $100..$1,600, minimums 1..8 cycling) and a $5,000 budget,
    ///      so the round clears (b7) with a mix of exiters and holders. Per-participant HCU is data-independent
    ///      (identical FHE sequence for everyone), so the cost is exactly linear in n - see the printed table.
    function _bigPoolSettling() internal {
        address[] memory vs = new address[](POOL);
        uint64[] memory cs = new uint64[](POOL);
        bytes32[] memory lv = new bytes32[](POOL);
        for (uint256 i = 0; i < POOL; ++i) {
            vs[i] = makeAddr(string.concat("pool", vm.toString(i)));
            cs[i] = uint64(1_000_000 * (i + 1));
            lv[i] = TestMerkle.leaf(vs[i], cs[i]);
        }
        _open(TestMerkle.root(lv), 8, 5_000_000_000);
        for (uint256 i = 0; i < POOL; ++i) {
            (externalEuint8 enc, bytes memory ip) = encryptUint8(uint8(i % 8) + 1, address(exitFair), vs[i]);
            bytes32[] memory p = TestMerkle.proof(lv, i);
            vm.prank(vs[i]);
            exitFair.join(cs[i], p, enc, ip);
        }
        _closeAndFinalize();
    }

    function _fits(FhevmHCUMeter memory hcu) internal pure returns (bool) {
        return hcu.transaction < MAX_HCU_PER_TX && hcu.maxHandle < MAX_HCU_DEPTH_PER_TX;
    }

    function test_HCU_MaxSafeBatchSizes() public {
        _bigPoolSettling();
        disableHCULimits(); // measure past the limit; the limit itself is checked against the live numbers
        uint256 snap = vm.snapshotState();

        uint256 maxSettle;
        console.log("settleBatch(n) HCU [fresh recipient balances]: n, total, depth");
        for (uint256 n = 1; n <= POOL; ++n) {
            vm.revertToState(snap);
            resetHCU();
            exitFair.settleBatch(n);
            FhevmHCUMeter memory hcu = lastHCU();
            console.log(n, hcu.transaction, hcu.maxHandle);
            if (_fits(hcu)) maxSettle = n;
            else break;
        }

        // Rebuild after a full settlement.
        vm.revertToState(snap);
        while (exitFair.roundState(1) == ExitFair.RoundState.Settling) {
            exitFair.settleBatch(8);
        }
        uint256 snap2 = vm.snapshotState();
        uint256 maxRebuild;
        console.log("rebuildBatch(n) HCU: n, total, depth");
        for (uint256 n = 1; n <= POOL; ++n) {
            vm.revertToState(snap2);
            resetHCU();
            exitFair.rebuildBatch(n);
            FhevmHCUMeter memory hcu = lastHCU();
            console.log(n, hcu.transaction, hcu.maxHandle);
            if (_fits(hcu)) maxRebuild = n;
            else break;
        }
        console.log("max safe settleBatch n: ", maxSettle);
        console.log("max safe rebuildBatch n:", maxRebuild);
        assertGe(maxSettle, 5, "settleBatch(5) must fit");
        assertGe(maxRebuild, 5, "rebuildBatch(5) must fit");
        assertEq(maxSettle, 12, "measured max safe settleBatch");
        assertEq(maxRebuild, 9, "measured max safe rebuildBatch");
    }
}
