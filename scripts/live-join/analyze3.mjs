import fs from "node:fs";
import { ethers } from "ethers";
const provider = new ethers.JsonRpcProvider("https://bsc-testnet-rpc.publicnode.com", 97);
const st = JSON.parse(fs.readFileSync("/tmp/exitfair-live-join/state3.json"));
const art = JSON.parse(fs.readFileSync("/workspace/exitfair/out/ExitFair.sol/ExitFair.json"));
const C = st.contract;
const names = {[C.toLowerCase()]:"ExitFair","0x24f6bbcd97e2fe90e43cb9c32b89a9828d8ece08":"FHEVMExecutor","0x9adac873ae2f737af011f0778305cff0b220ac36":"ACL","0xdd378841f0125656b97818d9d371e1027df4c424":"InputVerifier"};
const out = {};
for (const [n,j] of Object.entries(st.joins)) {
  const rc = await provider.send("eth_getTransactionReceipt", [j.tx]);
  const tx = await provider.send("eth_getTransactionByHash", [j.tx]);
  const counts = {}; const seq = [];
  for (const l of rc.logs) { const nm = names[l.address.toLowerCase()] || l.address; counts[nm]=(counts[nm]||0)+1; seq.push(nm+":"+l.topics[0].slice(0,10)); }
  const joined = rc.logs.filter(l=>l.address.toLowerCase()===C.toLowerCase());
  const cd = tx.input; let z=0; for (let i=2;i<cd.length;i+=2) if (cd.slice(i,i+2)==="00") z++;
  out[n] = { counts, total: rc.logs.length, seq, joinedData: joined.map(l=>({topics:l.topics.length, data:l.data})), gas: parseInt(rc.gasUsed,16), calldataBytes:(cd.length-2)/2, zeroBytes:z, status: rc.status };
}
const fmt = s => s.join(",");
console.log(JSON.stringify(Object.fromEntries(Object.entries(out).map(([n,o])=>[n,{counts:o.counts,total:o.total,gas:o.gas,cd:o.calldataBytes,zero:o.zeroBytes,joined:o.joinedData}]))));
console.log("seq ada==dee", fmt(out.victim_ada.seq)===fmt(out.victim_dee.seq), "ada==ben", fmt(out.victim_ada.seq)===fmt(out.victim_ben.seq));
// topic0 dictionary
const t0s = {}; for (const s of out.victim_ada.seq) t0s[s]=(t0s[s]||0)+1; console.log(JSON.stringify(t0s));
console.log("SEQ", fmt(out.victim_ada.seq));
fs.writeFileSync("/tmp/exitfair-live-join/logs3.json", JSON.stringify(out,null,2));
const c = new ethers.Contract(C, art.abi, provider);
console.log("participants(1)", (await c.participants(1)).toString());
const acl = new ethers.Contract("0x9Adac873Ae2f737AF011f0778305Cff0B220ac36", ["function isAllowed(bytes32,address) view returns (bool)","function isAllowedForDecryption(bytes32) view returns (bool)"], provider);
const acls = {};
for (const [n,j] of Object.entries(st.joins)) {
  const mb = await c.minBucketOf(j.address); const rcl = await c.remainingClaimOf(j.address);
  acls[n] = { hasEverJoined: await c.hasEverJoined(j.address),
    minBucket: [await acl.isAllowed(mb, C), await acl.isAllowed(mb, j.address), await acl.isAllowed(mb, st.joins.victim_ben.address===j.address?st.joins.victim_ada.address:st.joins.victim_ben.address), await acl.isAllowed(mb, "0xf653f189B94F1751C8FcB0BC9a656A32f9557326"), await acl.isAllowedForDecryption(mb)],
    remaining: [await acl.isAllowed(rcl, C), await acl.isAllowed(rcl, j.address), await acl.isAllowed(rcl, "0xf653f189B94F1751C8FcB0BC9a656A32f9557326"), await acl.isAllowedForDecryption(rcl)] };
}
console.log(JSON.stringify(acls));
const bt = [];
for (let b=0;b<=8;b++){ try { const h = await c.bucketTotal(1,b); bt.push([b, await acl.isAllowed(h,C), await acl.isAllowed(h,st.joins.victim_ada.address), await acl.isAllowed(h,"0xf653f189B94F1751C8FcB0BC9a656A32f9557326"), await acl.isAllowedForDecryption(h)]); } catch(e){ bt.push([b,"revert"]); } }
console.log("BT", JSON.stringify(bt));
// live cross-wallet replay: victim_chi (listed, unjoined, valid proof) replays victim_dee's handle+proof
const chi = st.merkle.leaves.victim_chi;
const dee = st.joins.victim_dee;
const tx = await provider.send("eth_getTransactionByHash", [dee.tx]);
const dec = c.interface.decodeFunctionData("join", tx.input);
try { await provider.call({ from: chi.address, to: C, data: c.interface.encodeFunctionData("join", [chi.claimSize, chi.proof, dec[2], dec[3]]) }); console.log("REPLAY: did NOT revert"); }
catch (e) { console.log("REPLAY reverted:", (e.shortMessage||e.message).slice(0,200), e.data||""); }
// control: chi with valid proof but garbage? skip
process.exit(0);
