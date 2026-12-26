// Offline ExitFair + test USDC + cUSDC simulator for the Fund screen tests (plugged into MockChain as `chain.sim`).
// Follows src/ExitFair.sol for every rule the Fund screen depends on: onlyFund openRound with the previous-round
// checks, the 10-minute-free deadline rule (deadline > now), exact USDC pull, closeRound (< 5 people -> Cancelled),
// finalizePrice (proof + cleartext checked, <= cap), settleBatch (TokenPaused / ContractBlocked, cursor), rebuildBatch
// (RebuildAlreadyComplete, cursor). Encrypted values are never modelled: only public fields exist here.
import { decodeFunctionData, encodeErrorResult, encodeFunctionData, encodeFunctionResult, getAddress, keccak256, parseAbi, toHex, type Abi, type Hex } from "viem";
import { exitFairAbi } from "../lib/exitfair-abi";
import { CUSDC_ADDRESS, EXITFAIR_ADDRESS } from "../lib/config";
import { erc20Abi } from "../lib/fund-chain";

/** Public USDCMock address on BSC testnet (scripts/live-join/live-step2.mjs); only the simulator answers for it here. */
export const MOCK_USDC = getAddress("0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC");
/** Fund wallet of the simulated contract (a public test address, no key anywhere). */
export const SIM_FUND = getAddress("0x5eF1C0a7DD6e1f3e4D2cB8a9F0e1d2C3b4A59F0d".toLowerCase());
/** The only proof the simulated KMS check accepts (what the e2e public-decryption stand-in returns). */
export const MOCK_PROOF = "0xc0ffee00" as Hex;

const cusdcAbi = parseAbi(["function observerCount() view returns (uint256)", "function paused() view returns (bool)", "function isBlocked(address) view returns (bool)"]);
const ZERO32 = ("0x" + "0".repeat(64)) as Hex;

export type SimRound = {
  merkleRoot: Hex;
  deadline: bigint;
  addedBudget: bigint;
  priceCapBucket: number;
  winningBucket: number;
  state: number;
  joins: number;
  settleCursor: bigint;
  rebuildCursor: bigint;
  winnerHandle: Hex;
};

export class SimRevert extends Error {
  constructor(public data: Hex, public errorName: string) {
    super(`execution reverted: ${errorName}`);
  }
}
const revert = (errorName: string, args: readonly unknown[] = []): never => {
  throw new SimRevert(encodeErrorResult({ abi: exitFairAbi, errorName, args } as never), errorName);
};

export class FundSim {
  fund: string = SIM_FUND;
  /** rounds[0] is Round 1. */
  rounds: SimRound[] = [];
  /** participantList (join order, all rounds). */
  participants: string[] = [];
  usdcBalance = new Map<string, bigint>();
  /** allowance(owner -> ExitFair). */
  allowance = new Map<string, bigint>();
  paused = false;
  blocked = false;
  /** What the public decryption of the winner handle returns. */
  winner = 4;
  /** Simulated block time = test-process clock + this offset (seconds). */
  timeOffsetSec = 0;
  /** Every applied (mined) write, in order: "openRound", "approve:<amount>", ... */
  applied: string[] = [];

  now(): bigint {
    return BigInt(Math.floor(Date.now() / 1000) + this.timeOffsetSec);
  }
  get id(): bigint {
    return BigInt(this.rounds.length);
  }
  get cur(): SimRound | null {
    return this.rounds[this.rounds.length - 1] ?? null;
  }
  balanceOf(a: string) {
    return this.usdcBalance.get(a.toLowerCase()) ?? 0n;
  }
  allowanceOf(a: string) {
    return this.allowance.get(a.toLowerCase()) ?? 0n;
  }

  /** eth_call: a view answer, a dry-run result ("0x"), a thrown SimRevert, or undefined (not simulated here). */
  call(from: string, to: string, data: Hex): Hex | undefined {
    return this.exec(from, to, data, false);
  }

