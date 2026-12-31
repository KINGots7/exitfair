// Offline, deterministic mocks for e2e/wallet-safety.spec.ts:
//  - MockChain: answers every JSON-RPC call the page makes to the public BSC testnet RPC (route mock), with a
//    tiny in-memory chain (round 3 by default; getRound(id) serves the root of the list the app stores for that
//    round id in lib/round-leaves.ts ROUND_LISTS, so the mock stays valid whatever the live round is; hasEverJoined,
//    balances, nonces, txs).
//  - installMockWallet: an EIP-1193 provider (no keys) that can switch accounts, hold eth_sendTransaction
//    (wallet popup still open), and forwards reads/sends to the mocked RPC.
//  - FHE stand-in: window.__EXITFAIR_E2E__.fhe (only honoured by builds made with NEXT_PUBLIC_EXITFAIR_E2E=1,
//    see lib/e2e.ts) so no Zama relayer is needed; decrypt can be held per wallet.
// Every other cross-origin request is recorded in `chain.external` and answered 503 (tests assert none happen).
import type { Page, Route } from "@playwright/test";
import { decodeFunctionData, encodeErrorResult, encodeFunctionResult, getAddress, keccak256, parseAbi, toFunctionSelector, toHex, type Hex } from "viem";
import { exitFairAbi } from "../lib/exitfair-abi";
import { buildTree, leafOf } from "../lib/merkle";
import { ROUND_LEAVES, ROUND_LISTS } from "../lib/round-leaves";
import { CUSDC_ADDRESS, EXITFAIR_ADDRESS } from "../lib/config";
import record from "../lib/step2-record.json";
import { JOIN_TEST_DEADLINE, RPC, RPCS } from "./helpers";
import { FundSim, MOCK_PROOF, SimRevert } from "./fund-sim";

/** Separate RPC the mock wallet forwards its reads to (so public RPC failures can be simulated independently). */
export const WALLET_RPC = "https://wallet-rpc.test";
/** How a mocked RPC host behaves: answer, never answer, or an HTTP error status. */
export type HostMode = "ok" | "hang" | 429 | 500;

export const FAY = getAddress("0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d"); // listed, claim $1,500
export const ELI = getAddress("0x0a5AD7269A07f338398f4f18cB644F37c3D2bE9C"); // listed, claim $1,000

const ROOT = buildTree(ROUND_LEAVES.map((l) => leafOf(getAddress(l.address), l.claim))).root;
/** Root of the list the app stores for round `id` (ROUND_LISTS), or the Round 4 root when none is stored. */
export function storedRootOf(id: bigint): Hex {
  const list = ROUND_LISTS[id.toString()];
  return list?.length ? buildTree(list.map((l) => leafOf(getAddress(l.address), l.claim))).root : ROOT;
}
/** ExitFair getters that return a wallet's encrypted-value handles. */
const HANDLE_GETTERS = new Set(["minBucketOf", "remainingClaimOf", "lastPayoutOf"]);
const KNOWN_METHODS = new Set([
  "eth_chainId",
  "net_version",
  "eth_blockNumber",
  "eth_getBalance",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_getTransactionCount",
  "eth_sendTransaction",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_call",
]);
const observerAbi = parseAbi(["function observerCount() view returns (uint256)"]);
const SIM_TOKEN_ABI = parseAbi(["function approve(address spender, uint256 amount) returns (bool)", "function mint(address to, uint256 amount)"]);
const ZERO32 = ("0x" + "0".repeat(64)) as Hex;

/** Deterministic encrypted-value handles per wallet (what minBucketOf / remainingClaimOf / lastPayoutOf return). */
export function handlesOf(addr: string) {
  const a = addr.toLowerCase().slice(2);
  return {
    minBucket: `0x01${a}${"0".repeat(22)}` as Hex,
    remainingClaim: `0x02${a}${"0".repeat(22)}` as Hex,
    lastPayout: ZERO32,
    /** What lastPayoutOf returns for a wallet in MockChain.paid. */
    payout: `0x03${a}${"0".repeat(22)}` as Hex,
  };
}

type Tx = { hash: Hex; from: string; nonce: number; outcome: "pending" | "success" | "reverted" | "dropped"; block?: number; to?: string; data?: Hex };

