// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @title ExitFair - confidential uniform-price exit for hack-recovery claims (Step 1 spike: openRound + join)
/// @notice Hack victims sell their recovery claim early to a recovery fund at ONE shared price, without revealing
///         their minimum acceptable price or whether they exited.
///
///         Price ladder: bucket b in 1..8 means b * 5 cents per $1 of claim (5c .. 40c). Bucket 0 = "no clear".
///         A victim's encrypted minimum bucket m means "I accept any price >= m". Out-of-range minimums
///         (0, or > 8) are silently mapped to 255 = "never exit", without reverting.
///
///         Claims are stored in $0.0001 units (uint64), so a later payout is `units * priceInCents`
///         (no encrypted division needed).
///
///         For every bucket b the contract keeps an encrypted running total of the claims willing to exit at
///         price b: bucketTotal[b] = sum of claimSize over victims with m <= b. Those totals are ACL-allowed to
///         this contract ONLY - not to the fund, not to any victim.
///
///         Visibility:
///         - public:       Merkle root of (address, claimSize), claim sizes (via Joined), price cap, deadline,
///                         participant count, and (later) the winning bucket.
///         - victim only:  their minimum bucket and remainingClaim (and later lastPayout).
///         - nobody:       bucket totals (and later the leftover budget).
///
/// @dev    STEP 1 SCOPE ONLY. Not implemented yet (see the ExitFair spec):
///         - TODO(budget): openRound wraps the fund's cUSDCMock (ERC7984, 0xbD87...9e78 on BSC Testnet) budget
///           into the contract as an encrypted balance; leftover budget stays contract-only.
///         - TODO(closeRound): after the deadline, freeze the round; enforce the 5-participant minimum
///           (a round with fewer than 5 joiners clears at bucket 0 = "no clear").
///         - TODO(finalizePrice): compute the highest bucket <= priceCap whose total cost fits the budget,
///           makePubliclyDecryptable ONLY the winning-bucket index, then verify the KMS result with
///           FHE.checkSignatures before publishing it.
///         - TODO(settleBatch / rebuildBatch): per-victim encrypted settlement in bounded batches (HCU limits):
///           exit = (m <= winner); payout = select(exit, remainingClaim * price, 0); remainingClaim updated;
///           lastPayout stored and allowed to the victim only.
///         - TODO(auto-carried minimums): non-exited victims carry their encrypted minimum into the next round.
///         - TODO(payouts): pay out in cUSDCMock (ERC7984 confidentialTransfer), amounts stay encrypted.
contract ExitFair is ZamaMultiChainConfig {
    // ---------------------------------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------------------------------

    /// @notice Number of price buckets on the ladder (1..8 = 5c..40c).
    uint8 public constant NUM_BUCKETS = 8;

    /// @notice Sentinel stored for a sanitised (invalid) minimum: the victim never exits.
    uint8 public constant NEVER_EXIT = 255;

    /// @notice Price of one bucket step, in cents per $1 of claim.
    uint8 public constant CENTS_PER_BUCKET = 5;

    // ---------------------------------------------------------------------------------------------
    // Types & storage
    // ---------------------------------------------------------------------------------------------

    /// @notice Public parameters of a round.
    struct Round {
        bytes32 merkleRoot; // root over leaves keccak256(bytes.concat(keccak256(abi.encode(victim, claimSize))))
        uint64 deadline; // join() must happen strictly before this timestamp
        uint8 priceCapBucket; // highest bucket the fund will ever clear at (1..8)
        uint32 participants; // public count of victims that joined
    }

    /// @notice The recovery fund (owner). Only it may open rounds.
    address public immutable fund;

    /// @notice Id of the latest round (0 = no round opened yet).
    uint256 public currentRoundId;

    mapping(uint256 roundId => Round) private _rounds;

    /// @dev bucketTotal[roundId][b], b in 1..8 (index 0 unused). Contract-only ACL.
    mapping(uint256 roundId => euint64[NUM_BUCKETS + 1]) private _bucketTotals;

    mapping(uint256 roundId => mapping(address victim => bool)) private _joined;

    /// @dev Latest encrypted minimum bucket per victim (1..8 or 255). ACL: this contract + the victim.
    mapping(address victim => euint8) private _minBucket;

    /// @dev Encrypted remaining claim per victim, in $0.0001 units. ACL: this contract + the victim.
    mapping(address victim => euint64) private _remainingClaim;

    // ---------------------------------------------------------------------------------------------
    // Events & errors
    // ---------------------------------------------------------------------------------------------

    /// @notice A new round was opened.
    event RoundOpened(uint256 indexed roundId, bytes32 merkleRoot, uint8 priceCapBucket, uint64 deadline);

    /// @notice A victim joined a round. Deliberately carries NOTHING about the minimum or exit status.
    event Joined(uint256 indexed roundId, address indexed victim, uint64 claimSize);

    error NotFund();
    error ZeroAddress();
    error InvalidPriceCap(uint8 priceCapBucket);
    error InvalidDeadline(uint64 deadline);
    error InvalidMerkleRoot();
    error RoundStillOpen(uint256 roundId);
    error NoOpenRound();
    error DeadlinePassed(uint256 roundId, uint64 deadline);
    error AlreadyJoined(uint256 roundId, address victim);
    error InvalidProof();
    error InvalidBucket(uint8 bucket);

    modifier onlyFund() {
        if (msg.sender != fund) revert NotFund();
        _;
    }

    /// @param fund_ The recovery fund address allowed to open rounds.
    constructor(address fund_) {
        if (fund_ == address(0)) revert ZeroAddress();
        fund = fund_;
    }

    // ---------------------------------------------------------------------------------------------
    // Fund actions
    // ---------------------------------------------------------------------------------------------

    /// @notice Opens a new round. All 8 bucket totals start as encrypted zeros, readable by this contract only.
    /// @param merkleRoot     Root of the victim list (address, claimSize), OpenZeppelin double-hashed leaves.
    /// @param priceCapBucket Highest bucket the fund may clear at, 1..8.
    /// @param deadline       Unix timestamp; join() is accepted strictly before it.
    /// @return roundId       The new round id.
    function openRound(bytes32 merkleRoot, uint8 priceCapBucket, uint64 deadline)
        external
        onlyFund
        returns (uint256 roundId)
    {
        if (merkleRoot == bytes32(0)) revert InvalidMerkleRoot();
        if (priceCapBucket == 0 || priceCapBucket > NUM_BUCKETS) revert InvalidPriceCap(priceCapBucket);
        if (deadline <= block.timestamp) revert InvalidDeadline(deadline);

        // Step 1 has no closeRound yet, so a new round may only start once the previous deadline has passed.
        // TODO(closeRound): require the previous round to be closed and settled instead.
        uint256 prev = currentRoundId;
        if (prev != 0 && block.timestamp < _rounds[prev].deadline) revert RoundStillOpen(prev);

        // TODO(budget): pull/wrap the fund's encrypted cUSDCMock budget here (ERC7984 confidentialTransferFrom)
        //               and keep the leftover budget as a contract-only euint64.

        roundId = prev + 1;
        currentRoundId = roundId;
        _rounds[roundId] =
            Round({merkleRoot: merkleRoot, deadline: deadline, priceCapBucket: priceCapBucket, participants: 0});

        euint64[NUM_BUCKETS + 1] storage totals = _bucketTotals[roundId];
        for (uint8 b = 1; b <= NUM_BUCKETS; ++b) {
            euint64 zero = FHE.asEuint64(0);
            FHE.allowThis(zero);
            totals[b] = zero;
        }

        emit RoundOpened(roundId, merkleRoot, priceCapBucket, deadline);
    }

    // ---------------------------------------------------------------------------------------------
    // Victim actions
    // ---------------------------------------------------------------------------------------------

    /// @notice Joins the current round with an encrypted minimum acceptable bucket.
    /// @dev    Every code path, storage write and event is independent of the encrypted value: an invalid
    ///         minimum (0 or > 8) is mapped to NEVER_EXIT with FHE.select and never causes a revert.
    /// @param claimSize    The victim's public claim size in $0.0001 units, as committed in the Merkle tree.
    /// @param proof        Merkle proof for leaf (msg.sender, claimSize).
    /// @param encMinBucket Encrypted minimum bucket (1..8), bound to this contract and msg.sender.
    /// @param inputProof   ZK proof of knowledge for `encMinBucket`.
    function join(uint64 claimSize, bytes32[] calldata proof, externalEuint8 encMinBucket, bytes calldata inputProof)
        external
    {
        uint256 roundId = currentRoundId;
        if (roundId == 0) revert NoOpenRound();
        Round storage round = _rounds[roundId];
        if (block.timestamp >= round.deadline) revert DeadlinePassed(roundId, round.deadline);
        if (_joined[roundId][msg.sender]) revert AlreadyJoined(roundId, msg.sender);

        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(msg.sender, claimSize))));
        if (!MerkleProof.verifyCalldata(proof, round.merkleRoot, leaf)) revert InvalidProof();

        _joined[roundId][msg.sender] = true;
        unchecked {
            ++round.participants;
        }

        euint8 m = _importMinBucket(encMinBucket, inputProof);
        euint64 claimEnc = FHE.asEuint64(claimSize);
        _accumulate(_bucketTotals[roundId], m, claimEnc);

        // Victim-private state.
        _minBucket[msg.sender] = m;
        FHE.allowThis(m);
        FHE.allow(m, msg.sender);

        _remainingClaim[msg.sender] = claimEnc;
        FHE.allowThis(claimEnc);
        FHE.allow(claimEnc, msg.sender);

        emit Joined(roundId, msg.sender, claimSize);
    }

    // ---------------------------------------------------------------------------------------------
    // Internal FHE helpers
    // ---------------------------------------------------------------------------------------------

    /// @dev Imports the encrypted minimum and sanitises it: valid range is 1..8, anything else => NEVER_EXIT.
    ///      Pure FHE.select - no branch or revert depends on the encrypted value.
    function _importMinBucket(externalEuint8 encMinBucket, bytes calldata inputProof) private returns (euint8 m) {
        m = FHE.fromExternal(encMinBucket, inputProof);
        ebool valid = FHE.and(FHE.ge(m, uint8(1)), FHE.le(m, NUM_BUCKETS));
        m = FHE.select(valid, m, FHE.asEuint8(NEVER_EXIT));
    }

    /// @dev Adds `claimEnc` to every bucket b (1..8) with m <= b, branch-free; all 8 buckets are always written.
    function _accumulate(euint64[NUM_BUCKETS + 1] storage totals, euint8 m, euint64 claimEnc) private {
        euint64 zero64 = FHE.asEuint64(0);
        for (uint8 b = 1; b <= NUM_BUCKETS; ++b) {
            euint64 updated = FHE.add(totals[b], FHE.select(FHE.le(m, b), claimEnc, zero64));
            FHE.allowThis(updated); // contract-only: never FHE.allow to a user or the fund
            totals[b] = updated;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Views (handles only - decryption is governed by the ACL)
    // ---------------------------------------------------------------------------------------------

    /// @notice Encrypted total of claims willing to exit at bucket `b` (1..8). Only this contract may decrypt.
    function bucketTotal(uint256 roundId, uint8 b) external view returns (euint64) {
        if (b == 0 || b > NUM_BUCKETS) revert InvalidBucket(b);
        return _bucketTotals[roundId][b];
    }

    /// @notice Encrypted minimum bucket of `victim` (1..8, or 255 = never exit). Only the victim may decrypt.
    function minBucketOf(address victim) external view returns (euint8) {
        return _minBucket[victim];
    }

    /// @notice Encrypted remaining claim of `victim` in $0.0001 units. Only the victim may decrypt.
    function remainingClaimOf(address victim) external view returns (euint64) {
        return _remainingClaim[victim];
    }

    /// @notice Public number of victims that joined `roundId`.
    function participants(uint256 roundId) external view returns (uint256) {
        return _rounds[roundId].participants;
    }

    /// @notice Whether `victim` joined `roundId` (joining is public; the minimum is not).
    function hasJoined(uint256 roundId, address victim) external view returns (bool) {
        return _joined[roundId][victim];
    }

    /// @notice Public parameters of `roundId`.
    function roundInfo(uint256 roundId)
        external
        view
        returns (bytes32 merkleRoot, uint8 priceCapBucket, uint64 deadline, uint32 participantCount)
    {
        Round storage r = _rounds[roundId];
        return (r.merkleRoot, r.priceCapBucket, r.deadline, r.participants);
    }
}
