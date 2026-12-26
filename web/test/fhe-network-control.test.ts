// 2a control: the OLD SDK config (network = publicnode URL string) with publicnode blocked: the SDK's host-chain
// reads never reach a backup RPC. Proves the encrypt/decrypt tests would catch a regression.
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { PUBLIC_RPC_URLS } from "@/lib/config";
import { makePublicClients } from "@/lib/rpc";
import { ACCOUNT, ACL, PUBLICNODE, hostReads, useBlockedPublicnode, wallet } from "./helpers/fhe-network";

describe("real Zama SDK, publicnode blocked, OLD config", () => {
  const s = useBlockedPublicnode();
  it("control: with the OLD config (network = publicnode URL string) the same SDK reads hit only publicnode and fail", async () => {
    const m = {
      core: await import("@zama-fhe/sdk"),
      web: await import("@zama-fhe/sdk/web"),
      viem: await import("@zama-fhe/sdk/viem"),
      chains: await import("@zama-fhe/sdk/chains"),
    };
    const { createPublicClient, createWalletClient, custom } = await import("viem");
    const { bscTestnet } = await import("viem/chains");
    const pcs = makePublicClients(PUBLIC_RPC_URLS);
    const chain = { ...m.chains.bscTestnet, network: PUBLICNODE };
    const config = m.viem.createConfig({
      chains: [chain],
      publicClient: pcs.client(),
      walletClient: createWalletClient({ account: ACCOUNT, chain: bscTestnet, transport: custom(wallet) }),
      relayers: { [chain.id]: m.web.web({ timeout: 5_000 }) },
    } as never);
    const sdk = new m.core.ZamaSDK(config);
    void createPublicClient;
    await sdk.encrypt({ values: [{ value: 3n, type: "euint8" }], contractAddress: ACL as Hex, userAddress: ACCOUNT } as never).catch(() => {});

    expect(hostReads(s.hits).length).toBeGreaterThan(0);
    expect(hostReads(s.hits).every((h) => h.host === PUBLICNODE && !h.ok)).toBe(true); // no backup: this was the bug
    sdk.dispose();
  }, 60_000);
});