export class MockChain {
  joined = new Set<string>();
  minedNonce = new Map<string, number>();
  txs: Tx[] = [];
  block = 0x1000;
  /** After the next eth_sendTransaction, every RPC call fails with a JSON-RPC error. */
  failAfterSend = false;
  failing = false;
  /** hasEverJoined(...) eth_calls fail with a JSON-RPC error while true. */
  failJoinedRead = false;
  /** hasEverJoined eth_calls answered so far (successful or not). */
  joinedReads = 0;
  /** hasEverJoined eth_calls get HTTP 500 (transport failure) on every host while true. */
  failJoinedHttp = false;
  external: string[] = [];
  methods: string[] = [];
  /** Per-host behaviour (origin -> mode); missing = "ok". */
  hostMode: Record<string, HostMode> = {};
  /** Per-host answer delay in ms (the host still answers). */
  hostDelay: Record<string, number> = {};
  /** Every eth_call is answered with a contract revert (JSON-RPC code 3 + NoOpenRound() revert data). */
  revertCalls = false;
  /** JSON-RPC requests seen per origin (incl. failed / hung ones). */
  hits: Record<string, number> = {};
  /** eth_getBalance answer for every address (wei). */
  balance = 10n ** 18n;
  /** Round deadline = now + this many seconds (negative = the deadline has passed). Ignored when live.deadline is set. */
  deadlineOffsetSec = 86_400;
  /**
   * Live round overrides. Unset fields keep the defaults (round 3, Open, deadline from deadlineOffsetSec, merkleRoot =
   * root of the list stored for that round id). deadline: fixed unix seconds (use with a pinned page clock).
   */
  live: { id?: bigint; state?: number; winningBucket?: number; settleCursor?: bigint; priceCapBucket?: number; merkleRoot?: Hex; addedBudget?: bigint; joins?: number; deadline?: bigint } = {};
  /**
   * Real-SDK mode (Join tests that encrypt / decrypt with the real Zama SDK): ExitFair round + list state stays
   * mocked, but eth_calls to OTHER contracts (the Zama ACL / InputVerifier / KMSVerifier the SDK reads), ExitFair's
   * handle getters for wallets the mock has as joined, and unknown read methods are forwarded to the real public
   * RPCs; other cross-origin requests (the Zama relayer) go to the network instead of failing. Never forwards
   * eth_sendTransaction / eth_sendRawTransaction (they stay mocked or refused).
   */
  forward = false;
  /** participantList(i) indices read so far, in order. */
  listIndices: number[] = [];
  /** participantList(i) / participantCount() answers when set (default: 6 participants from the Round 4 list). */
  participants: string[] | null = null;
  /** getRound(1) / getRound(2) answer the recorded two-round test (lib/step2-record.json) when true. */
  history = false;
  /** Per-round settleCursor overrides for getRound(id) (Join "Received in Round X"); others use live / history. */
  settleCursors: Record<string, bigint> = {};
  /** Wallets (lowercase) whose lastPayoutOf is a non-zero handle (handlesOf(w).payout); others get the zero handle. */
  paid = new Set<string>();
  /** Every ExitFair eth_call function name, in order. */
  calls: string[] = [];
  /**
   * Fund screen simulator (e2e/fund-sim.ts). When set it answers ExitFair's public round reads, the fund-screen
   * writes (dry runs revert with the contract's custom errors), the test USDC and the cUSDC controls; mining a
   * tx applies its effect, or reverts it if it is no longer valid (someone else did the step first).
   */
  sim: FundSim | null = null;
  /** Mine every tx as soon as it is sent (status from the simulator when `sim` is set). */
  autoMine = false;
  /** While set, requests that read currentRoundId() wait for it (the round load is held; see holdRound()). */
  private roundGate: Promise<void> | null = null;

  /** Held round reads waiting for release (or for passRoundReadsSince), with the time each one arrived. */
  private heldRound: { at: number; go: () => void }[] = [];
  /** While a holdRound() is on: round reads that arrive at or after this time are answered; null: all held. */
  private passRoundSince: number | null = null;

