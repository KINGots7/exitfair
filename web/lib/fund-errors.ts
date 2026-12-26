// Fund screen errors: classification + wording. Pure; unit-tested in test/fund.test.ts.
// Reuses the duck-typed helpers of lib/errors.ts (works on viem, SDK and plain EIP-1193 errors).
import { BSCSCAN_TX, classifyError, errorChain, isUserRejection, revertName } from "./errors";
import { short } from "./format";

export type FundErrorKind =
  | "no-wallet"
  | "wrong-network"
  | "not-fund"
  | "too-early"
  | "token-paused"
  | "contract-blocked"
  | "low-gas"
  | "rejected"
  | "previous-round-not-done"
  | "usdc-short"
  | "deadline-too-soon"
  | "deadline-too-late"
  /** The wallet failed after it was asked to sign (not a refusal): the transaction may or may not have been sent. */
  | "send-unknown"
  | "relayer-slow"
  | "relayer-down"
  | "rpc-down"
  | "tx-failed"
  | "tx-dropped"
  | "tx-unconfirmed"
  /** The step is no longer the next step (someone else did it). Never shown: the screen just moves on. */
  | "step-moved"
  | "unknown";

export type FundErrorAction = "check-again" | "retry" | "switch-network" | "reload" | "edit-settings";

export type FundErrorView = {
  kind: FundErrorKind;
  title: string;
  body: string;
  action: FundErrorAction;
  actionLabel: string;
  link?: { href: string; label: string; testId: string };
  detail?: string;
};

/** Error the Fund flow raises itself (low tBNB before sending, deadline too soon, ...). */
export class FundFlowError extends Error {
  constructor(public fundKind: FundErrorKind, message?: string) {
    super(message ?? fundKind);
    this.name = "FundFlowError";
  }
}

const REVERTS: Record<string, FundErrorKind> = {
  NotFund: "not-fund",
  DeadlineNotReached: "too-early",
  TokenPaused: "token-paused",
  ContractBlocked: "contract-blocked",
  PreviousRoundNotDone: "previous-round-not-done",
  RebuildIncomplete: "previous-round-not-done",
  InvalidDeadline: "deadline-too-soon",
  SafeERC20FailedOperation: "usdc-short",
  ERC20InsufficientAllowance: "usdc-short",
  ERC20InsufficientBalance: "usdc-short",
  WrongRoundState: "step-moved",
  RebuildAlreadyComplete: "step-moved",
};

export function classifyFundError(e: unknown, phase: "send" | "publish" = "send"): FundErrorKind {
  const own = errorChain(e).find((x) => typeof (x as { fundKind?: unknown }).fundKind === "string") as { fundKind?: FundErrorKind } | undefined;
  if (own?.fundKind) return own.fundKind;
  if (isUserRejection(e)) return "rejected";
  const rev = revertName(e);
  if (rev && REVERTS[rev]) return REVERTS[rev];
  const k = classifyError(e, phase === "publish" ? "decrypt" : "join");
  switch (k) {
    case "no-gas":
      return "low-gas";
    case "wrong-network":
    case "rpc-down":
    case "tx-failed":
    case "relayer-slow":
    case "relayer-down":
    case "rejected":
      return k;
    default:
      return "unknown";
  }
}

export type FundErrorContext = { fund?: string; deadlineText?: string; detail?: string; txHash?: string; chainId?: number | null; roundId?: string };

