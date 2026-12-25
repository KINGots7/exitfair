import fs from "node:fs";
import { ethers } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { bscTestnet } from "@zama-fhe/sdk/chains";
const D = "/workspace/exitfair-wallets";
const RPC = "https://bsc-testnet-rpc.publicnode.com";
const provider = new ethers.JsonRpcProvider(RPC, 97);
const GP = ethers.parseUnits("1","gwei");
const load = n => JSON.parse(fs.readFileSync(D + "/" + n + ".json"));
const fk = JSON.parse(fs.readFileSync(D + "/deployer.json")).data[0].private_key;
const fund = new ethers.Wallet(fk.startsWith("0x")?fk:"0x"+fk, provider);
const STATE = "/tmp/exitfair-live-join/state3.json";
const st = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE)) : {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
const art = JSON.parse(fs.readFileSync("/workspace/exitfair/out/ExitFair.sol/ExitFair.json"));
const abi = art.abi;
// Step 2: constructor is (fund, cUSDC) and openRound takes a 4th `addedBudget` arg (USDC base units).
const CUSDC = "0xbD875FBC6048461f703691793049Da082CeF9e78"; // cUSDCMock on BSC Testnet
const ADDED_BUDGET = 0n; // >0 requires USDCMock.approve(ExitFair, ADDED_BUDGET) by the fund first
const claims = { victim_ada: 20000000n, victim_ben: 10000000n, victim_dee: 20000000n, victim_chi: 30000000n };
const bids = { victim_ada: 2n, victim_ben: 4n, victim_dee: 0n };
// Merkle (OZ MerkleProof: sorted pairs, double-hashed leaves)
const leafOf = (a, c) => ethers.keccak256(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address","uint64"],[a,c])));
const hp = (a, b) => ethers.keccak256(ethers.concat(BigInt(a) < BigInt(b) ? [a,b] : [b,a]));
const order = ["victim_ada","victim_ben","victim_dee","victim_chi"];
const leaves = order.map(n => leafOf(load(n).address, claims[n]));
const l1 = [hp(leaves[0],leaves[1]), hp(leaves[2],leaves[3])];
const root = hp(l1[0], l1[1]);
const proofs = { victim_ada:[leaves[1],l1[1]], victim_ben:[leaves[0],l1[1]], victim_dee:[leaves[3],l1[0]], victim_chi:[leaves[2],l1[0]] };
st.merkle = { root, leaves: Object.fromEntries(order.map((n,i)=>[n,{address:load(n).address, claimSize: claims[n].toString(), leaf: leaves[i], proof: proofs[n]}])) };
save();
if (!st.contract) {
  const f = new ethers.ContractFactory(abi, art.bytecode.object, fund);
  const c = await f.deploy(fund.address, CUSDC, { gasPrice: GP, type: 0 });
  const rc = await c.deploymentTransaction().wait();
  st.contract = await c.getAddress(); st.deployTx = rc.hash; st.deployGas = rc.gasUsed.toString(); st.deployBlock = rc.blockNumber; save();
  console.log("DEPLOYED", st.contract, rc.hash, rc.status, rc.gasUsed.toString());
}
const C = st.contract;
if (!st.openTx) {
  const c = new ethers.Contract(C, abi, fund);
  const blk = await provider.getBlock("latest");
  const deadline = BigInt(blk.timestamp) + 7200n;
  const tx = await c.openRound(root, 8, deadline, ADDED_BUDGET, { gasPrice: GP, type: 0 });
  const rc = await tx.wait();
  st.openTx = tx.hash; st.openGas = rc.gasUsed.toString(); st.deadline = deadline.toString(); st.openStatus = rc.status; save();
  console.log("OPEN", tx.hash, rc.status, rc.gasUsed.toString());
}
st.joins = st.joins || {};
for (const n of ["victim_ada","victim_ben","victim_dee"]) {
  if (st.joins[n]) continue;
  const k = load(n);
  const wallet = new ethers.Wallet(k.private_key, provider);
  const chain = { ...bscTestnet, network: RPC };
  const config = createConfig({ chains: [chain], signer: wallet, relayers: { [chain.id]: node({ timeout: 300000 }) } });
  const sdk = new ZamaSDK(config);
  const t0 = Date.now();
  const { encryptedValues, inputProof } = await sdk.encrypt({ values: [{ value: bids[n], type: "euint8" }], contractAddress: C, userAddress: wallet.address });
  const handle = ethers.hexlify(encryptedValues[0]);
  const proofHex = ethers.hexlify(inputProof);
  const encMs = Date.now() - t0;
  const c = new ethers.Contract(C, abi, wallet);
  const est = await c.join.estimateGas(claims[n], proofs[n], handle, proofHex);
  const tx = await c.join(claims[n], proofs[n], handle, proofHex, { gasLimit: est * 13n / 10n, gasPrice: GP, type: 0 });
  const rc = await tx.wait();
  st.joins[n] = { address: wallet.address, tx: tx.hash, status: rc.status, block: rc.blockNumber, gasUsed: rc.gasUsed.toString(), est: est.toString(), handle, proofBytes: (proofHex.length-2)/2, encMs, bucket: bids[n].toString() };
  save();
  console.log("JOIN", n, tx.hash, rc.status, rc.gasUsed.toString(), "encMs", encMs);
}
process.exit(0);