  /** Holds every round read (currentRoundId) until the returned function is called. */
  holdRound(): () => void {
    let release!: () => void;
    this.passRoundSince = null;
    this.roundGate = new Promise<void>((r) => (release = r));
    return () => {
      this.roundGate = null;
      this.passRoundSince = null;
      this.heldRound = [];
      release();
    };
  }
  /**
   * While a holdRound() is on: round reads that arrived at or after `ts` (Date.now() of this process) are answered,
   * now and from here on; older ones stay held. Take `ts` just before the action that starts the new read and call this
   * once the action was done, so a re-send of an older held read (the app's RPC failover after its 3 s timeout sends
   * the same read again, to the next RPC) can't be answered before the action, while the action's read always is.
   */
  passRoundReadsSince(ts: number) {
    this.passRoundSince = ts;
    const [go, keep] = [this.heldRound.filter((h) => h.at >= ts), this.heldRound.filter((h) => h.at < ts)];
    this.heldRound = keep;
    for (const h of go) h.go();
  }
  /** Waits (if a holdRound() is on) unless this round read may pass (see passRoundReadsSince). */
  private async roundHold(at: number) {
    const gate = this.roundGate;
    if (!gate || (this.passRoundSince !== null && at >= this.passRoundSince)) return;
    await Promise.race([gate, new Promise<void>((go) => this.heldRound.push({ at, go }))]);
  }

  /** Sets every public RPC host (not the wallet's RPC) to `mode`. */
  allPublic(mode: HostMode) {
    for (const h of RPCS) this.hostMode[h] = mode;
  }

  constructor(opts: { joined?: string[] } = {}) {
    for (const j of opts.joined ?? []) this.joined.add(j.toLowerCase());
  }

  tx(hash?: string) {
    const t = hash ? this.txs.find((x) => x.hash.toLowerCase() === hash.toLowerCase()) : this.txs[this.txs.length - 1];
    if (!t) throw new Error(`no tx ${hash ?? "(latest)"}`);
    return t;
  }
  private bump(from: string) {
    this.minedNonce.set(from, (this.minedNonce.get(from) ?? 0) + 1);
    this.block++;
  }
  /** Mine a pending tx with status 1 (joins) or 0 (reverts). */
  mine(hash: string | undefined, status: "success" | "reverted") {
    const t = this.tx(hash);
    t.outcome = status;
    t.block = this.block;
    this.bump(t.from);
    // Fund screen txs: the simulator applies the effect now, or the tx reverts (e.g. the step was already done).
    if (status === "success" && this.sim && t.to && t.data && !this.sim.apply(t.from, t.to, t.data)) t.outcome = "reverted";
    if (status === "success" && !this.sim) this.joined.add(t.from);
  }
  /** Sent txs whose calldata starts with this function's selector (fund-screen tests count sends per action). */
  sentCalls(functionName: string): Tx[] {
    return this.txs.filter((t) => {
      if (!t.data) return false;
      try {
        return decodeFunctionData({ abi: [...exitFairAbi, ...SIM_TOKEN_ABI], data: t.data }).functionName === functionName;
      } catch {
        return false;
      }
    });
  }
  /**
   * Replace a pending tx: another tx with the same nonce is mined, ours never gets a receipt.
   * joined: true = the replacement was a sped-up join (hasEverJoined becomes true); false = a cancel / other tx.
   */
  replace(hash?: string, opts: { joined?: boolean } = {}) {
    const t = this.tx(hash);
    t.outcome = "dropped";
    this.bump(t.from);
    if (opts.joined) this.joined.add(t.from);
  }

