"use client";
// EIP-1193 window.ethereum wallet: same behaviour as the Phase 1 spike (silent reconnect via eth_accounts,
// accountsChanged / chainChanged listeners, eth_requestAccounts on click, switch-or-add BSC testnet).
import { useCallback, useEffect, useState } from "react";
import { getAddress, type Address, type EIP1193Provider } from "viem";
import { ADD_CHAIN_PARAMS, CHAIN_ID, CHAIN_ID_HEX } from "@/lib/config";
import { readAccount } from "@/lib/chain";
import { classifyError, errorDetail, errorChain, type ErrorKind, type Phase } from "@/lib/errors";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export type WalletError = { kind: ErrorKind; phase: Phase; detail?: string };

export function useWallet() {
  const [hasWallet, setHasWallet] = useState<boolean | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [joined, setJoined] = useState<boolean | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [error, setError] = useState<WalletError | null>(null);

  useEffect(() => {
    const p = window.ethereum;
    setHasWallet(!!p);
    if (!p) return;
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

  const refreshAccount = useCallback(async () => {
    if (!account) {
      setBalance(null);
      setJoined(null);
      return;
    }
    try {
      const r = await readAccount(account);
      setBalance(r.balance);
      setJoined(r.joined);
      setReadFailed(false);
    } catch {
      setReadFailed(true);
    }
  }, [account]);

  useEffect(() => {
    refreshAccount();
    const t = setInterval(refreshAccount, 20_000);
    return () => clearInterval(t);
  }, [refreshAccount]);

  const connect = useCallback(async () => {
    setError(null);
    const eth = window.ethereum;
    if (!eth) {
      setHasWallet(false);
      setError({ kind: "no-wallet", phase: "connect" });
      return;
    }
    setHasWallet(true);
    setConnecting(true);
    try {
      const a = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      if (a.length) setAccount(getAddress(a[0]));
      setChainId(Number(await eth.request({ method: "eth_chainId" })));
    } catch (e) {
      setError({ kind: classifyError(e, "connect"), phase: "connect", detail: errorDetail(e) });
    } finally {
      setConnecting(false);
    }
  }, []);

  const switchChain = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth) return;
    setError(null);
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID_HEX }] });
    } catch (e) {
      const code = errorChain(e).find((x) => typeof x.code === "number")?.code;
      if (code === 4902 || /unrecognized chain|not been added/i.test(errorDetail(e))) {
        try {
          await eth.request({ method: "wallet_addEthereumChain", params: [ADD_CHAIN_PARAMS] });
        } catch (e2) {
          setError({ kind: classifyError(e2, "switch") === "rejected" ? "rejected" : "wrong-network", phase: "switch", detail: errorDetail(e2) });
        }
      } else {
        setError({ kind: classifyError(e, "switch") === "rejected" ? "rejected" : "wrong-network", phase: "switch", detail: errorDetail(e) });
      }
    }
  }, []);

  return {
    hasWallet,
    account,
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
