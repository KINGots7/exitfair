// Fund screen chain access: public reads (through lib/rpc.ts readChain: public RPC fallback list, then the wallet on
// chain 97 only) and the fund-screen transactions (dry run + gas estimate + tBNB check from the connected account,
// then the wallet signs in the browser; no key ever exists in the app).
//
// PRIVACY: only public fields are read. Never budgetHandle, bucketTotal, totalBudgetAdded (leftover), minBucketOf,
// remainingClaimOf or lastPayoutOf (test/fund.test.ts scans this file for them).
import { createWalletClient, custom, parseAbi, type Address, type EIP1193Provider, type Hex, type PublicClient } from "viem";
import { bscTestnet } from "viem/chains";
import { exitFairAbi } from "./exitfair-abi";
import { EXITFAIR_ADDRESS } from "./config";
import { readChain, type ReadDeps } from "./rpc";
import { FundFlowError } from "./fund-errors";
import { REBUILD_BATCH, SETTLE_BATCH, type FundAction, type FundRound } from "./fund";

/** ExitFair functions the Fund screen may call (test/fund.test.ts checks nothing private is read). */
export const FUND_VIEW_FUNCTIONS = ["currentRoundId", "getRound", "participantCount", "fund", "usdc", "cUSDC", "hasEverJoined"] as const;

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  // Testnet USDCMock only (scripts/live-join/live-step2.mjs uses the same function).
  "function mint(address to, uint256 amount)",
]);
/** Public controls of the live cUSDCMock (src/ExitFair.sol ICUSDCControls). */
export const controlsAbi = parseAbi(["function paused() view returns (bool)", "function isBlocked(address account) view returns (bool)"]);

export type FundView = FundRound & {
  fund: Address;
  usdc: Address;
  cusdc: Address;
  /** Public token flags; null when the read failed (the contract still enforces them). */
  paused: boolean | null;
  blocked: boolean | null;
  readAt: number;
};

const ef = <F extends string>(c: PublicClient, functionName: F, args?: readonly unknown[]) =>
  c.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName, args } as never) as Promise<unknown>;

/** Round + fund facts. One readChain() = one whole load. */
export function readFundView(deps?: Partial<ReadDeps>): Promise<FundView> {
  return readChain(async (c) => {
    const id = (await ef(c, "currentRoundId")) as bigint;
    const [r, pc, fund, usdc, cusdc] = (await Promise.all([ef(c, "getRound", [id]), ef(c, "participantCount"), ef(c, "fund"), ef(c, "usdc"), ef(c, "cUSDC")])) as [
      { merkleRoot: Hex; deadline: bigint; addedBudget: bigint; priceCapBucket: number; winningBucket: number; state: number; settleCursor: bigint; rebuildCursor: bigint; winnerHandle: Hex },
      bigint,
      Address,
      Address,
      Address,
    ];
    const flag = (p: Promise<unknown>) => p.then((v) => v as boolean).catch(() => null);
    const [paused, blocked] = await Promise.all([
      flag(c.readContract({ address: cusdc, abi: controlsAbi, functionName: "paused" })),
      flag(c.readContract({ address: cusdc, abi: controlsAbi, functionName: "isBlocked", args: [EXITFAIR_ADDRESS] })),
    ]);
    return {
      id,
      state: r.state,
      deadline: r.deadline,
      priceCapBucket: r.priceCapBucket,
      winningBucket: r.winningBucket,
      addedBudget: r.addedBudget,
      settleCursor: r.settleCursor,
      rebuildCursor: r.rebuildCursor,
      participantCount: pc,
      merkleRoot: r.merkleRoot,
      winnerHandle: r.winnerHandle,
      fund,
      usdc,
      cusdc,
      paused,
      blocked,
      readAt: Date.now(),
    };
  }, deps);
}

export type FundWallet = { balance: bigint; usdcBalance: bigint; allowance: bigint };

/** tBNB balance + test USDC balance and allowance(account -> ExitFair). */
export function readFundWallet(account: Address, usdc: Address): Promise<FundWallet> {
  return readChain(async (c) => {
    const [balance, usdcBalance, allowance] = await Promise.all([
      c.getBalance({ address: account }),
      c.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
      c.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [account, EXITFAIR_ADDRESS] }),
    ]);
    return { balance, usdcBalance, allowance };
  });
}

