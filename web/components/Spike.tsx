"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  custom,
  formatEther,
  getAddress,
  http,
  isHex,
  type Address,
  type EIP1193Provider,
  type Hex,
} from "viem";
import { bscTestnet } from "viem/chains";
import { exitFairAbi } from "@/lib/exitfair-abi";
import {
  ADD_CHAIN_PARAMS,
  CHAIN_ID,
  CHAIN_ID_HEX,
  EXITFAIR_ADDRESS,
  EXPLORER,
  NEVER_EXIT,
  ROUND_STATES,
  RPC_URL,
  bucketLabel,
  formatClaim,
  short,
} from "@/lib/config";
import { ROUND_LEAVES, ROUND_LEAVES_ROUND_ID } from "@/lib/round-leaves";
import { leafOf, proofFromList, verifyProof } from "@/lib/merkle";
import { classifySdkError, encryptMinBucket, errorText, isUserRejection, loadSdkModules, resetSdk, userDecrypt } from "@/lib/fhe";

const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC_URL) });

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

type RoundView = {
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

type Eligibility =
  | { kind: "loading" }
  | { kind: "no-list" }
  | { kind: "list-mismatch"; listRoot: Hex }
  | { kind: "not-listed"; source: "list" | "query" }
  | { kind: "listed"; claim: bigint; proof: Hex[]; source: "list" | "query" };

type Encrypted = { handle: Hex; inputProof: Hex; bucket: number; account: Address; ms: number };
type JoinResult = { hash: Hex; status?: "pending" | "success" | "reverted"; gasUsed?: bigint; block?: bigint };

const MAX_AUTO_RETRIES = 3;

// ---------------------------------------------------------------------------------------------------------
// Revert decoding
// ---------------------------------------------------------------------------------------------------------

function explainContractError(e: unknown): string {
  if (isUserRejection(e)) return "Transaction rejected in the wallet. Nothing was sent.";
  if (e instanceof BaseError) {
    const rev = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (rev instanceof ContractFunctionRevertedError) {
      const name = rev.data?.errorName;
      switch (name) {
        case "AlreadyJoined":
          return "This wallet has already joined ExitFair. Each victim can join only once, ever.";
        case "InvalidProof":
          return "Not listed: the claim size / Merkle proof does not match this round's list for this wallet.";
        case "DeadlinePassed":
          return "The join deadline for this round has passed.";
        case "WrongRoundState":
          return "The round is not open for joins.";
        case "NoOpenRound":
          return "No round has been opened yet.";
        case "ClaimCapExceeded":
          return "The total claim cap of this ExitFair would be exceeded.";
        case "SenderNotAllowedToUseHandle":
          return "The encrypted input is bound to a different wallet. Encrypt again with the connected wallet.";
        default:
          if (name) return `Contract reverted: ${name}${rev.data?.args ? `(${rev.data.args.join(", ")})` : ""}`;
      }
    }
    return e.shortMessage;
  }
  return errorText(e);
}

// ---------------------------------------------------------------------------------------------------------
// Small UI helpers
// ---------------------------------------------------------------------------------------------------------

function Card({ title, step, children }: { title: string; step?: number; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
      <h2 className="mb-3 text-base font-semibold text-slate-100">
        {step !== undefined && <span className="mr-2 text-emerald-400">{step}.</span>}
        {title}
      </h2>
      <div className="space-y-2 text-sm">{children}</div>
    </section>
  );
}

function Row({ k, children, testId }: { k: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <div className="w-40 shrink-0 text-slate-400">{k}</div>
      <div className="min-w-0 break-all font-mono text-slate-100" data-testid={testId}>
        {children}
      </div>
    </div>
  );
}

const btn =
  "rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 bg-emerald-500 text-slate-950 hover:bg-emerald-400";
const btnGhost =
  "rounded-lg px-3 py-1.5 text-sm font-medium border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40";

function fmtTime(ts: bigint) {
  const d = new Date(Number(ts) * 1000);
  return { utc: d.toUTCString(), local: d.toLocaleString() };
}

function fmtLeft(sec: number) {
  if (sec <= 0) return "passed";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}h ${m}m ${s}s left`;
}

// ---------------------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------------------

export default function Spike() {
  // --- public round panel
  const [round, setRound] = useState<RoundView | null>(null);
  const [roundErr, setRoundErr] = useState<string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  // --- SDK
  const [sdkStatus, setSdkStatus] = useState<"loading" | "ready" | "error">("loading");
  const [sdkInfo, setSdkInfo] = useState("");

  // --- wallet
  const [hasWallet, setHasWallet] = useState<boolean | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [joined, setJoined] = useState<boolean | null>(null);
  const [connecting, setConnecting] = useState(false);

  // --- flow
  const [bucket, setBucket] = useState<number | null>(null);
  const [encrypting, setEncrypting] = useState(false);
  const [encStartedAt, setEncStartedAt] = useState<number | null>(null);
  const [encrypted, setEncrypted] = useState<Encrypted | null>(null);
  const [confirmFinal, setConfirmFinal] = useState(false);
  const [joining, setJoining] = useState<null | "simulating" | "wallet" | "mining">(null);
  const [joinRes, setJoinRes] = useState<JoinResult | null>(null);

  // --- decrypt
  const [decrypting, setDecrypting] = useState(false);
  const [decryptProgress, setDecryptProgress] = useState("");
  const [decrypted, setDecrypted] = useState<{ minBucket: string; remaining: string } | null>(null);
  const [canRetryDecrypt, setCanRetryDecrypt] = useState(false);

  const [error, setError] = useState<string | null>(null);

  // --- query-param override (?claim=...&proof=0x..,0x..)
  const [override, setOverride] = useState<{ claim: bigint; proof: Hex[] } | { error: string } | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const c = q.get("claim");
    if (c === null) return;
    try {
      const claim = BigInt(c);
      if (claim <= 0n || claim >= 2n ** 64n) throw new Error("claim out of uint64 range");
      const raw = (q.get("proof") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      for (const p of raw) if (!isHex(p) || p.length !== 66) throw new Error(`bad proof element ${p}`);
      setOverride({ claim, proof: raw as Hex[] });
    } catch (e) {
      setOverride({ error: `Ignoring ?claim/?proof: ${errorText(e)}` });
    }
  }, []);

  const eth = typeof window !== "undefined" ? window.ethereum : undefined;

  // -------------------------------------------------------------------------------------------------------
  // Public round reads (no wallet)
  // -------------------------------------------------------------------------------------------------------
  const loadRound = useCallback(async () => {
    try {
      const id = await publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "currentRoundId" });
      const [r, pc] = await Promise.all([
        publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "getRound", args: [id] }),
        publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "participantCount" }),
      ]);
      setRound({
        id,
        merkleRoot: r.merkleRoot,
        deadline: r.deadline,
        priceCapBucket: r.priceCapBucket,
        winningBucket: r.winningBucket,
        state: r.state,
        joins: r.joins,
        participantCount: pc,
        readAt: Date.now(),
      });
      setRoundErr(null);
    } catch (e) {
      setRoundErr(`Could not read the round from ${RPC_URL}: ${errorText(e)}`);
    }
  }, []);

  useEffect(() => {
    loadRound();
    const t = setInterval(loadRound, 15_000);
    const c = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1_000);
    return () => {
      clearInterval(t);
      clearInterval(c);
    };
  }, [loadRound]);

  // -------------------------------------------------------------------------------------------------------
  // Load the SDK module in the browser on mount (proves the browser entry + WASM chunk load).
  // -------------------------------------------------------------------------------------------------------
  useEffect(() => {
    let alive = true;
    loadSdkModules()
      .then(() => {
        if (!alive) return;
        setSdkStatus("ready");
        setSdkInfo(
          `@zama-fhe/sdk/web loaded · crossOriginIsolated: ${window.crossOriginIsolated ? "yes (multi-threaded WASM)" : "no (single-threaded WASM)"}`,
        );
      })
      .catch((e) => {
        if (!alive) return;
        setSdkStatus("error");
        setSdkInfo(`FHE SDK failed to load: ${errorText(e)}`);
      });
    return () => {
      alive = false;
    };
  }, []);

  // -------------------------------------------------------------------------------------------------------
  // Wallet
  // -------------------------------------------------------------------------------------------------------
  useEffect(() => {
    setHasWallet(!!window.ethereum);
    const p = window.ethereum;
    if (!p) return;
    // Silent reconnect if the site is already authorized.
    p.request({ method: "eth_accounts" })
      .then((a) => {
        const list = a as string[];
        if (list.length) setAccount(getAddress(list[0]));
      })
      .catch(() => {});
    p.request({ method: "eth_chainId" })
      .then((c) => setChainId(Number(c)))
      .catch(() => {});
    const onAccounts = (a: unknown) => {
      const list = a as string[];
      setAccount(list.length ? getAddress(list[0]) : null);
    };
    const onChain = (c: unknown) => setChainId(Number(c as string));
    p.on?.("accountsChanged", onAccounts as never);
    p.on?.("chainChanged", onChain as never);
    return () => {
      p.removeListener?.("accountsChanged", onAccounts as never);
      p.removeListener?.("chainChanged", onChain as never);
    };
  }, []);

  // Anything bound to the previous account is invalid after a switch.
  const prevAccount = useRef<Address | null>(null);
  useEffect(() => {
    if (prevAccount.current !== account) {
      prevAccount.current = account;
      resetSdk();
      setEncrypted(null);
      setConfirmFinal(false);
      setJoinRes(null);
      setDecrypted(null);
      setError(null);
    }
  }, [account]);

  const refreshAccount = useCallback(async () => {
    if (!account) {
      setBalance(null);
      setJoined(null);
      return;
    }
    try {
      const [b, j] = await Promise.all([
        publicClient.getBalance({ address: account }),
        publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "hasEverJoined", args: [account] }),
      ]);
      setBalance(b);
      setJoined(j);
    } catch (e) {
      setError(`Could not read wallet state: ${errorText(e)}`);
    }
  }, [account]);

  useEffect(() => {
    refreshAccount();
    const t = setInterval(refreshAccount, 20_000);
    return () => clearInterval(t);
  }, [refreshAccount]);

  const connect = async () => {
    setError(null);
    if (!window.ethereum) {
      setError("No browser wallet found. Install MetaMask (or another EIP-1193 wallet) and reload.");
      return;
    }
    setConnecting(true);
    try {
      const a = (await window.ethereum.request({ method: "eth_requestAccounts" })) as string[];
      if (a.length) setAccount(getAddress(a[0]));
      setChainId(Number(await window.ethereum.request({ method: "eth_chainId" })));
    } catch (e) {
      setError(isUserRejection(e) ? "Connection request rejected in the wallet." : `Could not connect: ${errorText(e)}`);
    } finally {
      setConnecting(false);
    }
  };

  const switchChain = async () => {
    if (!window.ethereum) return;
    setError(null);
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID_HEX }] });
    } catch (e: any) {
      const code = e?.code ?? e?.data?.originalError?.code;
      if (code === 4902 || /unrecognized chain|not been added/i.test(errorText(e))) {
        try {
          await window.ethereum.request({ method: "wallet_addEthereumChain", params: [ADD_CHAIN_PARAMS] });
        } catch (e2) {
          setError(isUserRejection(e2) ? "Adding BSC Testnet was rejected in the wallet." : `Could not add BSC Testnet: ${errorText(e2)}`);
        }
      } else {
        setError(isUserRejection(e) ? "Network switch rejected in the wallet." : `Could not switch network: ${errorText(e)}`);
      }
    }
  };

  const rightChain = chainId === CHAIN_ID;

  // -------------------------------------------------------------------------------------------------------
  // Eligibility (Merkle proof computed in the browser, verified against the on-chain root)
  // -------------------------------------------------------------------------------------------------------
  const eligibility: Eligibility = useMemo(() => {
    if (!account || !round) return { kind: "loading" };
    if (override && "claim" in override) {
      const ok = verifyProof(override.proof, round.merkleRoot, leafOf(account, override.claim));
      return ok
        ? { kind: "listed", claim: override.claim, proof: override.proof, source: "query" }
        : { kind: "not-listed", source: "query" };
    }
    const r = proofFromList(ROUND_LEAVES, account);
    if (r.status === "no-list") return { kind: "no-list" };
    if (r.listRoot.toLowerCase() !== round.merkleRoot.toLowerCase()) return { kind: "list-mismatch", listRoot: r.listRoot };
    if (r.status === "absent") return { kind: "not-listed", source: "list" };
    if (!verifyProof(r.proof, round.merkleRoot, leafOf(account, r.claim))) return { kind: "not-listed", source: "list" };
    return { kind: "listed", claim: r.claim, proof: r.proof, source: "list" };
  }, [account, round, override]);

  // -------------------------------------------------------------------------------------------------------
  // Blockers for join (shown as error-message when there is no action error)
  // -------------------------------------------------------------------------------------------------------
  const deadlinePassed = round ? now >= Number(round.deadline) : false;
  const blocker: string | null = useMemo(() => {
    if (!account) return null;
    if (!rightChain) return "Wrong network: switch the wallet to BSC Testnet (chain 97).";
    if (joined) return "Already joined: this wallet has joined ExitFair before. One join per victim, ever.";
    if (round && round.state !== 1)
      return `Round not open: round ${round.id.toString()} is ${ROUND_STATES[round.state] ?? round.state}.`;
    if (round && deadlinePassed) return "Deadline passed: joins for this round are closed.";
    if (eligibility.kind === "not-listed") return "Not listed on this round's list: this wallet cannot join this round.";
    if (eligibility.kind === "list-mismatch")
      return "The leaf list in this build does not match the on-chain Merkle root, so no proof can be computed.";
    if (eligibility.kind === "no-list") return "The Round leaf list is not loaded in this build yet (use ?claim=&proof= to test).";
    if (balance === 0n) return "This wallet has 0 tBNB: it needs tBNB for gas.";
    return null;
  }, [account, rightChain, joined, round, deadlinePassed, eligibility, balance]);

  // -------------------------------------------------------------------------------------------------------
  // Encrypt in the browser
  // -------------------------------------------------------------------------------------------------------
  const encrypt = async () => {
    if (!eth || !account || bucket === null) return;
    setError(null);
    setEncrypted(null);
    setConfirmFinal(false);
    setEncrypting(true);
    const t0 = performance.now();
    setEncStartedAt(Date.now());
    try {
      const r = await encryptMinBucket(eth, account, bucket);
      setEncrypted({ ...r, bucket, account, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      setError(`Encryption failed: ${errorText(e)}`);
    } finally {
      setEncrypting(false);
      setEncStartedAt(null);
    }
  };

  const encryptionValid = !!encrypted && encrypted.account === account && encrypted.bucket === bucket;

  // -------------------------------------------------------------------------------------------------------
  // Join
  // -------------------------------------------------------------------------------------------------------
  const join = async () => {
    if (!eth || !account || !encrypted || eligibility.kind !== "listed") return;
    setError(null);
    setJoinRes(null);
    try {
      const args = [eligibility.claim, eligibility.proof, encrypted.handle, encrypted.inputProof] as const;
      setJoining("simulating");
      // Dry-run first so a revert (not listed / already joined / deadline / round state) is explained before
      // the wallet is asked to sign anything.
      const { request } = await publicClient.simulateContract({
        address: EXITFAIR_ADDRESS,
        abi: exitFairAbi,
        functionName: "join",
        args,
        account,
      });
      const gas = await publicClient.estimateContractGas({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "join", args, account });
      setJoining("wallet");
      const wallet = createWalletClient({ account, chain: bscTestnet, transport: custom(eth) });
      const hash = await wallet.writeContract({ ...request, gas: (gas * 13n) / 10n });
      setJoinRes({ hash, status: "pending" });
      setJoining("mining");
      const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
      setJoinRes({ hash, status: rc.status, gasUsed: rc.gasUsed, block: rc.blockNumber });
      if (rc.status !== "success") setError("The join transaction reverted on-chain.");
      refreshAccount();
      loadRound();
    } catch (e) {
      setError(explainContractError(e));
    } finally {
      setJoining(null);
    }
  };

  // -------------------------------------------------------------------------------------------------------
  // Decrypt own values (EIP-712 user decryption)
  // -------------------------------------------------------------------------------------------------------
  const decrypt = async () => {
    if (!eth || !account) return;
    setError(null);
    setDecrypted(null);
    setCanRetryDecrypt(false);
    setDecrypting(true);
    try {
      setDecryptProgress("Reading your encrypted handles from the contract…");
      const [hMin, hRem] = await Promise.all([
        publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "minBucketOf", args: [account] }),
        publicClient.readContract({ address: EXITFAIR_ADDRESS, abi: exitFairAbi, functionName: "remainingClaimOf", args: [account] }),
      ]);
      if (BigInt(hMin) === 0n && BigInt(hRem) === 0n) {
        setError("Nothing to decrypt: this wallet has no encrypted values in ExitFair (it has not joined).");
        return;
      }
      for (let attempt = 1; ; attempt++) {
        try {
          setDecryptProgress(
            attempt === 1
              ? "Waiting for your EIP-712 signature in the wallet, then asking the Zama relayer to re-encrypt for you…"
              : `Relayer attempt ${attempt}/${MAX_AUTO_RETRIES + 1}…`,
          );
          const out = await userDecrypt(eth, account, [hMin, hRem]);
          const min = BigInt(hMin) === 0n ? "unset" : String(out[hMin] ?? out[hMin.toLowerCase()]);
          const rem = BigInt(hRem) === 0n ? "unset" : String(out[hRem] ?? out[hRem.toLowerCase()]);
          setDecrypted({ minBucket: min, remaining: rem });
          setDecryptProgress("");
          return;
        } catch (e) {
          const kind = await classifySdkError(e);
          if (kind === "rejected") {
            setError("Signature refused: decryption needs your EIP-712 signature. Nothing was decrypted; you can try again.");
            setDecryptProgress("");
            return;
          }
          if (kind === "retryable" && attempt <= MAX_AUTO_RETRIES) {
            const wait = 5 * attempt;
            for (let s = wait; s > 0; s--) {
              setDecryptProgress(`Relayer is slow or busy (${errorText(e)}). Retrying in ${s}s… (attempt ${attempt + 1}/${MAX_AUTO_RETRIES + 1})`);
              await new Promise((r) => setTimeout(r, 1000));
            }
            continue;
          }
          setCanRetryDecrypt(true);
          setDecryptProgress("");
          setError(`Decryption failed: ${errorText(e)}. You can retry.`);
          return;
        }
      }
    } catch (e) {
      setCanRetryDecrypt(true);
      setDecryptProgress("");
      setError(`Decryption failed: ${errorText(e)}`);
    } finally {
      setDecrypting(false);
    }
  };

  // -------------------------------------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------------------------------------
  const shownError = error ?? blocker;
  const canEncrypt = !!account && rightChain && bucket !== null && sdkStatus === "ready" && !encrypting && !joining;
  const canJoin =
    !!account && rightChain && encryptionValid && confirmFinal && !blocker && eligibility.kind === "listed" && !joining && !encrypting;
  const dl = round ? fmtTime(round.deadline) : null;
  const finalized = round && (round.state === 3 || round.state === 4);

  return (
    <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 sm:py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">ExitFair · Browser FHE Spike</h1>
        <p className="text-sm text-slate-400">
          BSC Testnet (97) · contract{" "}
          <a className="text-emerald-400 underline" href={`${EXPLORER}/address/${EXITFAIR_ADDRESS}`} target="_blank" rel="noreferrer">
            {short(EXITFAIR_ADDRESS)}
          </a>
        </p>
        <p className="text-xs text-slate-500" data-testid="sdk-status" data-status={sdkStatus}>
          {sdkStatus === "loading" ? "Loading FHE SDK in the browser…" : sdkInfo}
        </p>
      </header>

      {shownError && (
        <div role="alert" data-testid="error-message" className="rounded-lg border border-rose-700 bg-rose-950/60 p-3 text-sm text-rose-200">
          {shownError}
        </div>
      )}

      {/* 1. Public round panel */}
      <Card title="Public round (read from chain, no wallet)">
        {roundErr && <p className="text-rose-300">{roundErr}</p>}
        {!round && !roundErr && <p className="text-slate-400">Loading…</p>}
        {round && (
          <>
            <Row k="Round" testId="round-id">
              {round.id.toString()}
            </Row>
            <Row k="State" testId="round-state">
              {ROUND_STATES[round.state] ?? `unknown (${round.state})`}
            </Row>
            <Row k="Deadline">
              {dl!.utc}
              <br />
              <span className="text-slate-400">local: {dl!.local}</span>
              <br />
              <span className={deadlinePassed ? "text-rose-300" : "text-emerald-300"}>{fmtLeft(Number(round.deadline) - now)}</span>
            </Row>
            <Row k="Joins this round">{round.joins}</Row>
            <Row k="Participants (all)">{round.participantCount.toString()}</Row>
            <Row k="Price cap">{round.priceCapBucket ? bucketLabel(round.priceCapBucket) : "-"}</Row>
            <Row k="Merkle root">{round.merkleRoot}</Row>
            {finalized && (
              <p className="pt-1 font-medium text-emerald-300" data-testid="round-price">
                {round.winningBucket > 0
                  ? `Round price: ${round.winningBucket * 5}¢. Sales volume is private.`
                  : "Round finalized without an exit price. Sales volume is private."}
              </p>
            )}
            {round.state === 5 && <p className="pt-1 text-amber-300">Round cancelled (fewer than 5 joins). No FHE work was done.</p>}
            <p className="text-xs text-slate-500">Refreshes every 15s · last read {new Date(round.readAt).toLocaleTimeString()}</p>
          </>
        )}
      </Card>

      {/* 2. Wallet */}
      <Card title="Wallet" step={1}>
        {hasWallet === false && <p className="text-amber-300">No browser wallet detected (window.ethereum). Install MetaMask or similar.</p>}
        {!account ? (
          <button className={btn} data-testid="connect-button" onClick={connect} disabled={connecting}>
            {connecting ? "Connecting…" : "Connect wallet"}
          </button>
        ) : (
          <>
            <Row k="Address" testId="wallet-address">
              {account}
            </Row>
            <Row k="Network" testId="chain-status">
              <span data-ok={rightChain ? "true" : "false"} className={rightChain ? "text-emerald-300" : "text-rose-300"}>
                {chainId === null ? "unknown" : rightChain ? "BSC Testnet (97)" : `Wrong network (chain ${chainId})`}
              </span>
            </Row>
            {!rightChain && (
              <button className={btn} data-testid="switch-chain-button" onClick={switchChain}>
                Switch to BSC Testnet
              </button>
            )}
            <Row k="tBNB balance">
              {balance === null ? "…" : `${formatEther(balance)} tBNB`}
              {balance === 0n && <span className="ml-2 font-sans text-amber-300">needs tBNB for gas</span>}
            </Row>
          </>
        )}
      </Card>

      {/* 3. Eligibility */}
      <Card title="Eligibility" step={2}>
        {!account ? (
          <p className="text-slate-400" data-testid="eligibility" data-state="disconnected">
            Connect a wallet to check.
          </p>
        ) : (
          <>
            <Row k="Already joined">{joined === null ? "…" : joined ? "yes (one join per victim, ever)" : "no"}</Row>
            <Row k="Round list" testId="eligibility">
              <span data-state={eligibility.kind}>
                {eligibility.kind === "loading" && "checking…"}
                {eligibility.kind === "listed" && (
                  <span className="text-emerald-300">
                    listed{eligibility.source === "query" ? " (from ?claim/?proof)" : ""}
                  </span>
                )}
                {eligibility.kind === "not-listed" && (
                  <span className="text-rose-300">
                    not listed on this round&apos;s list{eligibility.source === "query" ? " (?claim/?proof does not verify)" : ""}
                  </span>
                )}
                {eligibility.kind === "no-list" && <span className="text-amber-300">list not loaded (placeholder)</span>}
                {eligibility.kind === "list-mismatch" && (
                  <span className="text-amber-300">bundled list root {short(eligibility.listRoot)} ≠ on-chain root</span>
                )}
              </span>
            </Row>
            {eligibility.kind === "listed" && (
              <>
                <Row k="Claim size">
                  {formatClaim(eligibility.claim)} ({eligibility.claim.toString()} units)
                </Row>
                <Row k="Merkle proof">{eligibility.proof.length ? eligibility.proof.map((p) => short(p)).join(", ") : "(empty: single-leaf tree)"}</Row>
              </>
            )}
            {override && "error" in override && <p className="text-amber-300">{override.error}</p>}
            <p className="text-xs text-slate-500">
              Proof computed in the browser from the public leaf list (round {ROUND_LEAVES_ROUND_ID.toString()}, {ROUND_LEAVES.length} leaves)
              and checked against the on-chain root.
            </p>
          </>
        )}
      </Card>

      {/* 4. Choose + encrypt */}
      <Card title="Choose your minimum and encrypt it in the browser" step={3}>
        <label className="block text-slate-300" htmlFor="bucket">
          Minimum price per $1 of claim
        </label>
        <select
          id="bucket"
          data-testid="bucket-select"
          className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-slate-100"
          value={bucket ?? ""}
          onChange={(e) => {
            setBucket(e.target.value === "" ? null : Number(e.target.value));
            setConfirmFinal(false);
          }}
        >
          <option value="">Choose…</option>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((b) => (
            <option key={b} value={b}>
              {b * 5}¢ per $1 (bucket {b})
            </option>
          ))}
          <option value={0}>Never exit (0)</option>
        </select>
        <button className={btn} data-testid="encrypt-button" onClick={encrypt} disabled={!canEncrypt}>
          {encrypting ? "Encrypting…" : "Encrypt in browser"}
        </button>
        <div data-testid="encrypt-status" data-state={encrypting ? "running" : encryptionValid ? "done" : encrypted ? "stale" : "idle"}>
          {encrypting && (
            <p className="text-slate-300">
              Encrypting + generating the ZK input proof locally… {encStartedAt ? `${Math.floor((Date.now() - encStartedAt) / 1000)}s` : ""}
              <span className="block text-xs text-slate-500">First run downloads the FHE public key from the relayer.</span>
            </p>
          )}
          {encrypted && (
            <div className={encryptionValid ? "" : "opacity-50"}>
              <Row k="Encrypted handle">{short(encrypted.handle, 10)}</Row>
              <Row k="Input proof">
                {short(encrypted.inputProof, 10)} ({(encrypted.inputProof.length - 2) / 2} bytes)
              </Row>
              <Row k="Time">{(encrypted.ms / 1000).toFixed(1)}s in this browser</Row>
              {!encryptionValid && <p className="text-amber-300">Selection or wallet changed: encrypt again.</p>}
            </div>
          )}
          {!encrypting && !encrypted && <p className="text-slate-500">Not encrypted yet.</p>}
        </div>
      </Card>

      {/* 5. Confirm + join */}
      <Card title="Confirm and join" step={4}>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            data-testid="final-checkbox"
            className="mt-0.5 h-4 w-4"
            checked={confirmFinal}
            disabled={!encryptionValid}
            onChange={(e) => setConfirmFinal(e.target.checked)}
          />
          <span>
            I confirm: this is final. I can join only once and cannot change my minimum
            {bucket !== null ? ` (${bucket === 0 ? "never exit" : `${bucket * 5}¢ per $1`})` : ""}.
          </span>
        </label>
        <button className={btn} data-testid="join-button" onClick={join} disabled={!canJoin}>
          {joining === "simulating" ? "Checking…" : joining === "wallet" ? "Confirm in wallet…" : joining === "mining" ? "Waiting for receipt…" : "Join"}
        </button>
        <div data-testid="join-status" data-state={joining ?? joinRes?.status ?? "idle"}>
          {joinRes ? (
            <>
              <Row k="Tx">
                <a
                  data-testid="join-tx-link"
                  className="text-emerald-400 underline"
                  href={`${EXPLORER}/tx/${joinRes.hash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {short(joinRes.hash, 10)}
                </a>
              </Row>
              <Row k="Status">{joinRes.status}</Row>
              {joinRes.gasUsed !== undefined && <Row k="Gas used">{joinRes.gasUsed.toLocaleString("en-US")}</Row>}
              {joinRes.block !== undefined && <Row k="Block">{joinRes.block.toString()}</Row>}
            </>
          ) : (
            <p className="text-slate-500">{joining ? "…" : "Not sent."}</p>
          )}
        </div>
      </Card>

      {/* 6. Decrypt */}
      <Card title="Decrypt my values (only you can)" step={5}>
        <div className="flex flex-wrap gap-2">
          <button className={btn} data-testid="decrypt-button" onClick={decrypt} disabled={!account || !rightChain || decrypting || sdkStatus !== "ready"}>
            {decrypting ? "Decrypting…" : "Decrypt my values"}
          </button>
          {canRetryDecrypt && !decrypting && (
            <button className={btnGhost} data-testid="decrypt-retry-button" onClick={decrypt}>
              Retry
            </button>
          )}
        </div>
        {decryptProgress && (
          <p className="text-slate-300" data-testid="decrypt-progress">
            {decryptProgress}
          </p>
        )}
        <Row k="Min bucket" testId="decrypted-min-bucket">
          {decrypted
            ? decrypted.minBucket === "unset"
              ? "unset"
              : `${decrypted.minBucket} (${bucketLabel(Number(decrypted.minBucket))})`
            : "-"}
        </Row>
        <Row k="Remaining claim" testId="decrypted-remaining-claim">
          {decrypted
            ? decrypted.remaining === "unset"
              ? "unset"
              : `${decrypted.remaining} units (${formatClaim(BigInt(decrypted.remaining))})`
            : "-"}
        </Row>
        <p className="text-xs text-slate-500">
          Your wallet signs an EIP-712 permit; the Zama relayer returns values re-encrypted to a key held in this browser. A minimum of 0
          (or anything outside 1..8) is stored as {NEVER_EXIT} = never exit.
        </p>
      </Card>

      <footer className="space-y-1 rounded-xl border border-slate-800 p-4 text-xs text-slate-400">
        <p className="font-semibold text-slate-300">Trust note</p>
        <p>Your minimum is encrypted in this browser before it leaves your device; the contract and the fund never see it in clear.</p>
        <p>The confidential token (cUSDC) has observers who can decrypt payouts and balances.</p>
        <p>The token owner can block addresses or pause the token.</p>
      </footer>
    </main>
  );
}
