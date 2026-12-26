"use client";
// EIP-1193 wallet: silent reconnect via eth_accounts, accountsChanged / chainChanged / disconnect listeners,
// eth_requestAccounts on click, switch-or-add BSC testnet.
//
// Late wallets: the provider is looked for now, on 'ethereum#initialized' (MetaMask mobile injects late), on
// EIP-6963 'eip6963:announceProvider' (after we dispatch 'eip6963:requestProvider') and again after ~1 s.
// Listeners are attached once, as soon as a provider appears, and removed on unmount.
//
// Session guard: every account change / disconnect starts a new session (lib/session.ts) and resets balance,
// hasEverJoined and errors at once. Reads started in an older session are dropped when they resolve.
//
// Chain guard: chainId belongs to the PROVIDER, not to the account session. eth_chainId reads are guarded by a
// chain epoch that moves only when the provider changes, emits chainChanged, or disconnects - never on
// accountsChanged - so a returning user's chainId is kept whatever order eth_accounts / eth_chainId answer in.
import { useCallback, useEffect, useRef, useState } from "react";
import { getAddress, type Address, type EIP1193Provider } from "viem";
import { ADD_CHAIN_PARAMS, CHAIN_ID, CHAIN_ID_HEX } from "@/lib/config";
import { readAccount } from "@/lib/chain";
import { setReadWallet } from "@/lib/rpc";
import { classifyError, errorDetail, errorChain, type ErrorKind, type Phase } from "@/lib/errors";
import { SessionGuard, type SessionToken } from "@/lib/session";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export type WalletError = { kind: ErrorKind; phase: Phase; detail?: string };

/** How long we wait for a late-injected wallet before saying "no wallet". */
export const LATE_WALLET_MS = 1_000;

type Announce = CustomEvent<{ info?: { rdns?: string }; provider?: EIP1193Provider }>;

const firstAccount = (a: unknown): Address | null => {
  const list = Array.isArray(a) ? (a as string[]) : [];
  try {
    return list.length ? getAddress(list[0]) : null;
  } catch {
    return null;
  }
};