  private result(method: string, params: unknown[]): unknown {
    switch (method) {
      case "eth_chainId":
        return "0x61";
      case "net_version":
        return "97";
      case "eth_blockNumber":
        return toHex(this.block);
      case "eth_getBalance":
        return toHex(this.balance);
      case "eth_estimateGas": {
        const p = (params[0] ?? {}) as { to?: string; data?: Hex; input?: Hex; from?: string };
        if (this.sim && p.to && (p.data ?? p.input)) this.sim.call(p.from ?? "", p.to, (p.data ?? p.input)!); // a revert throws
        return toHex(300_000);
      }
      case "eth_gasPrice":
        return toHex(1_000_000_000);
      case "eth_getTransactionCount":
        return toHex(this.minedNonce.get(String(params[0]).toLowerCase()) ?? 0);
      case "eth_sendTransaction": {
        const p = params[0] as { from: string; to?: string; data?: Hex; input?: Hex };
        const from = p.from.toLowerCase();
        const nonce = (this.minedNonce.get(from) ?? 0) + this.txs.filter((t) => t.from === from && t.outcome === "pending").length;
        const hash = keccak256(toHex(`${from}:${nonce}:${this.txs.length}`));
        this.txs.push({ hash, from, nonce, outcome: "pending", to: p.to?.toLowerCase(), data: p.data ?? p.input });
        if (this.failAfterSend) this.failing = true;
        if (this.autoMine) this.mine(hash, "success");
        return hash;
      }
      case "eth_getTransactionByHash": {
        const t = this.txs.find((x) => x.hash === String(params[0]).toLowerCase());
        if (!t || t.outcome === "dropped") return null;
        const mined = t.outcome !== "pending";
        return {
          hash: t.hash,
          from: t.from,
          to: EXITFAIR_ADDRESS.toLowerCase(),
          nonce: toHex(t.nonce),
          gas: toHex(390_000),
          gasPrice: toHex(1_000_000_000),
          value: "0x0",
          input: "0x",
          type: "0x0",
          chainId: "0x61",
          blockHash: mined ? keccak256(toHex(t.block!)) : null,
          blockNumber: mined ? toHex(t.block!) : null,
          transactionIndex: mined ? "0x0" : null,
          v: "0xe5",
          r: "0x1",
          s: "0x1",
        };
      }
      case "eth_getTransactionReceipt": {
        const t = this.txs.find((x) => x.hash === String(params[0]).toLowerCase());
        if (!t || t.outcome === "pending" || t.outcome === "dropped") return null;
        return {
          transactionHash: t.hash,
          transactionIndex: "0x0",
          blockHash: keccak256(toHex(t.block!)),
          blockNumber: toHex(t.block!),
          from: t.from,
          to: EXITFAIR_ADDRESS.toLowerCase(),
          cumulativeGasUsed: toHex(250_000),
          gasUsed: toHex(250_000),
          effectiveGasPrice: toHex(1_000_000_000),
          contractAddress: null,
          logs: [],
          logsBloom: "0x" + "0".repeat(512),
          status: t.outcome === "success" ? "0x1" : "0x0",
          type: "0x0",
        };
      }
      case "eth_call":
        return this.call(params[0] as { to: string; data: Hex; from?: string });
      default:
        throw new Error(`MockChain: unhandled ${method}`);
    }
  }

  private call({ to, data, from }: { to: string; data: Hex; from?: string }): Hex {
    if (this.sim) {
      const r = this.sim.call(from ?? "", to, data); // a revert throws SimRevert (answered as JSON-RPC code 3)
      if (r !== undefined) {
        if (to.toLowerCase() === EXITFAIR_ADDRESS.toLowerCase()) this.calls.push(decodeFunctionData({ abi: exitFairAbi, data }).functionName);
        return r;
      }
    }
    if (to.toLowerCase() === CUSDC_ADDRESS.toLowerCase()) return encodeFunctionResult({ abi: observerAbi, functionName: "observerCount", result: 2n });
    if (to.toLowerCase() !== EXITFAIR_ADDRESS.toLowerCase()) throw new Error(`eth_call to ${to}`);
    const { functionName, args } = decodeFunctionData({ abi: exitFairAbi, data });
    const enc = (result: unknown) => encodeFunctionResult({ abi: exitFairAbi, functionName, result } as never);
    const who = () => String((args as readonly unknown[] | undefined)?.[0]).toLowerCase();
    this.calls.push(functionName);
    const people = this.participants ?? ROUND_LEAVES.slice(0, 6).map((l) => l.address);
    switch (functionName) {
      case "currentRoundId":
        return enc(this.live.id ?? 3n);
      case "participantCount":
        return enc(this.participants ? BigInt(this.participants.length) : 6n);
      case "participantList": {
        const i = Number((args as readonly bigint[])[0]);
        this.listIndices.push(i);
        if (i >= people.length) throw new Error("mock: participantList index out of range");
        return enc(getAddress(people[i]));
      }
      case "cUSDC":
        return enc(CUSDC_ADDRESS);
      case "getRound": {
        const id = (args as readonly bigint[])[0];
        if (this.history && (id === 1n || id === 2n)) {
          const r = id === 1n ? record.round1 : record.round2;
          return enc({
            merkleRoot: record.merkle.root as Hex,
            deadline: BigInt(r.open.deadline),
            addedBudget: BigInt(r.open.addedBudget),
            priceCapBucket: 8,
            winningBucket: Number(r.finalize.winner),
            state: 4,
            joins: id === 1n ? 5 : 0,
            settleCursor: 5n,
            rebuildCursor: 5n,
            winnerHandle: ZERO32,
          });
        }
        return enc({
          merkleRoot: this.live.merkleRoot ?? storedRootOf(id),
          deadline: this.live.deadline ?? BigInt(Math.floor(Date.now() / 1000) + this.deadlineOffsetSec),
          addedBudget: this.live.addedBudget ?? 0n,
          priceCapBucket: this.live.priceCapBucket ?? 8,
          winningBucket: this.live.winningBucket ?? 0,
          state: this.live.state ?? 1,
          joins: this.live.joins ?? 0,
          settleCursor: this.settleCursors[id.toString()] ?? this.live.settleCursor ?? 0n,
          rebuildCursor: 0n,
          winnerHandle: ZERO32,
        });
      }
      case "hasEverJoined":
        this.joinedReads++;
        if (this.failJoinedRead) throw new Error("mock RPC: hasEverJoined read failed");
        return enc(this.joined.has(who()));
      case "minBucketOf":
        return this.joined.has(who()) ? handlesOf(who()).minBucket : ZERO32;
      case "remainingClaimOf":
        return this.joined.has(who()) ? handlesOf(who()).remainingClaim : ZERO32;
      case "lastPayoutOf":
        return this.joined.has(who()) && this.paid.has(who()) ? handlesOf(who()).payout : ZERO32;
      case "join":
        return "0x"; // dry-run succeeds
      default:
        throw new Error(`MockChain: unhandled eth_call ${functionName}`);
    }
  }

