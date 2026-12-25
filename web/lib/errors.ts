// Pure error classification + wording. No SDK, no viem, no browser APIs: unit-tested in test/errors.test.ts.
// Every error the user can hit maps to a black box with a title, a plain explanation and ONE next action.

export type ErrorKind =
  | "no-wallet"
  | "wrong-network"
  | "no-gas"
  | "not-listed"
  | "already-joined"
  | "round-closed"
  | "deadline-passed"
  | "relayer-slow"
  | "relayer-down"
  | "rejected"
  | "tx-failed"
  | "tx-unconfirmed"
  | "tx-dropped"
  | "rpc-down"
  | "list-mismatch"
  | "stale-seal"
  | "unknown";

/** What the error box's button does. The UI wires each one to a real handler. */
export type ErrorAction =
  | "reload"
  | "copy-link"
  | "switch-network"
  | "check-again"
  | "request-spot"
  | "open-capsule"
  | "retry"
  | "reseal"
  | "connect";

/** Which step the error came from (changes wording for refusals and timeouts). */
export type Phase = "connect" | "switch" | "read" | "encrypt" | "join" | "decrypt";

export type ErrorView = {
  kind: ErrorKind;
  title: string;
  body: string;
  action: ErrorAction;
  actionLabel: string;
  /** The action exists in the design but its backend ships later (honestly labelled). */
  actionDisabled?: boolean;
  /** A second, link-style action (BscScan for a sent tx, "Open in MetaMask" on phones). */
  link?: { href: string; label: string; testId: string };
  /** Raw technical detail, shown small (never contains secrets: it comes from public RPC / wallet errors). */
  detail?: string;
};

export type ErrorContext = {
  phase?: Phase;
  mobile?: boolean;
  roundId?: string;
  chainId?: number | null;
  detail?: string;
  /** Hash of a join tx that was sent (adds a BscScan link). */
  txHash?: string;
  /** MetaMask deep link for this page (phones without a wallet). */
  metamaskUrl?: string;
};

export const BSCSCAN_TX = "https://testnet.bscscan.com/tx/";

/** https://metamask.app.link/dapp/<host><path><search> - opens this page inside the MetaMask app's browser. */
export function metamaskDeepLink(loc: { host: string; pathname: string; search: string }): string {
  return `https://metamask.app.link/dapp/${loc.host}${loc.pathname}${loc.search}`;
}

