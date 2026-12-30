// Test-only hooks for the offline Playwright suite (e2e/wallet-safety.spec.ts).
//
// Compiled OUT of normal builds: NEXT_PUBLIC_EXITFAIR_E2E is inlined by Next at build time, so unless the build
// was made with NEXT_PUBLIC_EXITFAIR_E2E=1 (only playwright.config.ts does that) this function is `return
// undefined` and the bundler drops everything behind it. Nothing here can be set from a URL or query string;
// a test injects window.__EXITFAIR_E2E__ with page.addInitScript before the app loads.
import type { Address, Hex } from "viem";

export type E2EHooks = {
  /** Stand-in for the Zama SDK (no relayer needed offline). */
  fhe?: {
    encrypt(account: Address, bucket: number): Promise<{ handle: Hex; inputProof: Hex }>;
    decrypt(account: Address, handles: Hex[]): Promise<Record<string, bigint | boolean | string>>;
    /** Stand-in for the Zama public decryption (Fund screen "Publish the price"). */
    publicDecrypt?(handles: Hex[]): Promise<{ clearValues: Record<string, bigint | string | number>; decryptionProof: Hex }>;
  };
  /** Receipt polling interval / "not confirmed yet" timeout, so tests run in seconds. */
  receiptPollMs?: number;
  receiptTimeoutMs?: number;
  /** Live round refresh interval (default 15 s), so the failed-refresh test runs in seconds. */
  liveRefreshMs?: number;
  /** Fund screen refresh interval (default 15 s). */
  fundRefreshMs?: number;
  /** After a Fund tx confirms: "Check again" is offered when the fresh read has no result within this (default 15 s). */
  fundUpdateSlowMs?: number;
};

declare global {
  interface Window {
    __EXITFAIR_E2E__?: E2EHooks;
  }
}

export function e2eHooks(): E2EHooks | undefined {
  if (process.env.NEXT_PUBLIC_EXITFAIR_E2E !== "1") return undefined;
  if (typeof window === "undefined") return undefined;
  return window.__EXITFAIR_E2E__;
}