  answer(body: { id: number; method: string; params?: unknown[] }) {
    this.methods.push(body.method);
    if (this.revertCalls && body.method === "eth_call")
      return { jsonrpc: "2.0", id: body.id, error: { code: 3, message: "execution reverted", data: encodeErrorResult({ abi: exitFairAbi, errorName: "NoOpenRound" }) } };
    const sendish = body.method === "eth_sendTransaction";
    if (this.failing && !sendish) return { jsonrpc: "2.0", id: body.id, error: { code: -32603, message: "Internal error (mock RPC outage)" } };
    try {
      return { jsonrpc: "2.0", id: body.id, result: this.result(body.method, body.params ?? []) };
    } catch (e) {
      if (e instanceof SimRevert) return { jsonrpc: "2.0", id: body.id, error: { code: 3, message: "execution reverted", data: e.data } };
      return { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: (e as Error).message } };
    }
  }

  /** forward mode: true if this JSON-RPC request is answered by the real chain instead of the mock. */
  private forwards(body: { method: string; params?: unknown[] }): boolean {
    if (!this.forward) return false;
    if (body.method === "eth_sendTransaction" || body.method === "eth_sendRawTransaction") return false;
    if (!KNOWN_METHODS.has(body.method)) return true;
    if (body.method !== "eth_call") return false;
    const { to, data } = (body.params?.[0] ?? {}) as { to?: string; data?: Hex };
    const t = (to ?? "").toLowerCase();
    if (t !== EXITFAIR_ADDRESS.toLowerCase() && t !== CUSDC_ADDRESS.toLowerCase()) return true;
    if (t !== EXITFAIR_ADDRESS.toLowerCase() || !data) return false;
    try {
      const { functionName, args } = decodeFunctionData({ abi: exitFairAbi, data });
      return HANDLE_GETTERS.has(functionName) && this.joined.has(String((args as readonly unknown[])[0]).toLowerCase());
    } catch {
      return false;
    }
  }

  /** Asks the real public RPCs (in fallback order) from the test process. */
  private async real(body: { id: number; method: string; params?: unknown[] }) {
    let last: unknown;
    for (const url of RPCS) {
      try {
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await r.json();
      } catch (e) {
        last = e;
      }
    }
    return { jsonrpc: "2.0", id: body.id, error: { code: -32603, message: `real RPC failed: ${(last as Error)?.message}` } };
  }

  private async answerAny(body: { id: number; method: string; params?: unknown[] }) {
    if (this.forwards(body)) {
      this.methods.push(body.method);
      return this.real(body);
    }
    return this.answer(body);
  }

  /** Routes the public RPCs (+ the mock wallet's RPC) to this chain and answers every other external origin 503 (recorded). */
  async attach(page: Page) {
    const cors = { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    const hosts: string[] = [...RPCS, WALLET_RPC];
    const joinedSel = toFunctionSelector("hasEverJoined(address)");
    const roundSel = toFunctionSelector("currentRoundId()");
    await page.route(
      (u) => u.protocol.startsWith("http") && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname),
      async (route: Route) => {
        const url = route.request().url();
        const host = hosts.find((h) => url.startsWith(h));
        if (!host) {
          if (this.forward) return route.continue(); // real-SDK mode: the Zama relayer etc. are real
          this.external.push(url);
          return route.fulfill({ status: 503, headers: cors, body: "offline test" });
        }
        if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
        this.hits[host] = (this.hits[host] ?? 0) + 1;
        const mode = this.hostMode[host] ?? "ok";
        if (mode === "hang") return; // never answered (the app's own timeout aborts the fetch)
        if (typeof mode === "number") return route.fulfill({ status: mode, headers: cors, body: mode === 429 ? "Too Many Requests" : "Internal Server Error" });
        if (this.hostDelay[host]) await new Promise((r) => setTimeout(r, this.hostDelay[host]));
        const raw = route.request().postData() ?? "{}";
        if (this.roundGate && raw.includes(roundSel.slice(2))) await this.roundHold(Date.now());
        if (this.failJoinedHttp && raw.includes(joinedSel.slice(2))) {
          this.joinedReads++;
          return route.fulfill({ status: 500, headers: cors, body: "Internal Server Error" });
        }
        const body = JSON.parse(raw);
        const out = Array.isArray(body) ? await Promise.all(body.map((b) => this.answerAny(b))) : await this.answerAny(body);
        return route.fulfill({ status: 200, headers: cors, body: JSON.stringify(out) });
      },
    );
  }
}

