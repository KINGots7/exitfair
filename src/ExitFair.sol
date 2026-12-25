// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

/// @notice Extra controls exposed by the live cUSDCMock (BSC Testnet): an owner-managed denylist and a global
///         pause. The live token rejects confidentialTransfer when paused or when the sender or recipient is
///         blocked, so ExitFair checks these public flags before paying.
interface ICUSDCControls {
    function isBlocked(address account) external view returns (bool);
    function paused() external view returns (bool);
}

/// @title ExitFair - confidential uniform-price early exit for hack-recovery claims (Step 2: full round lifecycle)
/// @notice Hack victims sell their recovery claim early to a recovery fund at ONE shared (uniform) price, without
///         revealing their minimum acceptable price or whether they exited.
///
///         PRICE LADDER. Bucket b in 1..8 means 5*b cents per $1 of claim (5c .. 40c). Bucket 0 = "no clear".
///         A victim's encrypted minimum bucket m means "I accept any price >= m". Out-of-range minimums (0 or > 8)
///         are mapped with FHE.select to NEVER_EXIT = 255 without reverting, so they can never exit.
///
///         UNITS. Claims are in $0.0001 units (uint64). The budget and all payouts are in cUSDC base units
///         (6 decimals, rate 1 to USDC). Because $0.0001 * cents = $0.000001, a payout in base units is EXACTLY
///         `claimUnits * cents` (e.g. $2,000 = 20_000_000 units at 20c -> 400_000_000 base units = $400.000000).
///         A bucket b is affordable iff `bucketTotalUnits[b] * (5*b) <= budgetBaseUnits`. No encrypted division.
///
///         VISIBILITY.
///         | data                                                       | who can read it                          |
///         |------------------------------------------------------------|------------------------------------------|
///         | victim list (Merkle root of (address, claimSize)), claims  | everyone                                 |
///         | who joined, participant count                              | everyone                                 |
///         | added budget per round, price cap, deadline, winning bucket| everyone                                 |
///         | minBucket, remainingClaim, lastPayout of victim v          | v only (FHE.allowThis + FHE.allow(h, v)) |
///         | bucket totals, budget / leftover budget                    | NOBODY (FHE.allowThis only, not the fund)|
///         Only the winning-bucket handle is ever made publicly decryptable (closeRound).
///
///         LIFECYCLE (per round r):
///           openRound (fund) -> Open --join*--> [deadline] --closeRound--> Cancelled (< 5 participants)
///                                                                       \-> Closed --finalizePrice--> Settled (bucket 0)
///                                                                                                  \-> Settling
///           Settling --settleBatch*--> Settled --rebuildBatch*--> next round's totals ready --> openRound(r+1)
///           Cancelled -------------------------------------------------------------------------> openRound(r+1)
///         A cancelled round changes no claim or minimum, so its bucket totals are CARRIED FORWARD unchanged
///         (handle copy) into the next round; rebuildBatch is only used after a Settled round.
///
///         TRUST ASSUMPTIONS / LIMITATIONS.
///         - The fund curates the Merkle list and could add fake victims (sock puppets) to shape the price; the
///           list must be verified off-chain against the hack's records.
///         - Joining is public: who joined and their (public) claim size are visible.
///         - Unwrapping cUSDC to USDC reveals the unwrapped amount.
///         - Small rounds leak clues: the public winning bucket + public claims + public budget can narrow down
///           individual choices. MIN_PARTICIPANTS = 5 mitigates but does not eliminate this.
///         - The cUSDC wrapper (rate 1) and the FHEVM/KMS stack are trusted.
///         - The cUSDC token owner can pause transfers or block addresses. A paused token or a blocked ExitFair
///           makes settleBatch revert with no state change (settlement resumes once resolved); a blocked victim
///           is skipped (claim kept, lastPayout = encrypted 0) and carried into the next round.
///         - cUSDC token observers (if any are configured on the token) can decrypt every balance and transfer
///           amount, including payouts and ExitFair's own balance (= leftover budget).
contract ExitFair is ZamaMultiChainConfig {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------------------------------

    /// @notice Number of price buckets on the ladder (1..8 = 5c..40c).
    uint8 public constant NUM_BUCKETS = 8;

    /// @notice Sentinel stored for a sanitised (invalid) minimum: the victim never exits.
    uint8 public constant NEVER_EXIT = 255;

    /// @notice Price of one bucket step, in cents per $1 of claim.
    uint8 public constant CENTS_PER_BUCKET = 5;

    /// @notice A round needs at least this many participants (ever joined) to clear; otherwise it is cancelled.
    uint256 public constant MIN_PARTICIPANTS = 5;

    /// @notice Cap on the sum of all claim units ever joined. Guarantees no uint64 overflow anywhere:
    ///         every bucket total <= MAX_TOTAL_CLAIM_UNITS, and total * 40 (highest price) <= type(uint64).max,
    ///         so `FHE.mul(total, 5*b)` and `FHE.mul(remainingClaim, cents)` never wrap. (~ $46 trillion.)
    uint64 public constant MAX_TOTAL_CLAIM_UNITS = type(uint64).max / (uint64(NUM_BUCKETS) * CENTS_PER_BUCKET);

    // ---------------------------------------------------------------------------------------------
    // Types & storage
    // ---------------------------------------------------------------------------------------------

    /// @notice None: never opened. Open: accepting joins until the deadline. Closed: winner computed, awaiting the
    ///         public decryption. Settling: winning bucket public, payouts in progress. Settled: payouts done.
    ///         Cancelled: fewer than MIN_PARTICIPANTS, nothing computed.
    enum RoundState {
        None,
        Open,
        Closed,
        Settling,
        Settled,
        Cancelled
    }

    /// @notice Public parameters and progress of a round.
    struct Round {
        bytes32 merkleRoot; // leaves keccak256(bytes.concat(keccak256(abi.encode(victim, claimSize))))
        uint64 deadline; // join() must happen strictly before this timestamp
        uint64 addedBudget; // public USDC amount (6 decimals) wrapped into the budget at openRound
        uint8 priceCapBucket; // highest bucket the fund will clear at (1..8)
        uint8 winningBucket; // public clearing bucket (0 = no clear / cancelled)
        RoundState state;
        uint32 joins; // victims that joined during this round
        uint256 settleCursor; // next index into participantList for settleBatch
        uint256 rebuildCursor; // next index into participantList for rebuildBatch (builds round r+1 totals)
        euint8 winnerHandle; // encrypted winning bucket (the ONLY publicly decryptable handle)
    }

    /// @notice The recovery fund. Only it may open rounds (and it funds the budget).
    address public immutable fund;

    /// @notice Confidential payout token (OpenZeppelin ERC7984ERC20Wrapper, e.g. cUSDCMock on BSC Testnet).
    IERC7984ERC20Wrapper public immutable cUSDC;

    /// @notice The underlying ERC20 (USDC, 6 decimals) the fund pays the budget in.
    IERC20 public immutable usdc;

    /// @notice Id of the latest round (0 = no round opened yet).
    uint256 public currentRoundId;

    /// @notice One join per victim EVER.
    mapping(address victim => bool) public hasEverJoined;

    /// @notice Every victim that ever joined, in join order. settleBatch / rebuildBatch iterate this list.
    address[] public participantList;

    /// @notice Public sum of all claim units ever joined (claims are public). Bounded by MAX_TOTAL_CLAIM_UNITS.
    uint256 public totalClaimUnits;

    /// @notice Public sum of all budget ever added (USDC base units). Bounded by type(uint64).max.
    uint256 public totalBudgetAdded;

    mapping(uint256 roundId => Round) private _rounds;

    /// @dev bucketTotal[roundId][b], b in 1..8 (index 0 unused). Contract-only ACL.
    mapping(uint256 roundId => euint64[NUM_BUCKETS + 1]) private _bucketTotals;

    /// @dev Encrypted minimum bucket per victim (1..8 or 255). Set once at join. ACL: contract + victim.
    mapping(address victim => euint8) private _minBucket;

    /// @dev Encrypted remaining claim per victim ($0.0001 units). Set once at join, zeroed on full payout.
    ///      ACL: contract + victim.
    mapping(address victim => euint64) private _remainingClaim;

    /// @dev Encrypted amount actually sent to the victim in the latest settlement. ACL: contract + victim.
    mapping(address victim => euint64) private _lastPayout;

    /// @dev Encrypted budget / leftover in cUSDC base units. Contract-only ACL (not even the fund).
    euint64 private _budget;

    // ---------------------------------------------------------------------------------------------
    // Events & errors (nothing here depends on an encrypted value)
    // ---------------------------------------------------------------------------------------------

    event RoundOpened(
        uint256 indexed roundId, bytes32 merkleRoot, uint8 priceCapBucket, uint64 deadline, uint64 addedBudget
    );
    /// @notice A victim joined. Deliberately carries NOTHING about the minimum.
    event Joined(uint256 indexed roundId, address indexed victim, uint64 claimSize);
    event RoundCancelled(uint256 indexed roundId, uint256 participantCount);
    /// @notice The encrypted winner was computed and made publicly decryptable.
    event RoundClosed(uint256 indexed roundId, euint8 winnerHandle);
    event PriceFinalized(uint256 indexed roundId, uint8 winningBucket);
    /// @notice Emitted identically for EVERY participant in settleBatch (exiters, holders, past exiters, and
    ///         victims skipped because they are publicly blocked on the token).
    event ParticipantSettled(uint256 indexed roundId, address indexed victim);
    event RoundSettled(uint256 indexed roundId);
    event RebuildProgress(uint256 indexed nextRoundId, uint256 cursor, uint256 total);

    error NotFund();
    error ZeroAddress();
    error UnsupportedToken();
    error InvalidPriceCap(uint8 priceCapBucket);
    error InvalidDeadline(uint64 deadline);
    error InvalidMerkleRoot();
    error BudgetOverflow();
    error PreviousRoundNotDone(uint256 roundId, RoundState state);
    error RebuildIncomplete(uint256 roundId, uint256 cursor, uint256 total);
    error NoOpenRound();
    error WrongRoundState(uint256 roundId, RoundState state);
    error DeadlinePassed(uint256 roundId, uint64 deadline);
    error DeadlineNotReached(uint256 roundId, uint64 deadline);
    error AlreadyJoined(address victim);
    error InvalidProof();
    error ClaimCapExceeded();
    error InvalidBucket(uint8 bucket);
    error InvalidWinningBucket(uint8 bucket);
    error ZeroBatchSize();
    error RebuildAlreadyComplete(uint256 roundId);
    error TokenPaused();
    error ContractBlocked();

    modifier onlyFund() {
        if (msg.sender != fund) revert NotFund();
        _;
    }

    /// @param fund_  The recovery fund address allowed to open rounds.
    /// @param cUSDC_ OpenZeppelin ERC7984ERC20Wrapper with rate() == 1 (6-decimal confidential USDC).
    constructor(address fund_, IERC7984ERC20Wrapper cUSDC_) {
        if (fund_ == address(0) || address(cUSDC_) == address(0)) revert ZeroAddress();
        // Budget is tracked as `addedBudget` base units, which equals the minted amount only at rate 1.
        if (cUSDC_.rate() != 1) revert UnsupportedToken();
        fund = fund_;
        cUSDC = cUSDC_;
        usdc = IERC20(cUSDC_.underlying());

        euint64 zero = FHE.asEuint64(0);
        FHE.allowThis(zero);
        _budget = zero;
    }

    // ---------------------------------------------------------------------------------------------
    // Fund actions
    // ---------------------------------------------------------------------------------------------

    /// @notice Opens the next round and optionally adds (public) budget, wrapped into contract-only cUSDC.
    /// @dev Round 1 opens immediately. Round N >= 2 requires round N-1 to be Cancelled (totals carried forward),
    ///      or Settled AND rebuildBatch to have covered every participant (totals rebuilt from current claims).
    ///      If addedBudget > 0 the fund must have approved this contract for `addedBudget` USDC.
    /// @param merkleRoot     Root of the victim list (address, claimSize), OpenZeppelin double-hashed leaves.
    ///                       A new root only admits NEW victims (one join per victim ever).
    /// @param priceCapBucket Highest bucket the fund may clear at, 1..8.
    /// @param deadline       Unix timestamp; join() is accepted strictly before it, closeRound() at or after it.
    /// @param addedBudget    USDC base units (6 decimals) pulled from the fund and wrapped into the budget.
    /// @return roundId       The new round id.
    function openRound(bytes32 merkleRoot, uint8 priceCapBucket, uint64 deadline, uint64 addedBudget)
        external
        onlyFund
        returns (uint256 roundId)
    {
        if (merkleRoot == bytes32(0)) revert InvalidMerkleRoot();
        if (priceCapBucket == 0 || priceCapBucket > NUM_BUCKETS) revert InvalidPriceCap(priceCapBucket);
        if (deadline <= block.timestamp) revert InvalidDeadline(deadline);

        uint256 prev = currentRoundId;
        roundId = prev + 1;
        euint64[NUM_BUCKETS + 1] storage totals = _bucketTotals[roundId];

        if (prev == 0) {
            // Round 1: fresh encrypted-zero totals, contract-only.
            euint64 zero = FHE.asEuint64(0);
            FHE.allowThis(zero);
            for (uint8 b = 1; b <= NUM_BUCKETS; ++b) {
                totals[b] = zero;
            }
        } else {
            Round storage p = _rounds[prev];
            if (p.state == RoundState.Cancelled) {
                // Nothing changed in a cancelled round: carry its totals (already contract-only) forward.
                euint64[NUM_BUCKETS + 1] storage prevTotals = _bucketTotals[prev];
                for (uint8 b = 1; b <= NUM_BUCKETS; ++b) {
                    totals[b] = prevTotals[b];
                }
            } else if (p.state == RoundState.Settled) {
                // Totals for `roundId` were written by rebuildBatch; require it to have covered everyone.
                uint256 len = participantList.length;
                if (p.rebuildCursor != len) revert RebuildIncomplete(prev, p.rebuildCursor, len);
            } else {
                revert PreviousRoundNotDone(prev, p.state);
            }
        }

        currentRoundId = roundId;
        Round storage r = _rounds[roundId];
        r.merkleRoot = merkleRoot;
        r.deadline = deadline;
        r.addedBudget = addedBudget;
        r.priceCapBucket = priceCapBucket;
        r.state = RoundState.Open;

        if (addedBudget > 0) {
            uint256 newTotal = totalBudgetAdded + addedBudget;
            if (newTotal > type(uint64).max) revert BudgetOverflow();
            totalBudgetAdded = newTotal;

            // The added amount is public by design; the running budget/leftover stays contract-only.
            euint64 newBudget = FHE.add(_budget, addedBudget);
            FHE.allowThis(newBudget);
            _budget = newBudget;
        }
        emit RoundOpened(roundId, merkleRoot, priceCapBucket, deadline, addedBudget);

        // Interactions last: pull USDC from the fund and wrap it 1:1 into this contract's cUSDC balance.
        if (addedBudget > 0) {
            usdc.safeTransferFrom(msg.sender, address(this), addedBudget);
            usdc.forceApprove(address(cUSDC), addedBudget);
            cUSDC.wrap(address(this), addedBudget);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Victim actions
    // ---------------------------------------------------------------------------------------------

    /// @notice Joins the current round with an encrypted minimum acceptable bucket. One join per victim EVER:
    ///         the minimum and claim are carried automatically into every later round.
    /// @dev    Every code path, storage write and event is independent of the encrypted value: an invalid
    ///         minimum (0 or > 8) is mapped to NEVER_EXIT with FHE.select and never causes a revert.
    /// @param claimSize    The victim's public claim size in $0.0001 units, as committed in the Merkle tree.
    /// @param proof        Merkle proof for leaf (msg.sender, claimSize) against the current round's root.
    /// @param encMinBucket Encrypted minimum bucket (1..8), bound to this contract and msg.sender.
    /// @param inputProof   ZK proof of knowledge for `encMinBucket`.
    function join(uint64 claimSize, bytes32[] calldata proof, externalEuint8 encMinBucket, bytes calldata inputProof)
        external
    {
        uint256 roundId = currentRoundId;
        if (roundId == 0) revert NoOpenRound();
        Round storage round = _rounds[roundId];
        if (round.state != RoundState.Open) revert WrongRoundState(roundId, round.state);
        if (block.timestamp >= round.deadline) revert DeadlinePassed(roundId, round.deadline);
        if (hasEverJoined[msg.sender]) revert AlreadyJoined(msg.sender);

        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(msg.sender, claimSize))));
        if (!MerkleProof.verifyCalldata(proof, round.merkleRoot, leaf)) revert InvalidProof();

        uint256 newTotalClaims = totalClaimUnits + claimSize;
        if (newTotalClaims > MAX_TOTAL_CLAIM_UNITS) revert ClaimCapExceeded();
        totalClaimUnits = newTotalClaims;

        hasEverJoined[msg.sender] = true;
        participantList.push(msg.sender);
        unchecked {
            ++round.joins;
        }

        euint8 m = _importMinBucket(encMinBucket, inputProof);
        euint64 claimEnc = FHE.asEuint64(claimSize);
        _accumulate(_bucketTotals[roundId], m, claimEnc, FHE.asEuint64(0));

        // Victim-private state, written once and never reset by later rounds.
        _minBucket[msg.sender] = m;
        FHE.allowThis(m);
        FHE.allow(m, msg.sender);

        _remainingClaim[msg.sender] = claimEnc;
        FHE.allowThis(claimEnc);
        FHE.allow(claimEnc, msg.sender);

        emit Joined(roundId, msg.sender, claimSize);
    }

    // ---------------------------------------------------------------------------------------------
    // Permissionless round progression
    // ---------------------------------------------------------------------------------------------

    /// @notice Closes the current round after its deadline. Anyone may call.
    /// @dev    < MIN_PARTICIPANTS: Cancelled, winningBucket 0, NO FHE work, nothing made decryptable.
    ///         Otherwise computes the encrypted winner = highest b <= priceCap with total[b] * 5b <= budget:
    ///           winner = 0; for b in 1..cap: winner = select(le(mul(total[b], 5b), budget), b, winner)
    ///         Cost is monotonic non-decreasing in b (total[b] is a sum over a growing set of victims {m <= b}
    ///         and the price 5b grows), so the affordable buckets form a prefix {1..k} and the last fitting b is
    ///         the highest affordable one. A bucket whose total is 0 costs 0 and therefore "fits": if the lowest
    ///         willing minimum is above every affordable bucket, the round clears at a price nobody accepted and
    ///         nobody is paid. Overflow: total[b] <= MAX_TOTAL_CLAIM_UNITS so total[b] * 40 <= type(uint64).max.
    ///         ONLY the winner handle is made publicly decryptable - never totals or budget.
    function closeRound() external {
        uint256 roundId = currentRoundId;
        Round storage r = _rounds[roundId];
        if (roundId == 0 || r.state != RoundState.Open) revert WrongRoundState(roundId, r.state);
        if (block.timestamp < r.deadline) revert DeadlineNotReached(roundId, r.deadline);

        uint256 count = participantList.length;
        if (count < MIN_PARTICIPANTS) {
            r.state = RoundState.Cancelled;
            r.winningBucket = 0;
            emit RoundCancelled(roundId, count);
            return;
        }

        euint64[NUM_BUCKETS + 1] storage totals = _bucketTotals[roundId];
        euint64 budget = _budget;
        euint8 winner = FHE.asEuint8(0);
        uint8 cap = r.priceCapBucket;
        for (uint8 b = 1; b <= cap; ++b) {
            euint64 cost = FHE.mul(totals[b], uint64(b) * CENTS_PER_BUCKET);
            ebool fits = FHE.le(cost, budget);
            winner = FHE.select(fits, FHE.asEuint8(b), winner);
        }
        FHE.allowThis(winner);
        FHE.makePubliclyDecryptable(winner);

        r.winnerHandle = winner;
        r.state = RoundState.Closed;
        emit RoundClosed(roundId, winner);
    }

    /// @notice Publishes the KMS-decrypted winning bucket after verifying its signatures. Anyone may call.
    /// @param cleartextBucket The decrypted winner (0..priceCap).
    /// @param decryptionProof KMS public-decryption proof for the stored winner handle.
    function finalizePrice(uint8 cleartextBucket, bytes calldata decryptionProof) external {
        uint256 roundId = currentRoundId;
        Round storage r = _rounds[roundId];
        if (roundId == 0 || r.state != RoundState.Closed) revert WrongRoundState(roundId, r.state);

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint8.unwrap(r.winnerHandle);
        FHE.checkSignatures(handles, abi.encode(cleartextBucket), decryptionProof);
        if (cleartextBucket > r.priceCapBucket) revert InvalidWinningBucket(cleartextBucket);

        r.winningBucket = cleartextBucket;
        emit PriceFinalized(roundId, cleartextBucket);
        if (cleartextBucket == 0) {
            // No clear: nothing to pay, the budget rolls over (still encrypted, contract-only).
            r.state = RoundState.Settled;
            emit RoundSettled(roundId);
        } else {
            r.state = RoundState.Settling;
        }
    }

    /// @notice Pays the next `maxCount` participants at the public winning price. Permissionless.
    /// @dev EVERY non-blocked participant goes through the identical FHE path and receives a confidentialTransfer
    ///      (holders and past exiters receive an encrypted 0). A claim is zeroed only if the amount actually sent
    ///      equals the amount owed. The cursor advances before any external call, so no one can be paid twice.
    ///      TOKEN CONTROLS. If the cUSDC token is paused, or ExitFair itself is blocked on it, the call reverts
    ///      (TokenPaused / ContractBlocked) before ANY state write, so settlement simply resumes later.
    ///      A victim blocked on the token is skipped: no transfer, remainingClaim and budget unchanged,
    ///      lastPayout = a fresh encrypted 0 (victim-readable), ParticipantSettled still emitted; rebuildBatch
    ///      carries their claim into the next round. Blocked status is PUBLIC on the token, so taking a different
    ///      code path for a blocked victim reveals nothing about their encrypted minimum or whether they would exit.
    function settleBatch(uint256 maxCount) external {
        if (maxCount == 0) revert ZeroBatchSize();
        uint256 roundId = currentRoundId;
        Round storage r = _rounds[roundId];
        if (roundId == 0 || r.state != RoundState.Settling) revert WrongRoundState(roundId, r.state);

        ICUSDCControls controls = ICUSDCControls(address(cUSDC));
        if (controls.paused()) revert TokenPaused();
        if (controls.isBlocked(address(this))) revert ContractBlocked();

        uint256 len = participantList.length;
        uint256 start = r.settleCursor;
        uint256 end = start + maxCount;
        if (end > len) end = len;
        r.settleCursor = end;

        uint8 winning = r.winningBucket;
        uint64 cents = uint64(winning) * CENTS_PER_BUCKET;
        euint64 zero = FHE.asEuint64(0);
        euint64 budget = _budget;

        for (uint256 i = start; i < end; ++i) {
            address v = participantList[i];
            if (controls.isBlocked(v)) {
                _skipBlocked(v);
            } else {
                budget = _settleOne(v, winning, cents, zero, budget);
            }
            emit ParticipantSettled(roundId, v);
        }
        _budget = budget;

        if (end == len) {
            r.state = RoundState.Settled;
            emit RoundSettled(roundId);
        }
    }

    /// @notice Builds the NEXT round's 8 bucket totals from EVERY participant's current state. Permissionless,
    ///         only after the current round is Settled. total[b] += select(minBucket[v] <= b, remainingClaim[v], 0).
    /// @dev Exited victims have remainingClaim 0 and add an encrypted 0 through the identical code path.
    function rebuildBatch(uint256 maxCount) external {
        if (maxCount == 0) revert ZeroBatchSize();
        uint256 roundId = currentRoundId;
        Round storage r = _rounds[roundId];
        if (roundId == 0 || r.state != RoundState.Settled) revert WrongRoundState(roundId, r.state);

        uint256 len = participantList.length;
        uint256 start = r.rebuildCursor;
        if (start == len) revert RebuildAlreadyComplete(roundId);
        uint256 end = start + maxCount;
        if (end > len) end = len;
        r.rebuildCursor = end;

        euint64[NUM_BUCKETS + 1] storage next = _bucketTotals[roundId + 1];
        euint64 zero = FHE.asEuint64(0);
        if (start == 0) {
            FHE.allowThis(zero);
            for (uint8 b = 1; b <= NUM_BUCKETS; ++b) {
                next[b] = zero;
            }
        }
        for (uint256 i = start; i < end; ++i) {
            address v = participantList[i];
            _accumulate(next, _minBucket[v], _remainingClaim[v], zero);
        }
        emit RebuildProgress(roundId + 1, end, len);
    }

    // ---------------------------------------------------------------------------------------------
    // Internal FHE helpers
    // ---------------------------------------------------------------------------------------------

    /// @dev One participant's settlement - the identical FHE sequence for everyone. Returns the new budget.
    ///      eligible = remainingClaim > 0 AND minBucket <= winning; owed = eligible ? remainingClaim * cents : 0;
    ///      sent = actual transferred amount (the ERC7984 transfers an encrypted 0 if the balance is short);
    ///      the claim is zeroed only if eligible AND sent == owed.
    function _settleOne(address v, uint8 winning, uint64 cents, euint64 zero, euint64 budget)
        private
        returns (euint64)
    {
        euint64 rem = _remainingClaim[v];
        ebool eligible = FHE.and(FHE.gt(rem, uint64(0)), FHE.le(_minBucket[v], winning));
        euint64 owed = FHE.select(eligible, FHE.mul(rem, cents), zero);
        FHE.allowTransient(owed, address(cUSDC));
        euint64 sent = cUSDC.confidentialTransfer(v, owed);

        ebool paidFull = FHE.and(eligible, FHE.eq(sent, owed));
        rem = FHE.select(paidFull, zero, rem);
        FHE.allowThis(rem);
        FHE.allow(rem, v);
        _remainingClaim[v] = rem;

        FHE.allowThis(sent);
        FHE.allow(sent, v);
        _lastPayout[v] = sent;

        budget = FHE.sub(budget, sent);
        FHE.allowThis(budget); // contract-only
        return budget;
    }

    /// @dev A victim blocked on the cUSDC token cannot receive a transfer (the live token would revert). Their
    ///      claim and the budget are left untouched and lastPayout becomes a fresh encrypted 0 for them to read.
    function _skipBlocked(address v) private {
        euint64 none = FHE.asEuint64(0);
        FHE.allowThis(none);
        FHE.allow(none, v);
        _lastPayout[v] = none;
    }

    /// @dev Imports the encrypted minimum and sanitises it: valid range is 1..8, anything else => NEVER_EXIT.
    function _importMinBucket(externalEuint8 encMinBucket, bytes calldata inputProof) private returns (euint8 m) {
        m = FHE.fromExternal(encMinBucket, inputProof);
        ebool valid = FHE.and(FHE.ge(m, uint8(1)), FHE.le(m, NUM_BUCKETS));
        m = FHE.select(valid, m, FHE.asEuint8(NEVER_EXIT));
    }

    /// @dev Adds `amount` to every bucket b (1..8) with m <= b, branch-free; all 8 buckets are always written.
    function _accumulate(euint64[NUM_BUCKETS + 1] storage totals, euint8 m, euint64 amount, euint64 zero) private {
        for (uint8 b = 1; b <= NUM_BUCKETS; ++b) {
            euint64 updated = FHE.add(totals[b], FHE.select(FHE.le(m, b), amount, zero));
            FHE.allowThis(updated); // contract-only: never FHE.allow to a user or the fund
            totals[b] = updated;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Views (handles only - decryption is governed by the ACL)
    // ---------------------------------------------------------------------------------------------

    /// @notice Number of victims that ever joined.
    function participantCount() external view returns (uint256) {
        return participantList.length;
    }

    /// @notice Encrypted total of claims willing to exit at bucket `b` (1..8) in `roundId`. Contract-only.
    function bucketTotal(uint256 roundId, uint8 b) external view returns (euint64) {
        if (b == 0 || b > NUM_BUCKETS) revert InvalidBucket(b);
        return _bucketTotals[roundId][b];
    }

    /// @notice Encrypted budget / leftover handle. Contract-only (the fund cannot decrypt it).
    function budgetHandle() external view returns (euint64) {
        return _budget;
    }

    /// @notice Encrypted minimum bucket of `victim` (1..8, or 255 = never exit). Victim-only.
    function minBucketOf(address victim) external view returns (euint8) {
        return _minBucket[victim];
    }

    /// @notice Encrypted remaining claim of `victim` in $0.0001 units. Victim-only.
    function remainingClaimOf(address victim) external view returns (euint64) {
        return _remainingClaim[victim];
    }

    /// @notice Encrypted amount sent to `victim` in the latest settlement (cUSDC base units). Victim-only.
    function lastPayoutOf(address victim) external view returns (euint64) {
        return _lastPayout[victim];
    }

    /// @notice Number of victims that joined during `roundId`.
    function participants(uint256 roundId) external view returns (uint256) {
        return _rounds[roundId].joins;
    }

    /// @notice Full public record of `roundId`.
    function getRound(uint256 roundId) external view returns (Round memory) {
        return _rounds[roundId];
    }

    /// @notice Public parameters of `roundId`.
    function roundInfo(uint256 roundId)
        external
        view
        returns (bytes32 merkleRoot, uint8 priceCapBucket, uint64 deadline, uint32 joins)
    {
        Round storage r = _rounds[roundId];
        return (r.merkleRoot, r.priceCapBucket, r.deadline, r.joins);
    }

    /// @notice Lifecycle state of `roundId`.
    function roundState(uint256 roundId) external view returns (RoundState) {
        return _rounds[roundId].state;
    }

    /// @notice Public winning bucket of `roundId` (0 = no clear / cancelled / not finalized).
    function winningBucket(uint256 roundId) external view returns (uint8) {
        return _rounds[roundId].winningBucket;
    }
}
