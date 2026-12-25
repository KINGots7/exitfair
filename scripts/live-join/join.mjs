// Live BSC Testnet (97) join(): encrypts minBucket=2 with @zama-fhe/sdk 3.10.0 (bscTestnet preset,
// Zama shared relayer), then sends join(20_000_000, [], handle, inputProof). Usage:
//   npm i @zama-fhe/sdk@3.10.0 ethers && PRIVATE_KEY=... node join.mjs
import fs from "node:fs";
import { ethers } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { bscTestnet } from "@zama-fhe/sdk/chains";

const RPC = "https://bsc-testnet-rpc.publicnode.com";
const C = process.env.EXITFAIR ?? "0xebCE13E120461D15Dbd04d8B07528765408dc351";
const raw = process.env.PRIVATE_KEY; // testnet-only key, never committed
if (!raw) throw new Error("set PRIVATE_KEY");
const provider = new ethers.JsonRpcProvider(RPC, 97);
const wallet = new ethers.Wallet(raw.startsWith("0x")?raw:"0x"+raw, provider);
const user = await wallet.getAddress();
const chain = { ...bscTestnet, network: RPC };
const config = createConfig({ chains: [chain], signer: wallet, relayers: { [chain.id]: node({ timeout: 300000 }) } });
const sdk = new ZamaSDK(config);
const t0 = Date.now();
const { encryptedValues, inputProof } = await sdk.encrypt({ values: [{ value: 2n, type: "euint8" }], contractAddress: C, userAddress: user });
const handle = encryptedValues[0];
console.log("ENCRYPT_MS", Date.now()-t0, "HANDLE", handle, "PROOF_BYTES", (inputProof.length-2)/2);
const abi = ["function join(uint64,bytes32[],bytes32,bytes)"];
const c = new ethers.Contract(C, abi, wallet);
const est = await c.join.estimateGas(20000000n, [], handle, inputProof);
console.log("EST_GAS", est.toString());
const tx = await c.join(20000000n, [], handle, inputProof, { gasLimit: est * 13n / 10n, gasPrice: ethers.parseUnits("1","gwei"), type: 0 });
console.log("JOIN_TX", tx.hash);
const rc = await tx.wait();
console.log("STATUS", rc.status, "BLOCK", rc.blockNumber, "GAS_USED", rc.gasUsed.toString());
process.exit(0);