/** Round id of the offline Join tests: Round 4, whose stored list (ROUND_LEAVES, FAY claim $1,500) gives the root. */
export const JOIN_TEST_ROUND = 4n;

/**
 * MockChain for the Join screen tests: fixed round JOIN_TEST_ROUND, Open, fixed deadline JOIN_TEST_DEADLINE (pin the
 * page clock with helpers.pinJoinClock), merkleRoot = root of the list the app stores for that round id.
 * forward: real Zama SDK (see MockChain.forward).
 */
export function joinTestChain(opts: { joined?: string[]; forward?: boolean } = {}) {
  const chain = new MockChain({ joined: opts.joined });
  chain.live = { id: JOIN_TEST_ROUND, state: 1, deadline: JOIN_TEST_DEADLINE };
  chain.forward = opts.forward ?? false;
  return chain;
}

export type WalletOpts = {
  address?: string;
  /** Inject the provider only when the test calls window.__fw.inject() (late wallet). */
  late?: boolean;
  /** Announce through EIP-6963 only (no window.ethereum). */
  eip6963Only?: boolean;
  /** Values the FHE stand-in returns per handle (decimal strings). */
  decryptValues?: Record<string, string>;
  receiptPollMs?: number;
  receiptTimeoutMs?: number;
  /** Hex chain id the wallet reports (default "0x61", BSC testnet). */
  chainId?: string;
  /** Delay (ms) before the wallet answers eth_accounts / eth_chainId (to force a reply order). */
  delays?: { accounts?: number; chainId?: number };
  /** Where the wallet forwards reads (default: the first public RPC, like a wallet using the same node). */
  rpc?: string;
  /** Price bucket the public-decryption stand-in returns (Fund screen "Publish the price"); default 4. */
  publicWinner?: number;
  /** Fund screen refresh interval in ms (default: the app's 15 s). */
  fundRefreshMs?: number;
  /** "Check again" after a Fund tx confirms when the fresh read has no result within this (app default 15 s). */
  fundUpdateSlowMs?: number;
};

/**
 * Installs (before any page script) the mock wallet, the FHE stand-in and a "text ever shown" recorder.
 * In the page: window.__fw = { setAccount(a), emit(ev, x), hold(name), open(name), waiting(name), listenerCount(ev), inject(), calls }.
 * `calls` lists every EIP-1193 method the app asked the wallet for, in order.
 */
