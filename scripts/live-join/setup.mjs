import fs from "node:fs";
import { ethers } from "ethers";
const D = "/workspace/exitfair-wallets";
const RPC = "https://bsc-testnet-rpc.publicnode.com";
const provider = new ethers.JsonRpcProvider(RPC, 97);
const names = ["victim_ada","victim_ben","victim_dee","victim_chi"];
for (const n of names) {
  const f = D + "/" + n + ".json";
  if (!fs.existsSync(f)) {
    const w = ethers.Wallet.createRandom();
    fs.writeFileSync(f, JSON.stringify({ address: w.address, private_key: w.privateKey }), { mode: 0o600 });
  }
  fs.chmodSync(f, 0o600);
}
const addr = n => JSON.parse(fs.readFileSync(D + "/" + n + ".json")).address;
for (const n of names) console.log(n, addr(n));
const fk = JSON.parse(fs.readFileSync(D + "/deployer.json")).data[0].private_key;
const fund = new ethers.Wallet(fk.startsWith("0x")?fk:"0x"+fk, provider);
console.log("fund", fund.address, ethers.formatEther(await provider.getBalance(fund.address)));
if (process.argv[2] === "fund") {
  let nonce = await provider.getTransactionCount(fund.address, "pending");
  for (const n of ["victim_ada","victim_ben","victim_dee"]) {
    const bal = await provider.getBalance(addr(n));
    if (bal >= ethers.parseEther("0.02")) { console.log(n, "already funded", ethers.formatEther(bal)); continue; }
    const tx = await fund.sendTransaction({ to: addr(n), value: ethers.parseEther("0.02"), gasPrice: ethers.parseUnits("1","gwei"), type: 0, nonce: nonce++ });
    const rc = await tx.wait();
    console.log(n, "FUND_TX", tx.hash, "status", rc.status);
  }
}
