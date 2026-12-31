// Chain reads + the join transaction. Same calls and order as the Phase 1 spike (components/Spike.tsx at 77b564e),
// moved out of the component so hooks can share them.
import {
  createWalletClient,
  custom,
  parseAbi,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type EIP1193Provider,
  type Hex,
} from "viem";
import { bscTestnet } from "viem/chains";
import { exitFairAbi } from "./exitfair-abi";
import { EXITFAIR_ADDRESS } from "./config";
import type { WatchDeps } from "./pending-tx";
import { readChain, type ReadDeps } from "./rpc";
import { payoutRoundOf } from "./payout-round";

// Every read below goes through readChain() (lib/rpc.ts): public RPC fallback list, then the wallet only if it is
// on chain 97, and a hard 12.5 s deadline per call.

export type RoundView = {
  id: bigint;
  merkleRoot: Hex;
  deadline: bigint;
  priceCapBucket: number;
  winningBucket: number;
  state: number;
  joins: number;
  participantCount: bigint;
  readAt: number;
};

/** `deps` overrides lib/rpc.ts defaults (unit tests only). */
export function readRound(deps?: Partial<ReadDeps>): Promise<RoundView> {
  return readChain(async (client) => {
    const id = await client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "currentRoundId" });
    const [r, pc] = await Promise.all([
      client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "getRound", args: [id] }),
      client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "participantCount" }),
    ]);
    return {
      id,
      merkleRoot: r.merkleRoot,
      deadline: r.deadline,
      priceCapBucket: r.priceCapBucket,
      winningBucket: r.winningBucket,
      state: r.state,
      joins: r.joins,
      participantCount: pc,
      readAt: Date.now(),
    };
  }, deps);
}

export function readAccount(account: Address): Promise<{ balance: bigint; joined: boolean }> {
  return readChain(async (client) => {
    const [balance, joined] = await Promise.all([
      client.getBalance({ address: account }),
      client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "hasEverJoined", args: [account] }),
    ]);
    return { balance, joined };
  });
}

const observerAbi = parseAbi(["function observerCount() view returns (uint256)"]);

/** Reads the payout token from ExitFair.cUSDC(), then its live observerCount(). Throws if either read fails. */
export function readObservers(): Promise<{ token: Address; count: bigint }> {
  return readChain(async (client) => {
    const token = await client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "cUSDC" });
    const count = await client.readContract({ address: token, abi: observerAbi, functionName: "observerCount" });
    return { token, count };
  });
}

export type CapsuleHandles = { minBucket: Hex; remainingClaim: Hex; lastPayout: Hex };

export function readCapsuleHandles(account: Address): Promise<CapsuleHandles> {
  return readChain(async (client) => {
    const [minBucket, remainingClaim, lastPayout] = await Promise.all([
      client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "minBucketOf", args: [account] }),
      client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "remainingClaimOf", args: [account] }),
      client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "lastPayoutOf", args: [account] }),
    ]);
    return { minBucket, remainingClaim, lastPayout };
  });
}

export const isZeroHandle = (h: Hex) => BigInt(h) === 0n;

export type JoinPhase = "simulating" | "wallet" | "mining";

/**
 * Dry-run (so a revert is explained before the wallet is asked), estimate gas (+30%), send from the wallet.
 * Returns as soon as the wallet hands back the hash: the caller persists it (lib/pending-tx.ts) and the receipt
 * is watched separately by watchPendingJoin(), so nothing after this point can be reported as "nothing sent".
 */
export async function sendJoinTx(
  eth: EIP1193Provider,
  account: Address,
  args: { claim: bigint; proof: Hex[]; handle: Hex; inputProof: Hex },
  onPhase: (p: JoinPhase) => void,
): Promise<Hex> {
  const a = [args.claim, args.proof, args.handle, args.inputProof] as const;
  onPhase("simulating");
  const { request } = await readChain((c) => c.simulateContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "join", args: a, account }));
  const gas = await readChain((c) => c.estimateContractGas({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "join", args: a, account }));
  onPhase("wallet");
  const wallet = createWalletClient({ account, chain: bscTestnet, transport: custom(eth) });
  return wallet.writeContract({ ...request, gas: (gas * 13n) / 10n });
}

/** RPC side of watchPendingJoin(): public BSC testnet RPCs first (lib/rpc.ts), the wallet's own RPC as a fallback for the nonce. */
export function pendingWatchDeps(eth: EIP1193Provider | null, deps?: Partial<ReadDeps>): WatchDeps {
  return {
    async getReceipt(hash) {
      try {
        const r = await readChain((c) => c.getTransactionReceipt({ hash }), deps);
        return { status: r.status, blockNumber: r.blockNumber, gasUsed: r.gasUsed };
      } catch (e) {
        if (e instanceof TransactionReceiptNotFoundError) return null;
        throw e;
      }
    },
    async getTxNonce(hash) {
      try {
        return (await readChain((c) => c.getTransaction({ hash }), deps)).nonce;
      } catch (e) {
        if (!(e instanceof TransactionNotFoundError)) throw e;
      }
      if (!eth) return null;
      try {
        const tx = (await eth.request({ method: "eth_getTransactionByHash", params: [hash] } as never)) as { nonce?: Hex } | null;
        return tx?.nonce ? Number(BigInt(tx.nonce)) : null;
      } catch {
        return null;
      }
    },
    async getMinedNonce(wallet) {
      return readChain((c) => c.getTransactionCount({ address: wallet as Address, blockTag: "latest" }), deps);
    },
    async isTxKnown(hash) {
      // Public RPCs first; a failed public read throws (the check is then not counted and the lock stays).
      try {
        await readChain((c) => c.getTransaction({ hash }), deps);
        return true;
      } catch (e) {
        if (!(e instanceof TransactionNotFoundError)) throw e;
      }
      // Extra look through the wallet's own node: if it still has the tx, it is not dropped. A wallet error is
      // ignored here (the public answer stands); it can only keep the lock, never release it.
      if (!eth) return false;
      try {
        const tx = await eth.request({ method: "eth_getTransactionByHash", params: [hash] } as never);
        return tx != null;
      } catch {
        return false;
      }
    },
    async getHasEverJoined(wallet) {
      return readChain((c) => c.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "hasEverJoined", args: [wallet as Address] }), deps);
    },
  };
}