export function fundErrorView(kind: FundErrorKind, ctx: FundErrorContext = {}): FundErrorView {
  const base = {
    kind,
    detail: ctx.detail,
    ...(ctx.txHash ? { link: { href: `${BSCSCAN_TX}${ctx.txHash}`, label: "See it on BscScan", testId: "fund-error-tx-link" } } : {}),
  };
  const again = { action: "check-again" as const, actionLabel: "Check again" };
  switch (kind) {
    case "no-wallet":
      return { ...base, title: "No wallet found in this browser", body: "Install a browser wallet such as MetaMask, then reload this page.", action: "reload", actionLabel: "Reload" };
    case "wrong-network":
      return {
        ...base,
        title: "Your wallet is on another network",
        body: `Switch to BSC testnet (chain 97) to continue.${ctx.chainId ? ` Your wallet is on chain ${ctx.chainId}.` : ""}`,
        action: "switch-network",
        actionLabel: "Switch network",
      };
    case "not-fund":
      return {
        ...base,
        ...again,
        title: "This wallet is not the fund wallet",
        body: `Only the fund wallet${ctx.fund ? ` (${short(ctx.fund, 6)})` : ""} can open a round. Switch to it in your wallet. Any wallet can close a round, publish the price, pay out and prepare the next round.`,
      };
    case "too-early":
      return {
        ...base,
        ...again,
        title: "Too early to close the round",
        body: `Joining is open until ${ctx.deadlineText ?? "the deadline"}. The round can be closed after that. Nothing was sent.`,
      };
    case "token-paused":
      return {
        ...base,
        ...again,
        title: "The payout token is paused",
        body: "Payouts can't be sent while the cUSDC token is paused. Nothing was sent. Try again once it is unpaused.",
      };
    case "contract-blocked":
      return {
        ...base,
        ...again,
        title: "ExitFair is blocked on the payout token",
        body: "The cUSDC token has blocked the ExitFair contract, so payouts can't be sent. Nothing was sent. Try again once it is unblocked.",
      };
    case "low-gas":
      return {
        ...base,
        ...again,
        title: "Not enough test BNB for the network fee",
        body: "This wallet does not have enough test BNB (tBNB) to pay for this transaction. Get some from a BSC testnet faucet, then check again. Nothing was sent.",
      };
    case "rejected":
      return { ...base, title: "You refused the transaction in your wallet", body: "Nothing was sent. Ask again when you are ready.", action: "retry", actionLabel: "Ask me again" };
    case "previous-round-not-done":
      return {
        ...base,
        ...again,
        title: "The previous round is not finished",
        body: "A new round can be opened only after the last one is cancelled, or paid out and prepared. Nothing was sent.",
      };
    case "usdc-short":
      return {
        ...base,
        ...again,
        title: "Not enough test USDC approved or held",
        body: "The fund wallet must hold the budget to add and approve exactly that amount. Check the amounts and try again. Nothing was sent.",
      };
    case "deadline-too-soon":
      return {
        ...base,
        title: "The deadline is too soon",
        body: "Pick a deadline at least 10 minutes from now. Nothing was sent.",
        action: "edit-settings",
        actionLabel: "Change the deadline",
      };
    case "deadline-too-late":
      return {
        ...base,
        title: "The deadline is too late",
        body: "The deadline must be no more than 7 days from now. Nothing was sent.",
        action: "edit-settings",
        actionLabel: "Change the deadline",
      };
    case "send-unknown":
      return {
        ...base,
        ...again,
        title: "Your wallet reported a problem",
        body: "We can't tell if it was sent. Check your wallet's activity before trying again.",
      };
    case "relayer-slow":
      return { ...base, title: "Zama is taking longer than usual", body: "The price could not be fetched yet. Nothing was sent. Try again now.", action: "retry", actionLabel: "Try now" };
    case "relayer-down":
      return {
        ...base,
        title: "Zama's service is not answering",
        body: "The public decryption service could not be reached. Nothing was sent. Try again in a few minutes.",
        action: "retry",
        actionLabel: "Try again",
      };
    case "rpc-down":
      return { ...base, ...again, title: "The BSC testnet RPC is not answering", body: "The chain could not be read. Check your connection and try again.", actionLabel: "Try again" };
    case "tx-failed":
      return {
        ...base,
        ...again,
        title: "The transaction failed",
        body: "It reached the chain but was reverted. The network fee was spent. The screen shows the round as it is now.",
      };
    case "tx-dropped":
      return {
        ...base,
        ...again,
        title: "Your transaction was replaced or dropped",
        body: "Your wallet replaced or dropped it and the step has not happened. You can send it again.",
        actionLabel: "Continue",
      };
    case "tx-unconfirmed":
      return {
        ...base,
        ...again,
        title: "Transaction sent, not confirmed yet",
        body: "The page keeps checking. This step stays locked until the chain answers, so it can't be sent twice.",
      };
    default:
      return { ...base, title: "Something went wrong", body: "Your wallet did not hand back a transaction, so nothing was sent. Try again.", action: "retry", actionLabel: "Try again" };
  }
}