export function errorView(kind: ErrorKind, ctx: ErrorContext = {}): ErrorView {
  const round = ctx.roundId ? `Round ${ctx.roundId}` : "this round";
  const base = {
    kind,
    detail: ctx.detail,
    ...(ctx.txHash ? { link: { href: `${BSCSCAN_TX}${ctx.txHash}`, label: "See it on BscScan", testId: "error-tx-link" } } : {}),
  };
  switch (kind) {
    case "no-wallet":
      return ctx.mobile
        ? {
            ...base,
            title: "Open this page in your wallet app",
            body: "Phone browsers can't reach a wallet. Copy this link, open your wallet app (for example MetaMask) and paste it into its browser.",
            action: "copy-link",
            actionLabel: "Copy link",
            ...(ctx.metamaskUrl ? { link: { href: ctx.metamaskUrl, label: "Open in MetaMask", testId: "open-in-metamask" } } : {}),
          }
        : {
            ...base,
            title: "No wallet found in this browser",
            body: "Install a browser wallet such as MetaMask, then reload this page.",
            action: "reload",
            actionLabel: "Reload",
          };
    case "wrong-network":
      return {
        ...base,
        title: "Your wallet is on another network",
        body: `Switch to BSC testnet (chain 97) to continue.${ctx.chainId ? ` Your wallet is on chain ${ctx.chainId}.` : ""}`,
        action: "switch-network",
        actionLabel: "Switch network",
      };
    case "no-gas":
      return {
        ...base,
        title: "You need test BNB for the network fee",
        body: "This wallet has 0 test BNB. Get some from a BSC testnet faucet, then check again.",
        action: "check-again",
        actionLabel: "Check again",
      };
    case "not-listed":
      return {
        ...base,
        title: `This wallet is not on the ${round} list`,
        body: "Request a demo spot and the fund can add you to the next round. Your address and claim size will be public. Requests open in the next build.",
        action: "request-spot",
        actionLabel: "Request a spot (next build)",
        actionDisabled: true,
      };
    case "already-joined":
      return {
        ...base,
        title: "This wallet has already joined",
        body: "You can join once. Open your capsule to see your own values.",
        action: "open-capsule",
        actionLabel: "Open my capsule",
      };
    case "round-closed":
      return {
        ...base,
        title: `${round[0].toUpperCase()}${round.slice(1)} is not taking people`,
        body: "Joining is only possible while a round is open. Check again later.",
        action: "check-again",
        actionLabel: "Check again",
      };
    case "deadline-passed":
      return {
        ...base,
        title: `Joining for ${round} has closed`,
        body: "The join deadline has passed. Check again when the next round opens.",
        action: "check-again",
        actionLabel: "Check again",
      };
    case "relayer-slow":
      return {
        ...base,
        title: "Zama is taking longer than usual",
        body:
          ctx.phase === "decrypt"
            ? "Your values are safe on chain. Try again now."
            : "Your price is safe and nothing was sent. Try again now.",
        action: "retry",
        actionLabel: "Try now",
      };
    case "relayer-down":
      return {
        ...base,
        title: "Zama's service is not answering",
        body: "The encryption service could not be reached. Nothing was sent. Try again in a few minutes.",
        action: "retry",
        actionLabel: "Try again",
      };
    case "rejected":
      if (ctx.phase === "decrypt")
        return {
          ...base,
          title: "You refused the signature",
          body: "Nothing was opened. Sign to prove the capsule is yours.",
          action: "retry",
          actionLabel: "Ask me again",
        };
      if (ctx.phase === "join")
        return {
          ...base,
          title: "You refused the transaction",
          body: "Nothing was sent and you have not joined. Your sealed price is still ready.",
          action: "retry",
          actionLabel: "Ask me again",
        };
      if (ctx.phase === "switch")
        return {
          ...base,
          title: "You refused the network switch",
          body: "ExitFair runs on BSC testnet (chain 97). Switch to continue.",
          action: "switch-network",
          actionLabel: "Switch network",
        };
      return {
        ...base,
        title: "You refused the connection",
        body: "Nothing was shared. Connect to check if this wallet is on the list.",
        action: "connect",
        actionLabel: "Connect wallet",
      };
    case "tx-failed":
      return {
        ...base,
        title: "The join transaction failed",
        body: "It reached the chain but was reverted, so you have not joined. The network fee was spent. Seal your price and try again.",
        action: "reseal",
        actionLabel: "Seal again",
      };
    case "tx-unconfirmed":
      return {
        ...base,
        title: "Transaction sent, not confirmed yet",
        body: "Your join was sent, but we could not confirm it yet. We keep checking. Join stays locked until the chain answers, so you can't join twice.",
        action: "check-again",
        actionLabel: "Check again",
      };
    case "tx-dropped":
      return {
        ...base,
        title: "Your join transaction was replaced or dropped",
        body: "Your wallet replaced or dropped it, and the contract shows this wallet has not joined. You can join again.",
        action: "retry",
        actionLabel: "Join again",
      };
    case "rpc-down":
      return {
        ...base,
        title: "The BSC testnet RPC is not answering",
        body: "We could not read the chain. Check your connection and try again.",
        action: "check-again",
        actionLabel: "Try again",
      };
    case "list-mismatch":
      return {
        ...base,
        title: "This app's list does not match the round on chain",
        body: "No proof can be made, so joining is blocked to keep you safe. Reload to get the latest app.",
        action: "reload",
        actionLabel: "Reload",
      };
    case "stale-seal":
      return {
        ...base,
        title: "Your sealed price belongs to another wallet",
        body: "Seal your price again with the connected wallet.",
        action: "reseal",
        actionLabel: "Seal again",
      };
    default:
      if (ctx.phase === "join")
        return {
          ...base,
          title: "Something went wrong",
          body: "Your wallet did not hand back a transaction. If its activity list shows one, wait for it before trying again.",
          action: "retry",
          actionLabel: "Try again",
        };
      return {
        ...base,
        title: "Something went wrong",
        body: "Nothing was changed. Try again.",
        action: "retry",
        actionLabel: "Try again",
      };
  }
}

// ---------------------------------------------------------------------------------------------------------
// Classification (duck-typed so it works on viem, SDK and plain EIP-1193 errors without importing them)
// ---------------------------------------------------------------------------------------------------------

type Errish = {
  code?: unknown;
  name?: unknown;
  message?: unknown;
  shortMessage?: unknown;
  details?: unknown;
  url?: unknown;
  status?: unknown;
  cause?: unknown;
  data?: unknown;
  errorName?: unknown;
  exitfairKind?: unknown;
};

