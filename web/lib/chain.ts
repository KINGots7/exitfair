// Chain reads + the join transaction. Same calls and order as the Phase 1 spike (components/Spike.tsx at 77b564e),
// moved out of the component so hooks can share them.
import { createPublicClient, createWalletClient, custom, http, parseAbi, type Address, type EIP1193Provider, type Hex } from "viem";
import { bscTestnet } from "viem/chains";
import { exitFairAbi } from "./exitfair-abi";
import { EXITFAIR_ADDRESS, RPC_URL } from "./config";
import { FlowError } from "./errors";

export const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC_URL) });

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

export async function readRound(): Promise<RoundView> {
  const id = await publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "currentRoundId" });
  const [r, pc] = await Promise.all([
    publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "getRound", args: [id] }),
    publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "participantCount" }),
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
}

export async function readAccount(account: Address): Promise<{ balance: bigint; joined: boolean }> {
  const [balance, joined] = await Promise.all([
    publicClient.getBalance({ address: account }),
    publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "hasEverJoined", args: [account] }),
  ]);
  return { balance, joined };
}

const observerAbi = parseAbi(["function observerCount() view returns (uint256)"]);

/** Reads the payout token from ExitFair.cUSDC(), then its live observerCount(). Throws if either read fails. */
export async function readObservers(): Promise<{ token: Address; count: bigint }> {
  const token = await publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "cUSDC" });
  const count = await publicClient.readContract({ address: token, abi: observerAbi, functionName: "observerCount" });
  return { token, count };
}

export type CapsuleHandles = { minBucket: Hex; remainingClaim: Hex; lastPayout: Hex };

export async function readCapsuleHandles(account: Address): Promise<CapsuleHandles> {
  const [minBucket, remainingClaim, lastPayout] = await Promise.all([
    publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "minBucketOf", args: [account] }),
    publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "remainingClaimOf", args: [account] }),
    publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "lastPayoutOf", args: [account] }),
  ]);
  return { minBucket, remainingClaim, lastPayout };
}

export const isZeroHandle = (h: Hex) => BigInt(h) === 0n;

export type JoinPhase = "simulating" | "wallet" | "mining";

/**
 * Dry-run (so a revert is explained before the wallet is asked), estimate gas (+30%), send from the wallet,
 * wait for the receipt. Throws FlowError("tx-failed") on a reverted receipt.
 */
export async function sendJoin(
  eth: EIP1193Provider,
  account: Address,
  args: { claim: bigint; proof: Hex[]; handle: Hex; inputProof: Hex },
  on: { phase: (p: JoinPhase) => void; hash: (h: Hex) => void },
) {
  const a = [args.claim, args.proof, args.handle, args.inputProof] as const;
  on.phase("simulating");
  const { request } = await publicClient.simulateContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "join", args: a, account });
  const gas = await publicClient.estimateContractGas({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "join", args: a, account });
  on.phase("wallet");
  const wallet = createWalletClient({ account, chain: bscTestnet, transport: custom(eth) });
  const hash = await wallet.writeContract({ ...request, gas: (gas * 13n) / 10n });
  on.hash(hash);
  on.phase("mining");
  const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (rc.status !== "success") throw new FlowError("tx-failed", `join reverted in block ${rc.blockNumber}`);
  return { hash, gasUsed: rc.gasUsed, block: rc.blockNumber };
}