// ------------------------------------------------------------------------------------- Replay + Live round reads
// PUBLIC reads only: currentRoundId, getRound, participantCount, participantList(i). Never eth_getLogs, never an
// encrypted-value getter (minBucketOf / remainingClaimOf / lastPayoutOf / budgetHandle / bucketTotal).

/** Public functions the Replay and Live round screens may call (test/live-round.test.ts enforces this list). */
export const PUBLIC_VIEW_FUNCTIONS = ["currentRoundId", "getRound", "participantCount", "participantList"] as const;

type RoundRecord = { merkleRoot: Hex; addedBudget: bigint; winningBucket: number; settleCursor: bigint; state: number };

/** Live public facts of the recorded test: Rounds 1 and 2 + the first `n` participants (join order). */
export function readReplayFacts(n: number, deps?: Partial<ReadDeps>) {
  return readChain(async (client) => {
    const round = (id: bigint) => client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "getRound", args: [id] });
    const [r1, r2, ...people] = await Promise.all([
      round(1n),
      round(2n),
      ...Array.from({ length: n }, (_, i) => client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "participantList", args: [BigInt(i)] })),
    ]);
    const pick = (r: RoundRecord) => ({ merkleRoot: r.merkleRoot, addedBudget: r.addedBudget, winningBucket: r.winningBucket, settleCursor: r.settleCursor, state: r.state });
    return { rounds: { 1: pick(r1 as RoundRecord), 2: pick(r2 as RoundRecord) }, participants: people as Address[], readAt: Date.now() };
  }, deps);
}

export type LiveRoundView = {
  id: bigint;
  merkleRoot: Hex;
  deadline: bigint;
  addedBudget: bigint;
  priceCapBucket: number;
  winningBucket: number;
  state: number;
  joins: number;
  settleCursor: bigint;
  participantCount: bigint;
  participants: Address[];
  readAt: number;
};

/**
 * Known participant addresses per contract. ExitFair.participantList is ONE append-only list for all rounds (join()
 * only ever pushes), so a refresh only needs the indices it has not read yet.
 */
export type ParticipantCache = Map<string, { roundId: bigint; list: Address[] }>;
const participantCache: ParticipantCache = new Map();

/**
 * The current round + every participant address: participantCount(), then participantList(i) only for the NEW
 * indices (cached.length .. count-1). Falls back to reading every index when the count shrinks, the round id goes
 * backwards or nothing is cached for this contract. The cache is updated only after the whole read succeeded.
 */
export function readLiveRound(deps?: Partial<ReadDeps>, cache: ParticipantCache = participantCache): Promise<LiveRoundView> {
  const key = EXITFAIR_ADDRESS.toLowerCase();
  return readChain(async (client) => {
    const id = await client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "currentRoundId" });
    const [r, pc] = await Promise.all([
      client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "getRound", args: [id] }),
      client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "participantCount" }),
    ]);
    const count = Number(pc);
    const known = cache.get(key);
    const reuse = known && known.list.length <= count && id >= known.roundId ? known.list : [];
    const fresh = (await Promise.all(
      Array.from({ length: count - reuse.length }, (_, j) =>
        client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "participantList", args: [BigInt(reuse.length + j)] }),
      ),
    )) as Address[];
    const participants = [...reuse, ...fresh];
    cache.set(key, { roundId: id, list: participants });
    return {
      id,
      merkleRoot: r.merkleRoot,
      deadline: r.deadline,
      addedBudget: r.addedBudget,
      priceCapBucket: r.priceCapBucket,
      winningBucket: r.winningBucket,
      state: r.state,
      joins: r.joins,
      settleCursor: r.settleCursor,
      participantCount: pc,
      participants,
      readAt: Date.now(),
    };
  }, deps);
}

// ------------------------------------------------------------------------------------- Join: payout round
/**
 * The round the wallet's lastPayoutOf value belongs to (lib/payout-round.ts explains the rule): the person's index
 * in participantList, then getRound(1..currentRoundId).settleCursor; the latest round whose cursor passed the index.
 * Public view reads only (currentRoundId, participantCount, participantList, getRound); never eth_getLogs.
 * null = no settlement has included this wallet yet.
 */
export function readPayoutRound(account: Address, deps?: Partial<ReadDeps>): Promise<bigint | null> {
  return readChain(async (client) => {
    const read = (functionName: "currentRoundId" | "participantCount") => client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName });
    const [id, pc] = await Promise.all([read("currentRoundId"), read("participantCount")]);
    const list = (await Promise.all(
      Array.from({ length: Number(pc) }, (_, i) => client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "participantList", args: [BigInt(i)] })),
    )) as Address[];
    const index = list.findIndex((a) => a.toLowerCase() === account.toLowerCase());
    if (index < 0) return null;
    const rounds = await Promise.all(
      Array.from({ length: Number(id) }, async (_, k) => {
        const rid = BigInt(k + 1);
        const r = await client.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "getRound", args: [rid] });
        return { id: rid, settleCursor: r.settleCursor };
      }),
    );
    return payoutRoundOf(index, rounds);
  }, deps);
}
