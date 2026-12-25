import { describe, expect, it } from "vitest";
import { classifyError, errorView, FlowError, isUserRejection, metamaskDeepLink, revertName, type ErrorKind } from "@/lib/errors";

const ALL: ErrorKind[] = [
  "no-wallet", "wrong-network", "no-gas", "not-listed", "already-joined", "round-closed", "deadline-passed",
  "relayer-slow", "relayer-down", "rejected", "tx-failed", "tx-unconfirmed", "tx-dropped", "rpc-down", "list-mismatch", "stale-seal", "unknown",
];

describe("errorView", () => {
  it("a sent but unconfirmed join: BscScan link, never 'nothing was changed'", () => {
    const h = "0x" + "ab".repeat(32);
    const v = errorView("tx-unconfirmed", { phase: "join", txHash: h });
    expect(v.title).toBe("Transaction sent, not confirmed yet");
    expect(v.link).toEqual({ href: `https://testnet.bscscan.com/tx/${h}`, label: "See it on BscScan", testId: "error-tx-link" });
    expect(v.body).not.toMatch(/nothing was (changed|sent)/i);
    for (const k of ["tx-failed", "tx-dropped", "tx-unconfirmed"] as const) expect(errorView(k, { phase: "join" }).body).not.toMatch(/nothing was changed/i);
    expect(errorView("unknown", { phase: "join" }).body).not.toMatch(/nothing was changed/i);
  });

  it("phone without a wallet: Open in MetaMask deep link next to Copy link", () => {
    const url = metamaskDeepLink({ host: "exitfair.vercel.app", pathname: "/", search: "?x=1" });
    expect(url).toBe("https://metamask.app.link/dapp/exitfair.vercel.app/?x=1");
    const v = errorView("no-wallet", { mobile: true, metamaskUrl: url });
    expect(v.action).toBe("copy-link");
    expect(v.link).toEqual({ href: url, label: "Open in MetaMask", testId: "open-in-metamask" });
    expect(errorView("no-wallet", { mobile: false, metamaskUrl: url }).link).toBeUndefined();
  });

  it("gives every kind a title, a body and one action", () => {
    for (const k of ALL) {
      const v = errorView(k, { roundId: "3" });
      expect(v.kind).toBe(k);
      expect(v.title.length).toBeGreaterThan(5);
      expect(v.body.length).toBeGreaterThan(10);
      expect(v.action).toBeTruthy();
      expect(v.actionLabel.length).toBeGreaterThan(2);
    }
  });

  it("no wallet: desktop reload vs phone wallet browser", () => {
    expect(errorView("no-wallet").action).toBe("reload");
    const m = errorView("no-wallet", { mobile: true });
    expect(m.action).toBe("copy-link");
    expect(m.title).toMatch(/wallet app/);
  });

  it("wrong network offers a switch to chain 97", () => {
    const v = errorView("wrong-network", { chainId: 56 });
    expect(v.action).toBe("switch-network");
    expect(v.body).toMatch(/chain 97/);
    expect(v.body).toMatch(/chain 56/);
  });

  it("not on the list: demo spot request, public data warning, honest next-build label", () => {
    const v = errorView("not-listed", { roundId: "3" });
    expect(v.title).toBe("This wallet is not on the Round 3 list");
    expect(v.body).toMatch(/address and claim size will be public/);
    expect(v.action).toBe("request-spot");
    expect(v.actionDisabled).toBe(true);
    expect(v.actionLabel).toMatch(/next build/);
  });

  it("already joined opens the capsule", () => {
    expect(errorView("already-joined").action).toBe("open-capsule");
  });

  it("refusals are worded per step", () => {
    expect(errorView("rejected", { phase: "decrypt" }).title).toBe("You refused the signature");
    expect(errorView("rejected", { phase: "join" }).title).toBe("You refused the transaction");
    expect(errorView("rejected", { phase: "connect" }).action).toBe("connect");
    expect(errorView("rejected", { phase: "switch" }).action).toBe("switch-network");
  });

  it("other kinds", () => {
    expect(errorView("no-gas").action).toBe("check-again");
    expect(errorView("deadline-passed", { roundId: "3" }).title).toMatch(/Round 3 has closed/);
    expect(errorView("round-closed", { roundId: "3" }).title).toMatch(/^Round 3 is not taking people/);
    expect(errorView("relayer-slow").action).toBe("retry");
    expect(errorView("relayer-down").action).toBe("retry");
    expect(errorView("tx-failed").action).toBe("reseal");
    expect(errorView("rpc-down").title).toMatch(/RPC/);
  });
});

