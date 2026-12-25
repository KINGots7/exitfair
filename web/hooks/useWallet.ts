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
import { useCallback, useEffect, useRef, useState } from "react";
import { getAddress, type Address, type EIP1193Provider } from "viem";
import { ADD_CHAIN_PARAMS, CHAIN_ID, CHAIN_ID_HEX } from "@/lib/config";
import { readAccount } from "@/lib/chain";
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
    const t0 = guard.current.current();
    p.request({ method: "eth_accounts" })
      .then((a) => {
        if (guard.current.isCurrent(t0)) applyAccount(firstAccount(a));
      })
      .catch(() => {});
    p.request({ method: "eth_chainId" })
      .then((c) => {
        if (guard.current.isCurrent(t0)) setChainId(Number(c));
      })
      .catch(() => {});
    const onAccounts = (a: unknown) => applyAccount(firstAccount(a));
    const onChain = (c: unknown) => setChainId(Number(c as string));
    const onDisconnect = () => applyAccount(null);
    p.on?.("accountsChanged", onAccounts as never);
    p.on?.("chainChanged", onChain as never);
    p.on?.("disconnect", onDisconnect as never);
    return () => {
      p.removeListener?.("accountsChanged", onAccounts as never);
      p.removeListener?.("chainChanged", onChain as never);
      p.removeListener?.("disconnect", onDisconnect as never);
    };
  }, [provider, applyAccount]);

  // ---------------------------------------------------------------- balance + hasEverJoined (session-bound)
  const refreshAccount = useCallback(async () => {
    const t = guard.current.current();
    if (!t.account) {
      setBalance(null);
      setJoined(null);
      return;
    }
    try {
      const r = await readAccount(getAddress(t.account));
      if (!guard.current.isCurrent(t)) return; // wallet changed while reading: drop
      setBalance(r.balance);
      setJoined(r.joined);
      setReadFailed(false);
    } catch {
      if (guard.current.isCurrent(t)) setReadFailed(true);
    }
  }, []);

  useEffect(() => {
    refreshAccount();
    const t = setInterval(refreshAccount, 20_000);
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
      setProvider(eth);
    }
    setHasWallet(true);
    setConnecting(true);
    const t0 = guard.current.current();
    try {
      const a = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      if (!guard.current.isCurrent(t0)) return; // accountsChanged already moved us on
      applyAccount(firstAccount(a));
      const t1 = guard.current.current();
      const c = await eth.request({ method: "eth_chainId" });
      if (guard.current.isCurrent(t1)) setChainId(Number(c));
    } catch (e) {
      if (guard.current.isCurrent(t0)) setError({ kind: classifyError(e, "connect"), phase: "connect", detail: errorDetail(e) });
    } finally {
      setConnecting(false);
    }
  }, [applyAccount]);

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