  /** Mines a write. Returns false if it reverts now (e.g. someone else already did the step). */
  apply(from: string, to: string, data: Hex): boolean {
    try {
      this.exec(from, to, data, true);
      return true;
    } catch (e) {
      if (e instanceof SimRevert) return false;
      throw e;
    }
  }

  /** Another actor (not the page) runs a step right now. */
  other(functionName: "closeRound" | "settleBatch" | "rebuildBatch" | "finalizePrice", args: readonly unknown[] = []) {
    const data = encodeFunctionData({ abi: exitFairAbi, functionName, args } as never);
    if (!this.apply("0x000000000000000000000000000000000000beef", EXITFAIR_ADDRESS, data)) throw new Error(`sim: ${functionName} reverted`);
  }

  private exec(fromRaw: string, toRaw: string, data: Hex, write: boolean): Hex | undefined {
    const from = (fromRaw || "0x0000000000000000000000000000000000000000").toLowerCase();
    const to = toRaw.toLowerCase();
    if (to === MOCK_USDC.toLowerCase()) return this.usdc(from, data, write);
    if (to === CUSDC_ADDRESS.toLowerCase()) {
      const { functionName, args } = decodeFunctionData({ abi: cusdcAbi, data });
      const enc = (result: unknown) => encodeFunctionResult({ abi: cusdcAbi, functionName, result } as never);
      if (functionName === "observerCount") return enc(2n);
      if (functionName === "paused") return enc(this.paused);
      return enc(String(args?.[0]).toLowerCase() === EXITFAIR_ADDRESS.toLowerCase() ? this.blocked : false);
    }
    if (to !== EXITFAIR_ADDRESS.toLowerCase()) return undefined;
    const { functionName, args = [] } = decodeFunctionData({ abi: exitFairAbi, data });
    const a = args as readonly unknown[];
    const enc = (result: unknown) => encodeFunctionResult({ abi: exitFairAbi, functionName, result } as never);
    const id = this.id;
    const r = this.cur;
    const len = BigInt(this.participants.length);
    switch (functionName) {
      case "currentRoundId":
        return enc(id);
      case "getRound": {
        const want = a[0] as bigint;
        const x = want >= 1n && want <= id ? this.rounds[Number(want) - 1] : null;
        return enc(
          x ?? { merkleRoot: ZERO32, deadline: 0n, addedBudget: 0n, priceCapBucket: 0, winningBucket: 0, state: 0, joins: 0, settleCursor: 0n, rebuildCursor: 0n, winnerHandle: ZERO32 },
        );
      }
      case "participantCount":
        return enc(len);
      case "participantList": {
        const i = Number(a[0] as bigint);
        if (i >= this.participants.length) revert("NoOpenRound"); // index out of range (any revert)
        return enc(getAddress(this.participants[i]));
      }
      case "fund":
        return enc(getAddress(this.fund));
      case "usdc":
        return enc(MOCK_USDC);
      case "cUSDC":
        return enc(CUSDC_ADDRESS);
      case "hasEverJoined":
        return enc(this.participants.some((p) => p.toLowerCase() === String(a[0]).toLowerCase()));
      case "openRound": {
        const [root, cap, deadline, budget] = a as [Hex, number, bigint, bigint];
        if (from !== this.fund.toLowerCase()) revert("NotFund");
        if (BigInt(root) === 0n) revert("InvalidMerkleRoot");
        if (cap === 0 || cap > 8) revert("InvalidPriceCap", [cap]);
        if (deadline <= this.now()) revert("InvalidDeadline", [deadline]);
        if (r) {
          if (r.state === 4) {
            if (r.rebuildCursor !== len) revert("RebuildIncomplete", [id, r.rebuildCursor, len]);
          } else if (r.state !== 5) revert("PreviousRoundNotDone", [id, r.state]);
        }
        if (budget > 0n && (this.allowanceOf(from) < budget || this.balanceOf(from) < budget)) revert("SafeERC20FailedOperation", [MOCK_USDC]);
        if (write) {
          this.rounds.push({ merkleRoot: root, deadline, addedBudget: budget, priceCapBucket: cap, winningBucket: 0, state: 1, joins: 0, settleCursor: 0n, rebuildCursor: 0n, winnerHandle: ZERO32 });
          if (budget > 0n) {
            this.allowance.set(from, this.allowanceOf(from) - budget);
            this.usdcBalance.set(from, this.balanceOf(from) - budget);
          }
          this.applied.push("openRound");
        }
        return enc(id + 1n);
      }
      case "closeRound": {
        if (!r || r.state !== 1) revert("WrongRoundState", [id, r?.state ?? 0]);
        if (this.now() < r!.deadline) revert("DeadlineNotReached", [id, r!.deadline]);
        if (write) {
          if (len < 5n) {
            r!.state = 5;
            r!.winningBucket = 0;
          } else {
            r!.state = 2;
            r!.winnerHandle = keccak256(toHex(`winner:${id}`));
          }
          this.applied.push("closeRound");
        }
        return "0x";
      }
      case "finalizePrice": {
        const [clear, proof] = a as [number, Hex];
        if (!r || r.state !== 2) revert("WrongRoundState", [id, r?.state ?? 0]);
        if (proof.toLowerCase() !== MOCK_PROOF || clear !== this.winner) revert("InvalidKMSSignatures");
        if (clear > r!.priceCapBucket) revert("InvalidWinningBucket", [clear]);
        if (write) {
          r!.winningBucket = clear;
          r!.state = clear === 0 ? 4 : 3;
          this.applied.push(`finalizePrice:${clear}`);
        }
        return "0x";
      }
      case "settleBatch": {
        const n = a[0] as bigint;
        if (n === 0n) revert("ZeroBatchSize");
        if (!r || r.state !== 3) revert("WrongRoundState", [id, r?.state ?? 0]);
        if (this.paused) revert("TokenPaused");
        if (this.blocked) revert("ContractBlocked");
        if (write) {
          const end = r!.settleCursor + n > len ? len : r!.settleCursor + n;
          r!.settleCursor = end;
          if (end === len) r!.state = 4;
          this.applied.push(`settleBatch:${n}`);
        }
        return "0x";
      }
      case "rebuildBatch": {
        const n = a[0] as bigint;
        if (n === 0n) revert("ZeroBatchSize");
        if (!r || r.state !== 4) revert("WrongRoundState", [id, r?.state ?? 0]);
        if (r!.rebuildCursor === len) revert("RebuildAlreadyComplete", [id]);
        if (write) {
          r!.rebuildCursor = r!.rebuildCursor + n > len ? len : r!.rebuildCursor + n;
          this.applied.push(`rebuildBatch:${n}`);
        }
        return "0x";
      }
      default:
        return undefined; // join, handle getters, ...: the plain MockChain answers
    }
  }

  private usdc(from: string, data: Hex, write: boolean): Hex {
    const { functionName, args = [] } = decodeFunctionData({ abi: erc20Abi as Abi, data }) as { functionName: string; args?: readonly unknown[] };
    const enc = (result: unknown) => encodeFunctionResult({ abi: erc20Abi, functionName, result } as never);
    switch (functionName) {
      case "balanceOf":
        return enc(this.balanceOf(String(args[0])));
      case "allowance":
        return enc(String(args[1]).toLowerCase() === EXITFAIR_ADDRESS.toLowerCase() ? this.allowanceOf(String(args[0])) : 0n);
      case "approve": {
        const [spender, amount] = args as [string, bigint];
        if (write && spender.toLowerCase() === EXITFAIR_ADDRESS.toLowerCase()) {
          this.allowance.set(from, amount);
          this.applied.push(`approve:${amount}`);
        }
        return enc(true);
      }
      case "mint": {
        const [to, amount] = args as [string, bigint];
        if (write) {
          this.usdcBalance.set(to.toLowerCase(), this.balanceOf(to) + amount);
          this.applied.push(`mint:${amount}`);
        }
        return "0x";
      }
      default:
        throw new Error(`sim: USDC ${functionName}`);
    }
  }
}