/** The error and its causes (viem nests the useful part several levels deep). */
export function errorChain(e: unknown): Errish[] {
  const out: Errish[] = [];
  let cur: unknown = e;
  for (let i = 0; cur && typeof cur === "object" && i < 10; i++) {
    out.push(cur as Errish);
    const c = cur as Errish;
    const next = c.cause ?? (c.data && typeof c.data === "object" && "originalError" in c.data ? (c.data as { originalError: unknown }).originalError : undefined);
    if (next === cur) break;
    cur = next;
  }
  return out;
}

const text = (x: Errish) =>
  [x.shortMessage, x.message, x.details].filter((s): s is string => typeof s === "string").join(" | ");

export function isUserRejection(e: unknown): boolean {
  return errorChain(e).some(
    (x) =>
      x.code === 4001 ||
      x.code === "ACTION_REJECTED" ||
      x.name === "UserRejectedRequestError" ||
      x.name === "SigningRejectedError" ||
      /user (rejected|denied)|rejected the request|request rejected|denied (transaction|message) signature/i.test(text(x)),
  );
}

/** Contract custom error name if the error is a decoded revert. */
export function revertName(e: unknown): string | null {
  for (const x of errorChain(e)) {
    if (typeof x.errorName === "string") return x.errorName;
    if (x.data && typeof x.data === "object" && typeof (x.data as { errorName?: unknown }).errorName === "string")
      return (x.data as { errorName: string }).errorName;
  }
  return null;
}

const REVERT_KINDS: Record<string, ErrorKind> = {
  AlreadyJoined: "already-joined",
  InvalidProof: "not-listed",
  DeadlinePassed: "deadline-passed",
  WrongRoundState: "round-closed",
  NoOpenRound: "round-closed",
  SenderNotAllowedToUseHandle: "stale-seal",
};

/** Error marker for failures the app detects itself (e.g. a reverted receipt). */
export class FlowError extends Error {
  constructor(public exitfairKind: ErrorKind, message?: string) {
    super(message ?? exitfairKind);
    this.name = "FlowError";
  }
}

export function classifyError(e: unknown, phase: Phase): ErrorKind {
  const chain = errorChain(e);
  const own = chain.find((x) => typeof x.exitfairKind === "string");
  if (own) return own.exitfairKind as ErrorKind;
  if (isUserRejection(e)) return "rejected";

  const rev = revertName(e);
  if (rev && REVERT_KINDS[rev]) return REVERT_KINDS[rev];

  const all = chain.map(text).join(" | ");
  const names = chain.map((x) => (typeof x.name === "string" ? x.name : ""));
  const urls = chain.map((x) => (typeof x.url === "string" ? x.url : "")).join(" ");
  const statuses = chain.map((x) => (typeof x.status === "number" ? x.status : 0));

  if (names.includes("InsufficientFundsError") || /insufficient funds/i.test(all)) return "no-gas";
  if (chain.some((x) => x.code === 4901 || x.code === 4902) || names.includes("ChainMismatchError") || /chain mismatch|does not match the target chain/i.test(all))
    return "wrong-network";
  if (names.includes("TransactionReceiptRevertedError") || /receipt.*revert|transaction reverted/i.test(all)) return "tx-failed";
  if (names.includes("WaitForTransactionReceiptTimeoutError") || /timed out while waiting for transaction/i.test(all)) return "tx-unconfirmed";

  const relayerish = /relayer|zama/i.test(all + " " + urls) || names.some((n) => /^Relayer/.test(n));
  const fheish = phase === "encrypt" || phase === "decrypt";
  const timeout = names.some((n) => /Timeout/i.test(n)) || /timed? ?out|timeout/i.test(all);
  const busy = statuses.some((s) => s === 429 || s === 502 || s === 503 || s === 504) || /\b(429|502|503|504)\b|rate.?limit|too many requests/i.test(all);
  const network =
    names.includes("HttpRequestError") || /failed to fetch|fetch failed|network ?error|load failed|ECONNREFUSED|ENOTFOUND|ERR_/i.test(all);

  const rpcish = !relayerish && (/publicnode|bsc-testnet|rpc/i.test(urls + " " + all) || !fheish);
  if (timeout) return rpcish ? "rpc-down" : "relayer-slow";
  if (busy) return rpcish ? "rpc-down" : "relayer-slow";
  if (network) return rpcish ? "rpc-down" : "relayer-down";
  if (relayerish) return "relayer-down";
  return "unknown";
}

/** Short technical detail for the small print. */
export function errorDetail(e: unknown): string {
  const first = errorChain(e)[0];
  if (!first) return String(e);
  const t = (typeof first.shortMessage === "string" && first.shortMessage) || (typeof first.message === "string" && first.message) || String(e);
  return t.split("\n")[0].slice(0, 240);
}