/** hasEverJoined for each address, in order. */
export function readJoined(addresses: readonly Address[]): Promise<boolean[]> {
  return readChain((c) => Promise.all(addresses.map((a) => ef(c, "hasEverJoined", [a]) as Promise<boolean>)));
}

/** On-chain merkleRoot of each round id (public). */
export function readRoots(ids: readonly bigint[]): Promise<Record<string, Hex>> {
  return readChain(async (c) => {
    const rs = (await Promise.all(ids.map((id) => ef(c, "getRound", [id])))) as { merkleRoot: Hex }[];
    return Object.fromEntries(ids.map((id, i) => [id.toString(), rs[i].merkleRoot]));
  });
}

export type FundCall = { address: Address; abi: typeof exitFairAbi | typeof erc20Abi; functionName: string; args: readonly unknown[] };

export type OpenArgs = { root: Hex; cap: number; deadline: bigint; budget: bigint };

/** The one contract call for each Fund action. Batches: settleBatch(10), rebuildBatch(8). Approve: the exact amount. */
export function fundCall(
  action: FundAction,
  a: { usdc?: Address; account?: Address; amount?: bigint; open?: OpenArgs; cleartext?: number; proof?: Hex },
): FundCall {
  const E = { address: EXITFAIR_ADDRESS, abi: exitFairAbi };
  switch (action) {
    case "approve":
      if (!a.usdc || a.amount === undefined) throw new Error("approve needs usdc + amount");
      return { address: a.usdc, abi: erc20Abi, functionName: "approve", args: [EXITFAIR_ADDRESS, a.amount] };
    case "mint":
      if (!a.usdc || !a.account || a.amount === undefined) throw new Error("mint needs usdc + account + amount");
      return { address: a.usdc, abi: erc20Abi, functionName: "mint", args: [a.account, a.amount] };
    case "open": {
      const o = a.open;
      if (!o) throw new Error("open needs its arguments");
      return { ...E, functionName: "openRound", args: [o.root, o.cap, o.deadline, o.budget] };
    }
    case "close":
      return { ...E, functionName: "closeRound", args: [] };
    case "publish":
      if (a.cleartext === undefined || !a.proof) throw new Error("publish needs the decrypted price and its proof");
      return { ...E, functionName: "finalizePrice", args: [a.cleartext, a.proof] };
    case "payout":
      return { ...E, functionName: "settleBatch", args: [BigInt(SETTLE_BATCH)] };
    case "prepare":
      return { ...E, functionName: "rebuildBatch", args: [BigInt(REBUILD_BATCH)] };
  }
}

export type SendPhase = "simulating" | "wallet";

/**
 * Dry run from the connected account (a revert is explained before the wallet is asked), estimate gas (+30%),
 * check the account has enough tBNB for it, then the wallet signs and sends. Returns the hash as soon as the
 * wallet hands it back (the caller persists it before anything else).
 */
export async function sendFundTx(eth: EIP1193Provider, account: Address, call: FundCall, onPhase: (p: SendPhase) => void): Promise<Hex> {
  onPhase("simulating");
  const req = { ...call, account } as never;
  const { request } = await readChain((c) => c.simulateContract(req));
  const [gas, gasPrice, balance] = await readChain((c) => Promise.all([c.estimateContractGas(req), c.getGasPrice(), c.getBalance({ address: account })]));
  const g = (gas * 13n) / 10n;
  if (balance < g * gasPrice) throw new FundFlowError("low-gas", `This step needs about ${fmtBnb(g * gasPrice)} tBNB; the wallet has ${fmtBnb(balance)} tBNB.`);
  onPhase("wallet");
  const wallet = createWalletClient({ account, chain: bscTestnet, transport: custom(eth) });
  return wallet.writeContract({ ...(request as object), gas: g } as never);
}

const fmtBnb = (wei: bigint) => (Number(wei) / 1e18).toFixed(6);
