// 2a: the Zama SDK's own host-chain reads (chain.network) must survive a blocked publicnode.
//
// What the real @zama-fhe/sdk 3.10.0 does (checked by running it in Node, see the tests below): before every
// encrypt and every decrypt it reads the ACL / InputVerifier / KMSVerifier contracts (getVersion(), ...) through
// chain.network - NOT through the viem publicClient given to createConfig. With network = the publicnode URL string,
// blocking that host broke both. lib/fhe.ts now sets network = sdkNetwork(): an EIP-1193 provider over the same
// fallback list as every other read (lib/rpc.ts).
//
// The real-SDK tests (one file each, so every one gets a fresh SDK module: the SDK caches the contract version
// checks at module level) are test/fhe-network-encrypt.test.ts, test/fhe-network-decrypt.test.ts and
// test/fhe-network-control.test.ts. They run the REAL SDK (real createConfig, real web() relayer - inline in Node, no Worker - real ZamaSDK)
// through the app's real getSdk()/encryptMinBucket()/userDecrypt(), with fetch stubbed:
//   - https://bsc-testnet-rpc.publicnode.com  -> fails like a blocked host (TypeError: Failed to fetch)
//   - https://bsc-testnet-dataseed.bnbchain.org -> answers (a tiny fake node: chain id, getVersion per contract, KMS context signers)
//   - anything else (the Zama relayer) -> HTTP 503 (offline: the relayer step itself cannot be tested here)
// The FHE parts that need the real relayer / KMS cannot run offline, so the assertion is about the RPC path: every
// host-chain read the SDK makes for encrypt and for decrypt is answered by the backup RPC, publicnode never answers,
// and the SDK gets past those reads (it goes on to the relayer step).
import { describe, expect, it } from "vitest";
import type { EIP1193Provider } from "viem";
import { PUBLIC_RPC_URLS } from "@/lib/config";
import { makePublicClients } from "@/lib/rpc";
import { DATASEED, PUBLICNODE, stubFetch, type Hit } from "./helpers/fhe-network";

describe("sdkNetwork / sdkChain", () => {
  it("keeps the bscTestnet preset and replaces network with an EIP-1193 provider (not the publicnode URL)", async () => {
    const { sdkChain } = await import("@/lib/fhe");
    const { bscTestnet } = await import("@zama-fhe/sdk/chains");
    const c = sdkChain(bscTestnet);
    expect(typeof c.network).toBe("object");
    expect(typeof (c.network as EIP1193Provider).request).toBe("function");
    expect(c.id).toBe(97);
    expect(c.relayerUrl).toBe(bscTestnet.relayerUrl);
    expect(c.aclContractAddress).toBe(bscTestnet.aclContractAddress);
    expect(c.kmsContractAddress).toBe(bscTestnet.kmsContractAddress);
    expect(c.inputVerifierContractAddress).toBe(bscTestnet.inputVerifierContractAddress);
    expect(c.keyVerification).toBe(bscTestnet.keyVerification);
  });

  it("requests go through the fallback list: publicnode blocked -> answered by bnbchain dataseed", async () => {
    const { sdkNetwork } = await import("@/lib/fhe");
    const hits: Hit[] = [];
    const pcs = makePublicClients(PUBLIC_RPC_URLS, { fetchFn: stubFetch(hits, []) as unknown as typeof fetch });
    const net = sdkNetwork(pcs);
    expect(await net.request({ method: "eth_chainId" } as never)).toBe("0x61");
    expect(hits.map((h) => [h.host, h.ok])).toEqual([
      [PUBLICNODE, false],
      [DATASEED, true],
    ]);
    // sticky: the next request starts at the RPC that answered (publicnode is not hit again)
    await net.request({ method: "eth_blockNumber" } as never);
    expect(hits.slice(2).map((h) => [h.host, h.ok])).toEqual([[DATASEED, true]]);
  });
});