export function useWallet() {
  const [provider, setProvider] = useState<EIP1193Provider | null>(null);
  const [hasWallet, setHasWallet] = useState<boolean | null>(null);
  const [account, setAccountState] = useState<Address | null>(null);
  const [session, setSession] = useState(0);
  const [chainId, setChainId] = useState<number | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [joined, setJoined] = useState<boolean | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [error, setError] = useState<WalletError | null>(null);

  const guard = useRef(new SessionGuard());
  const providerRef = useRef<EIP1193Provider | null>(null);
  /** Moves on provider change, chainChanged and disconnect. An eth_chainId read applies only if it did not move. */
  const chainEpoch = useRef(0);
  const chainKnown = useRef(false);
  /** Balance/hasEverJoined reads: monotonic id (newest wins) + count in flight (interval ticks never overlap). */
  const acctSeq = useRef(0);
  const acctInFlight = useRef(0);

  const setChain = useCallback((c: number | null) => {
    chainKnown.current = c !== null && Number.isFinite(c);
    setChainId(chainKnown.current ? c : null);
  }, []);

  /** Reads eth_chainId from `p`; dropped if the provider changed, the chain changed or it disconnected meanwhile. */
  const readChain = useCallback(
    (p: EIP1193Provider) => {
      const epoch = chainEpoch.current;
      p.request({ method: "eth_chainId" })
        .then((c) => {
          if (chainEpoch.current === epoch && providerRef.current === p) setChain(Number(c));
        })
        .catch(() => {});
    },
    [setChain],
  );

  /** Switch to `next`. A different account (or none) starts a new session and clears everything bound to the old one. */
  const applyAccount = useCallback((next: Address | null) => {
    const g = guard.current;
    if ((next?.toLowerCase() ?? null) === g.activeAccount) return;
    const t = g.next(next);
    setSession(t.id);
    setAccountState(next);
    setBalance(null);
    setJoined(null);
    setReadFailed(false);
    setError(null);
  }, []);

  // ---------------------------------------------------------------- provider detection (incl. late injection)
  useEffect(() => {
    let found = false;
    const adopt = (p: EIP1193Provider | undefined | null) => {
      if (found || !p) return;
      found = true;
      providerRef.current = p;
      setProvider(p);
      setHasWallet(true);
    };
    const check = () => adopt(window.ethereum);
    const onAnnounce = (e: Event) => {
      // Prefer window.ethereum when it exists (it is what the user's wallet injects); otherwise the first announcer.
      const d = (e as Announce).detail;
      adopt(window.ethereum ?? d?.provider);
    };
    window.addEventListener("ethereum#initialized", check);
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    check();
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const t = setTimeout(() => {
      check();
      if (!found) setHasWallet(false); // still listening: a wallet that shows up later is adopted then
    }, LATE_WALLET_MS);
    return () => {
      clearTimeout(t);
      window.removeEventListener("ethereum#initialized", check);
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
    };
  }, []);

  // ---------------------------------------------------------------- listeners: attached once per provider
  useEffect(() => {
    const p = provider;
    if (!p) return;
    // Last-resort reads (all public RPCs down) may go through this provider - lib/rpc.ts checks eth_chainId === 97
    // right before every such read and never reads through it on any other chain.
    setReadWallet(p);
    chainEpoch.current++; // new provider: any chain read of the old one is stale
    const t0 = guard.current.current();
    p.request({ method: "eth_accounts" })
      .then((a) => {
        if (guard.current.isCurrent(t0)) applyAccount(firstAccount(a));
      })
      .catch(() => {});
    readChain(p);
    const onAccounts = (a: unknown) => {
      applyAccount(firstAccount(a));
      // The chain is NOT reset on an account change. Only if it is still unknown (e.g. after a disconnect) read it.
      if (!chainKnown.current) readChain(p);
    };
    const onChain = (c: unknown) => {
      chainEpoch.current++;
      setChain(Number(c as string));
    };
    const onDisconnect = () => {
      chainEpoch.current++;
      setChain(null);
      applyAccount(null);
    };
    p.on?.("accountsChanged", onAccounts as never);
    p.on?.("chainChanged", onChain as never);
    p.on?.("disconnect", onDisconnect as never);
    return () => {
      chainEpoch.current++;
      setReadWallet(null);
      p.removeListener?.("accountsChanged", onAccounts as never);
      p.removeListener?.("chainChanged", onChain as never);
      p.removeListener?.("disconnect", onDisconnect as never);
    };
  }, [provider, applyAccount, readChain]);

  // ---------------------------------------------------------------- balance + hasEverJoined (session-bound)
  // kind "poll" (interval tick) is skipped while a read is running; any other call starts a new read and only the
  // newest read of the current session may write state.
  const refreshAccount = useCallback(async (kind: "poll" | "manual" = "manual") => {
    const t = guard.current.current();
    if (!t.account) {
      setBalance(null);
      setJoined(null);
      return;
    }
    if (kind === "poll" && acctInFlight.current > 0) return;
    const id = ++acctSeq.current;
    acctInFlight.current++;
    if (kind === "manual") setReadFailed(false); // "Try again": the old failure is not shown while we read again
    try {
      const r = await readAccount(getAddress(t.account));
      if (!guard.current.isCurrent(t) || id !== acctSeq.current) return; // wallet changed or a newer read exists: drop
      setBalance(r.balance);
      setJoined(r.joined);
      setReadFailed(false);
    } catch {
      if (guard.current.isCurrent(t) && id === acctSeq.current) setReadFailed(true);
    } finally {
      acctInFlight.current--;
    }
  }, []);

  useEffect(() => {
    refreshAccount();
    const t = setInterval(() => refreshAccount("poll"), 20_000);
    return () => clearInterval(t);
  }, [refreshAccount, session]);

  const getProvider = () => providerRef.current ?? window.ethereum ?? null;

  const connect = useCallback(async () => {
    setError(null);
    const eth = providerRef.current ?? window.ethereum;
    if (!eth) {
      setHasWallet(false);
      setError({ kind: "no-wallet", phase: "connect" });
      return;
    }
    if (!providerRef.current) {
      providerRef.current = eth;
      chainEpoch.current++;
      setProvider(eth);
    }
    setHasWallet(true);
    setConnecting(true);
    const t0 = guard.current.current();
    try {
      const a = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      if (!guard.current.isCurrent(t0)) return; // accountsChanged already moved us on
      applyAccount(firstAccount(a));
      readChain(eth); // provider-guarded, not session-guarded
    } catch (e) {
      if (guard.current.isCurrent(t0)) setError({ kind: classifyError(e, "connect"), phase: "connect", detail: errorDetail(e) });
    } finally {
      setConnecting(false);
    }
  }, [applyAccount, readChain]);

  const switchChain = useCallback(async () => {
    const eth = providerRef.current ?? window.ethereum;
    if (!eth) return;
    setError(null);
    const t0 = guard.current.current();
    const report = (e: unknown) => {
      if (!guard.current.isCurrent(t0)) return;
      setError({ kind: classifyError(e, "switch") === "rejected" ? "rejected" : "wrong-network", phase: "switch", detail: errorDetail(e) });
    };
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID_HEX }] });
    } catch (e) {
      const code = errorChain(e).find((x) => typeof x.code === "number")?.code;
      if (code === 4902 || /unrecognized chain|not been added/i.test(errorDetail(e))) {
        try {
          await eth.request({ method: "wallet_addEthereumChain", params: [ADD_CHAIN_PARAMS] });
        } catch (e2) {
          report(e2);
        }
      } else {
        report(e);
      }
    }
  }, []);

  /** Token for an action starting now; pass it to isLive() after every await. */
  const token = useCallback((): SessionToken => guard.current.current(), []);
  const isLive = useCallback((t: SessionToken) => guard.current.isCurrent(t), []);

  return {
    provider,
    getProvider,
    hasWallet,
    account,
    session,
    token,
    isLive,
    chainId,
    rightChain: chainId === CHAIN_ID,
    balance,
    joined,
    connecting,
    readFailed,
    error,
    clearError: () => setError(null),
    connect,
    switchChain,
    refreshAccount,
  };
}

export type Wallet = ReturnType<typeof useWallet>;