describe("classifyError", () => {
  it("user rejection (EIP-1193 4001, viem, SDK)", () => {
    expect(classifyError({ code: 4001, message: "User rejected the request." }, "join")).toBe("rejected");
    expect(classifyError({ name: "UserRejectedRequestError" }, "connect")).toBe("rejected");
    expect(classifyError({ name: "SigningRejectedError", message: "x" }, "decrypt")).toBe("rejected");
    expect(classifyError(Object.assign(new Error("wrapped"), { cause: { code: 4001 } }), "join")).toBe("rejected");
    expect(isUserRejection({ message: "MetaMask Tx Signature: User denied transaction signature." })).toBe(true);
  });

  it("contract reverts by custom error name (viem ContractFunctionRevertedError shape)", () => {
    const rev = (errorName: string) => ({ name: "ContractFunctionExecutionError", cause: { name: "ContractFunctionRevertedError", data: { errorName } } });
    expect(revertName(rev("AlreadyJoined"))).toBe("AlreadyJoined");
    expect(classifyError(rev("AlreadyJoined"), "join")).toBe("already-joined");
    expect(classifyError(rev("InvalidProof"), "join")).toBe("not-listed");
    expect(classifyError(rev("DeadlinePassed"), "join")).toBe("deadline-passed");
    expect(classifyError(rev("WrongRoundState"), "join")).toBe("round-closed");
    expect(classifyError(rev("NoOpenRound"), "join")).toBe("round-closed");
    expect(classifyError(rev("SenderNotAllowedToUseHandle"), "join")).toBe("stale-seal");
    expect(classifyError(rev("ClaimCapExceeded"), "join")).toBe("unknown");
  });

  it("reverted receipt and unconfirmed receipt", () => {
    expect(classifyError(new FlowError("tx-failed"), "join")).toBe("tx-failed");
    expect(classifyError({ name: "WaitForTransactionReceiptTimeoutError", message: "Timed out while waiting for transaction" }, "join")).toBe("tx-unconfirmed");
  });

  it("no gas and wrong chain", () => {
    expect(classifyError({ name: "InsufficientFundsError", message: "insufficient funds for gas" }, "join")).toBe("no-gas");
    expect(classifyError({ code: 4901, message: "chain disconnected" }, "join")).toBe("wrong-network");
    expect(classifyError({ name: "ChainMismatchError" }, "join")).toBe("wrong-network");
  });

  it("relayer slow / down during encrypt and decrypt", () => {
    expect(classifyError({ name: "TimeoutError", message: "The request took too long" }, "encrypt")).toBe("relayer-slow");
    expect(classifyError({ message: "Relayer responded with 503" }, "decrypt")).toBe("relayer-slow");
    expect(classifyError({ message: "Failed to fetch", url: "https://relayer.testnet.zama.org/v1/keyurl" }, "encrypt")).toBe("relayer-down");
    expect(classifyError({ name: "RelayerRequestFailedError", message: "bad response" }, "decrypt")).toBe("relayer-down");
  });

  it("public RPC down", () => {
    expect(classifyError({ name: "HttpRequestError", message: "HTTP request failed.", url: "https://bsc-testnet-rpc.publicnode.com" }, "read")).toBe("rpc-down");
    expect(classifyError({ name: "TimeoutError", message: "The request took too long to respond.", url: "https://bsc-testnet-rpc.publicnode.com" }, "join")).toBe("rpc-down");
    expect(classifyError({ message: "Failed to fetch" }, "read")).toBe("rpc-down");
  });

  it("unknown stays unknown", () => {
    expect(classifyError(new Error("weird"), "join")).toBe("unknown");
    expect(classifyError(null, "join")).toBe("unknown");
  });
});
