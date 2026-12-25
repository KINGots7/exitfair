import type { NextConfig } from "next";

// Cross-origin isolation (COOP same-origin + COEP require-corp) on every route.
// Why: @fhevm/sdk (under @zama-fhe/sdk) runs TFHE/ZK-proof WASM multi-threaded only when
// SharedArrayBuffer is available, i.e. when the page is crossOriginIsolated. Without these headers it
// silently falls back to single-threaded (slower, still correct).
// Under require-corp, cross-origin fetch() in CORS mode still works: the Zama relayer and the public
// BSC RPC both answer CORS, so they are unaffected. Only no-cors subresources (e.g. third-party <img>)
// would need CORP headers - this page has none.
const securityHeaders = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The SDK is only ever imported dynamically inside client-side effects / event handlers
  // (see lib/fhe.ts). Keep it out of any server bundle just in case.
  serverExternalPackages: ["@zama-fhe/sdk", "@fhevm/sdk"],
  // Always inline this flag so normal builds compile the offline test hooks of lib/e2e.ts out entirely
  // ("1" only when playwright.config.ts builds for e2e/wallet-safety.spec.ts).
  env: { NEXT_PUBLIC_EXITFAIR_E2E: process.env.NEXT_PUBLIC_EXITFAIR_E2E === "1" ? "1" : "0" },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