export async function installMockWallet(page: Page, opts: WalletOpts = {}) {
  await page.addInitScript(
    ({ address, late, eip6963Only, decryptValues, rpc, receiptPollMs, receiptTimeoutMs, chainId, delays, publicWinner, mockProof, fundRefreshMs, fundUpdateSlowMs }) => {
      const delay = (ms: number | undefined) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
      type Fn = (a: unknown) => void;
      const listeners: Record<string, Fn[]> = {};
      const gates: Record<string, { p: Promise<void>; r: () => void; waiting: number }> = {};
      const gate = (n: string) => {
        if (!gates[n]) {
          let r!: () => void;
          const p = new Promise<void>((res) => (r = res));
          gates[n] = { p, r, waiting: 0 };
        }
        return gates[n];
      };
      const holds = new Set<string>();
      const pass = async (n: string) => {
        if (!holds.has(n)) return;
        const g = gate(n);
        g.waiting++;
        await g.p;
        g.waiting--;
      };
      let current = address;
      // Survives page.reload() like a real wallet that remembers the site connection.
      let connected = sessionStorage.getItem("fw-connected") === "1";
      const emit = (ev: string, a: unknown) => (listeners[ev] ?? []).slice().forEach((f) => f(a));
      const err = (code: number, message: string) => Object.assign(new Error(message), { code });
      let id = 1;
      const calls: string[] = [];
      /** Encryptions the app started through the FHE stand-in. */
      let encrypts = 0;
      /** Public decryptions the app asked the stand-in for. */
      let publicDecrypts = 0;
      const forward = async (method: string, params?: unknown[]) => {
        const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params: params ?? [] }) });
        const j = await r.json();
        if (j.error) throw err(j.error.code, j.error.message);
        return j.result;
      };
      const provider = {
        isMetaMask: true,
        async request({ method, params }: { method: string; params?: unknown[] }) {
          calls.push(method);
          switch (method) {
            case "eth_requestAccounts":
              connected = true;
              sessionStorage.setItem("fw-connected", "1");
              return current ? [current] : [];
            case "eth_accounts": {
              const out = connected && current ? [current] : [];
              await delay(delays.accounts);
              return out;
            }
            case "eth_chainId":
              await delay(delays.chainId);
              return chainId;
            case "eth_sendTransaction": {
              const from = String((params?.[0] as { from?: string })?.from ?? "").toLowerCase();
              await pass("send");
              // fw.hold(page, "reject-send"): the user presses Reject in the wallet.
              if (holds.has("reject-send")) throw err(4001, "User rejected the request.");
              // fw.hold(page, "fail-send"): the wallet fails after it was asked (not a refusal).
              if (holds.has("fail-send")) throw err(-32603, "Internal JSON-RPC error.");
              return forward(method, [{ ...(params?.[0] as object), from }]);
            }
            case "eth_signTypedData_v4":
            case "personal_sign":
            case "eth_sign":
            case "eth_sendRawTransaction":
            case "wallet_switchEthereumChain":
            case "wallet_addEthereumChain":
              throw err(4001, `Test wallet refuses ${method}`);
            default:
              return forward(method, params);
          }
        },
        on(ev: string, f: Fn) {
          (listeners[ev] ??= []).push(f);
        },
        removeListener(ev: string, f: Fn) {
          listeners[ev] = (listeners[ev] ?? []).filter((x) => x !== f);
        },
      };
      const inject = () => {
        if (eip6963Only) {
          const announce = () =>
            window.dispatchEvent(
              new CustomEvent("eip6963:announceProvider", {
                detail: Object.freeze({ info: { uuid: "00000000-0000-4000-8000-000000000000", name: "Mock", icon: "data:,", rdns: "test.mock" }, provider }),
              }),
            );
          window.addEventListener("eip6963:requestProvider", announce);
          announce();
        } else {
          (window as unknown as { ethereum: unknown }).ethereum = provider;
          window.dispatchEvent(new Event("ethereum#initialized"));
        }
      };
      (window as unknown as { __fw: unknown }).__fw = {
        setAccount(a: string | null) {
          current = a ?? "";
          emit("accountsChanged", a ? [a] : []);
        },
        emit,
        hold: (n: string) => holds.add(n),
        open: (n: string) => {
          holds.delete(n);
          gate(n).r();
        },
        waiting: (n: string) => gates[n]?.waiting ?? 0,
        listenerCount: (ev: string) => (listeners[ev] ?? []).length,
        inject,
        calls,
        encrypts: () => encrypts,
        publicDecrypts: () => publicDecrypts,
      };
      // FHE stand-in (lib/e2e.ts; ignored by normal builds).
      (window as unknown as { __EXITFAIR_E2E__: unknown }).__EXITFAIR_E2E__ = {
        receiptPollMs,
        receiptTimeoutMs,
        ...(fundRefreshMs ? { fundRefreshMs } : {}),
        ...(fundUpdateSlowMs ? { fundUpdateSlowMs } : {}),
        fhe: {
          async publicDecrypt(handles: string[]) {
            publicDecrypts++;
            await pass("public-decrypt");
            return { clearValues: Object.fromEntries(handles.map((h) => [h, String(publicWinner)])), decryptionProof: mockProof };
          },
          async encrypt(_account: string, bucket: number) {
            encrypts++;
            await pass("encrypt");
            return { handle: "0x" + bucket.toString(16).padStart(2, "0") + "ee".repeat(31), inputProof: "0x00" };
          },
          async decrypt(account: string, handles: string[]) {
            await pass(`decrypt:${account.toLowerCase()}`);
            return Object.fromEntries(handles.map((h) => [h, decryptValues[h.toLowerCase()] ?? "0"]));
          },
        },
      };
      // Record every text ever rendered (to prove a message NEVER appeared, not just "not now").
      const seen: string[] = [];
      (window as unknown as { __seenText: string[] }).__seenText = seen;
      new MutationObserver(() => {
        const t = document.body?.innerText ?? "";
        if (seen[seen.length - 1] !== t) seen.push(t);
      }).observe(document, { subtree: true, childList: true, characterData: true });
      if (!late) inject();
    },
    {
      address: opts.address ?? FAY,
      late: opts.late ?? false,
      eip6963Only: opts.eip6963Only ?? false,
      decryptValues: Object.fromEntries(Object.entries(opts.decryptValues ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      rpc: opts.rpc ?? RPC,
      receiptPollMs: opts.receiptPollMs ?? 250,
      receiptTimeoutMs: opts.receiptTimeoutMs ?? 30_000,
      chainId: opts.chainId ?? "0x61",
      delays: opts.delays ?? {},
      publicWinner: opts.publicWinner ?? 4,
      mockProof: MOCK_PROOF,
      fundRefreshMs: opts.fundRefreshMs ?? 0,
      fundUpdateSlowMs: opts.fundUpdateSlowMs ?? 0,
    },
  );
}

