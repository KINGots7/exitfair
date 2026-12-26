import type { Address } from "viem";

export const CHAIN_ID = 97;
export const CHAIN_ID_HEX = "0x61";
/**
 * Public BSC testnet RPCs, tried in this order by lib/rpc.ts (viem fallback). All three answer CORS for any origin
 * and need no API key. RPC_URL is the first one. The Zama SDK reads through the whole list too (lib/fhe.ts sdkNetwork).
 */
export const PUBLIC_RPC_URLS = [
  "https://bsc-testnet-rpc.publicnode.com",
  "https://bsc-testnet-dataseed.bnbchain.org",
  "https://bsc-testnet.drpc.org",
] as const;
export const RPC_URL = PUBLIC_RPC_URLS[0];
export const EXPLORER = "https://testnet.bscscan.com";
export const EXITFAIR_ADDRESS: Address = "0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7";
export const CUSDC_ADDRESS: Address = "0xbD875FBC6048461f703691793049Da082CeF9e78";
/** Same-origin copy of @zama-fhe/sdk/dist/esm/encrypt.worker.js (scripts/copy-worker.mjs). */
export const ENCRYPT_WORKER_URL = "/zama/encrypt.worker.js";

export const ROUND_STATES = ["None", "Open", "Closed", "Settling", "Settled", "Cancelled"] as const;
export const NEVER_EXIT = 255;
export const CENTS_PER_BUCKET = 5;
export const NUM_BUCKETS = 8;
export const MIN_PARTICIPANTS = 5;
export const RELAYER_URL = "https://relayer.testnet.zama.org";
/** Claim units are $0.0001. */
export const CLAIM_UNITS_PER_DOLLAR = 10_000n;

export const ADD_CHAIN_PARAMS = {
  chainId: CHAIN_ID_HEX,
  chainName: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: [...PUBLIC_RPC_URLS],
  blockExplorerUrls: [EXPLORER],
};

export function bucketLabel(b: number): string {
  if (b === 0) return "0 - never exit";
  if (b === NEVER_EXIT) return "never exit (255)";
  return `${b} - ${b * CENTS_PER_BUCKET}¢ per $1`;
}

export function formatClaim(units: bigint): string {
  const whole = units / CLAIM_UNITS_PER_DOLLAR;
  const frac = (units % CLAIM_UNITS_PER_DOLLAR).toString().padStart(4, "0").replace(/0+$/, "");
  return `$${whole.toLocaleString("en-US")}${frac ? "." + frac : ""}`;
}

export const short = (h: string, n = 6) => (h.length <= 2 * n + 2 ? h : `${h.slice(0, n + 2)}…${h.slice(-n)}`);