/** Text that appeared at any time since the page loaded. */
export const everShown = (page: Page) => page.evaluate(() => (window as unknown as { __seenText: string[] }).__seenText.join("\n----\n"));

export const fw = {
  setAccount: (page: Page, a: string | null) => page.evaluate((x) => (window as unknown as { __fw: { setAccount(a: string | null): void } }).__fw.setAccount(x), a),
  hold: (page: Page, n: string) => page.evaluate((x) => (window as unknown as { __fw: { hold(n: string): void } }).__fw.hold(x), n),
  open: (page: Page, n: string) => page.evaluate((x) => (window as unknown as { __fw: { open(n: string): void } }).__fw.open(x), n),
  waiting: (page: Page, n: string) => page.evaluate((x) => (window as unknown as { __fw: { waiting(n: string): number } }).__fw.waiting(x), n),
  listenerCount: (page: Page, ev: string) => page.evaluate((x) => (window as unknown as { __fw: { listenerCount(e: string): number } }).__fw.listenerCount(x), ev),
  emit: (page: Page, ev: string, a: unknown) => page.evaluate(([e, x]) => (window as unknown as { __fw: { emit(e: string, a: unknown): void } }).__fw.emit(e as string, x), [ev, a] as const),
  inject: (page: Page) => page.evaluate(() => (window as unknown as { __fw: { inject(): void } }).__fw.inject()),
  /** Encryptions started through the FHE stand-in so far. */
  encrypts: (page: Page) => page.evaluate(() => (window as unknown as { __fw: { encrypts(): number } }).__fw.encrypts()),
  /** EIP-1193 methods the app asked the wallet for. */
  calls: (page: Page) => page.evaluate(() => [...(window as unknown as { __fw: { calls: string[] } }).__fw.calls]),
};

/** localStorage pending-join record for a wallet (any round), or null. */
export const storedPending = (page: Page, wallet: string) =>
  page.evaluate(
    ([c, w]) => {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)!;
        if (k.startsWith(`exitfair:pending-join:${c}:`) && k.endsWith(`:${w}`)) return { key: k, value: JSON.parse(localStorage.getItem(k)!) };
      }
      return null;
    },
    [EXITFAIR_ADDRESS.toLowerCase(), wallet.toLowerCase()] as const,
  );
