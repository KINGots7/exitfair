// ExitFair Step 2 - end-to-end live run on BSC Testnet (97). Exits non-zero unless every expected result matches.
//
// Refuses to do anything unless LIVE_CONFIRM=1 is set. Resumable: progress is kept in STATE_FILE.
//
// What it does:
//   1. deploy ExitFair(fund, cUSDCMock) - or reuse EXITFAIR_ADDRESS
//   2. fund: mint USDCMock (if short) and approve ExitFair for both rounds' budgets
//   3. top up each victim wallet with a little tBNB from the fund wallet if low
//   4. Round 1: openRound(5-leaf Merkle root, cap 8, deadline, ADDED_BUDGET > 0)
//      5 victims join with encrypted minimums: Ada 2, Ben 4, Chi 8, Dee encrypted 0 (never exit), Eli 6
//      closeRound -> public decryption of the winner (@zama-fhe/sdk, with proof) -> finalizePrice
//      settleBatch(10) after checking cUSDC.paused() / isBlocked(ExitFair) / isBlocked(victim)
//      rebuildBatch(8) until the next round's totals cover every participant
//   5. Round 2: openRound(same root, cap 8, deadline, ADDED_BUDGET_R2) -> close -> finalize -> settleBatch(10)
//      Ada (a Round 1 exiter) receives an encrypted 0: Ada user-decrypts her lastPayout to show 0
//   6. side-by-side receipt-log comparison (per-contract counts + topic0 sequence) of an exiter vs a holder
//      inside each settle receipt, sliced at ParticipantSettled boundaries
//   7. writes reports/bsc-testnet-step2.json and reports/bsc-testnet-step2.md
//
// Default scenario (ADDED_BUDGET=700 USDC, ADDED_BUDGET_R2=300 USDC) mirrors the Foundry tests:
//   Round 1 price b4 (20c): Ada 400 USDC, Ben 200 USDC, Chi/Dee/Eli 0, leftover 100.
//   Round 2 price b7 (35c): Eli 350 USDC, Ada/Ben (past exiters) encrypted 0, leftover 50.
//
// Keys (never hard-coded, never written by this script):
//   FUND_PRIVATE_KEY                 fund/deployer key, OR
//   WALLET_DIR + deployer.json       existing ignored wallet file ({data:[{private_key}]}, as in setup.mjs)
//   VICTIM_PRIVATE_KEYS              5 comma-separated keys in order ada,ben,chi,dee,eli, OR
//   WALLET_DIR/victim_<name>.json    existing ignored wallet files ({address, private_key}) for
//                                    victim_ada, victim_ben, victim_chi, victim_dee, victim_eli
// Other env (all optional):
//   RPC_URL (default https://bsc-testnet-rpc.publicnode.com), EXITFAIR_ADDRESS, ADDED_BUDGET, ADDED_BUDGET_R2
//   (USDC base units, 6 decimals; ADDED_BUDGET must be > 0), JOIN_WINDOW_SECONDS (default 900),
//   SETTLE_BATCH (default 10), REBUILD_BATCH (default 8), GAS_PRICE_GWEI (default 1),
//   VICTIM_MIN_BNB (default 0.01), VICTIM_TOPUP_BNB (default 0.02), STATE_FILE, REPO_DIR.
//
// Run from a directory where `ethers` and `@zama-fhe/sdk` resolve (e.g. copy into /tmp/exitfair-live-join),
// after `forge build` (reads REPO_DIR/out/ExitFair.sol/ExitFair.json):
//   LIVE_CONFIRM=1 WALLET_DIR=/path/to/ignored/wallets node live-step2.mjs

if (process.env.LIVE_CONFIRM !== "1") {
  console.error("Refusing to run: this script sends real transactions to BSC Testnet. Set LIVE_CONFIRM=1 to proceed.");
  process.exit(1);
}

const fs = await import("node:fs");
const path = await import("node:path");
const { fileURLToPath } = await import("node:url");
const { ethers } = await import("ethers");
const { ZamaSDK } = await import("@zama-fhe/sdk");
const { node } = await import("@zama-fhe/sdk/node");
const { createConfig } = await import("@zama-fhe/sdk/ethers");
const { bscTestnet } = await import("@zama-fhe/sdk/chains");

// ------------------------------------------------------------------------------------------------
// Config
// ------------------------------------------------------------------------------------------------

const env = (k, d) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]);
const RPC = env("RPC_URL", "https://bsc-testnet-rpc.publicnode.com");
const provider = new ethers.JsonRpcProvider(RPC, 97);
const GP = ethers.parseUnits(env("GAS_PRICE_GWEI", "1"), "gwei");
const TX = { gasPrice: GP, type: 0 };

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoGuess = path.resolve(scriptDir, "../..");
const REPO = env("REPO_DIR", fs.existsSync(path.join(repoGuess, "foundry.toml")) ? repoGuess : "/workspace/exitfair");
const ART = path.join(REPO, "out/ExitFair.sol/ExitFair.json");
const REPORT_JSON = path.join(REPO, "reports/bsc-testnet-step2.json");
const REPORT_MD = path.join(REPO, "reports/bsc-testnet-step2.md");
const STATE = env("STATE_FILE", "/tmp/exitfair-live-step2/state.json");

const CUSDC = "0xbD875FBC6048461f703691793049Da082CeF9e78"; // cUSDCMock proxy
const USDC = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC"; // USDCMock
const ACL = "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36";
const EXECUTOR = "0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08";
const INPUT_VERIFIER = "0xDd378841F0125656b97818d9d371e1027Df4c424";

const ADDED_BUDGET = BigInt(env("ADDED_BUDGET", "700000000"));
const ADDED_BUDGET_R2 = BigInt(env("ADDED_BUDGET_R2", "300000000"));
const JOIN_WINDOW = BigInt(env("JOIN_WINDOW_SECONDS", "900"));
const JOIN_WINDOW_R2 = BigInt(env("JOIN_WINDOW_R2_SECONDS", "120")); // Round 2 has no new joins
const SETTLE_BATCH = BigInt(env("SETTLE_BATCH", "10"));
const REBUILD_BATCH = BigInt(env("REBUILD_BATCH", "8"));
const VICTIM_MIN_BNB = ethers.parseEther(env("VICTIM_MIN_BNB", "0.01"));
const VICTIM_TOPUP_BNB = ethers.parseEther(env("VICTIM_TOPUP_BNB", "0.02"));
const PRICE_CAP = 8;
if (ADDED_BUDGET <= 0n) throw new Error("ADDED_BUDGET must be > 0 (a real Round 1 budget)");
if (ADDED_BUDGET_R2 < 0n) throw new Error("ADDED_BUDGET_R2 must be >= 0");

// Victims in participant (join) order. bucket 0 = encrypted 0 -> sanitised to 255 (never exit).
const VICTIMS = [
  { name: "victim_ada", claim: 20_000_000n, bucket: 2n },
  { name: "victim_ben", claim: 10_000_000n, bucket: 4n },
  { name: "victim_chi", claim: 30_000_000n, bucket: 8n },
  { name: "victim_dee", claim: 20_000_000n, bucket: 0n },
  { name: "victim_eli", claim: 10_000_000n, bucket: 6n },
];

// ------------------------------------------------------------------------------------------------
// Keys (read-only)
// ------------------------------------------------------------------------------------------------

const WALLET_DIR = env("WALLET_DIR", "");
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const hex0x = (k) => (k.startsWith("0x") ? k : "0x" + k);

function fundKey() {
  if (process.env.FUND_PRIVATE_KEY) return hex0x(process.env.FUND_PRIVATE_KEY.trim());
  if (!WALLET_DIR) throw new Error("Set FUND_PRIVATE_KEY or WALLET_DIR (containing deployer.json)");
  return hex0x(readJson(path.join(WALLET_DIR, "deployer.json")).data[0].private_key);
}

function victimKeys() {
  if (process.env.VICTIM_PRIVATE_KEYS) {
    const ks = process.env.VICTIM_PRIVATE_KEYS.split(",").map((s) => hex0x(s.trim()));
    if (ks.length !== VICTIMS.length) throw new Error(`VICTIM_PRIVATE_KEYS needs ${VICTIMS.length} keys`);
    return ks;
  }
  if (!WALLET_DIR) throw new Error("Set VICTIM_PRIVATE_KEYS or WALLET_DIR (containing victim_*.json)");
  return VICTIMS.map((v) => {
    const f = path.join(WALLET_DIR, v.name + ".json");
    if (!fs.existsSync(f)) throw new Error(`missing ${f} (create it yourself; this script never writes keys)`);
    return hex0x(readJson(f).private_key);
  });
}

const fund = new ethers.Wallet(fundKey(), provider);
const vKeys = victimKeys();
for (let i = 0; i < VICTIMS.length; ++i) {
  VICTIMS[i].wallet = new ethers.Wallet(vKeys[i], provider);
  VICTIMS[i].address = VICTIMS[i].wallet.address;
}
if (new Set(VICTIMS.map((v) => v.address.toLowerCase())).size !== VICTIMS.length) {
  throw new Error("victim wallets must be 5 distinct addresses");
}

// ------------------------------------------------------------------------------------------------
// State / helpers
// ------------------------------------------------------------------------------------------------

fs.mkdirSync(path.dirname(STATE), { recursive: true });
const st = fs.existsSync(STATE) ? readJson(STATE) : {};
const save = () =>
  fs.writeFileSync(STATE, JSON.stringify(st, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const art = readJson(ART);
const abi = art.abi;
const usdcAbi = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function mint(address,uint256)",
];
const controlsAbi = [
  "function paused() view returns (bool)",
  "function isBlocked(address) view returns (bool)",
  "function observerCount() view returns (uint256)",
  "function observers() view returns (address[])",
  "function rate() view returns (uint256)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
];
const cusdcCtl = new ethers.Contract(CUSDC, controlsAbi, provider);
const usdc = new ethers.Contract(USDC, usdcAbi, fund);

async function send(label, fn, est) {
  const opts = { ...TX };
  let tx;
  let rc;
  try {
    if (est) opts.gasLimit = ((await est()) * 13n) / 10n;
    tx = await fn(opts);
    rc = await tx.wait();
  } catch (e) {
    st.failedAttempts = st.failedAttempts || [];
    st.failedAttempts.push({ label, at: new Date().toISOString(), tx: tx?.hash || e.receipt?.hash || null, error: String(e.shortMessage || e.message).slice(0, 500) });
    save();
    throw e;
  }
  if (rc.status !== 1) {
    st.failedAttempts = st.failedAttempts || [];
    st.failedAttempts.push({ label, at: new Date().toISOString(), tx: tx.hash, error: "status 0", gasUsed: rc.gasUsed.toString() });
    save();
    throw new Error(`${label} reverted: ${tx.hash}`);
  }
  log(label, tx.hash, "gas", rc.gasUsed.toString());
  return { tx: tx.hash, block: rc.blockNumber, gasUsed: rc.gasUsed.toString() };
}

function sdkFor(wallet) {
  const chain = { ...bscTestnet, network: RPC };
  const config = createConfig({ chains: [chain], signer: wallet, relayers: { [chain.id]: node({ timeout: 300000 }) } });
  return new ZamaSDK(config);
}

// OpenZeppelin-compatible Merkle tree (sorted pair hash, double-hashed leaves, odd last node promoted) -
// identical to test/ExitFairBase.t.sol TestMerkle.
const coder = ethers.AbiCoder.defaultAbiCoder();
const leafOf = (a, c) => ethers.keccak256(ethers.keccak256(coder.encode(["address", "uint64"], [a, c])));
const hashPair = (a, b) => ethers.keccak256(ethers.concat(BigInt(a) < BigInt(b) ? [a, b] : [b, a]));
const nextLayer = (l) => {
  const n = [];
  for (let i = 0; i < l.length; i += 2) n.push(i + 1 < l.length ? hashPair(l[i], l[i + 1]) : l[i]);
  return n;
};
function merkle(leaves) {
  const proofs = leaves.map(() => []);
  const idx = leaves.map((_, i) => i);
  let layer = leaves;
  while (layer.length > 1) {
    for (let k = 0; k < leaves.length; ++k) {
      const sib = idx[k] ^ 1;
      if (sib < layer.length) proofs[k].push(layer[sib]);
      idx[k] = Math.floor(idx[k] / 2);
    }
    layer = nextLayer(layer);
  }
  return { root: layer[0], proofs };
}
const verify = (proof, root, leaf) => proof.reduce((h, p) => hashPair(h, p), leaf) === root;

async function waitUntil(ts) {
  for (;;) {
    const b = await provider.getBlock("latest");
    if (BigInt(b.timestamp) >= ts) return;
    const left = Number(ts - BigInt(b.timestamp));
    log(`waiting for deadline: ${left}s left`);
    await sleep(Math.min(Math.max(left, 3), 60) * 1000);
  }
}

// ------------------------------------------------------------------------------------------------
// 1. Deploy (or reuse)
// ------------------------------------------------------------------------------------------------

log("fund", fund.address, "tBNB", ethers.formatEther(await provider.getBalance(fund.address)));
if (process.env.EXITFAIR_ADDRESS) st.contract = ethers.getAddress(process.env.EXITFAIR_ADDRESS);
if (!st.contract) {
  const f = new ethers.ContractFactory(abi, art.bytecode.object, fund);
  const c = await f.deploy(fund.address, CUSDC, TX);
  const rc = await c.deploymentTransaction().wait();
  st.contract = await c.getAddress();
  st.deploy = { tx: rc.hash, block: rc.blockNumber, gasUsed: rc.gasUsed.toString() };
  save();
  log("DEPLOYED", st.contract);
}
const C = st.contract;
const ef = new ethers.Contract(C, abi, fund);
if ((await ef.fund()).toLowerCase() !== fund.address.toLowerCase()) throw new Error("fund wallet is not ExitFair.fund()");

const LABELS = {
  [C.toLowerCase()]: "ExitFair",
  [CUSDC.toLowerCase()]: "cUSDC",
  [USDC.toLowerCase()]: "USDC",
  [EXECUTOR.toLowerCase()]: "FHEVMExecutor",
  [ACL.toLowerCase()]: "ACL",
  [INPUT_VERIFIER.toLowerCase()]: "InputVerifier",
};
const label = (a) => LABELS[a.toLowerCase()] || a;

// ------------------------------------------------------------------------------------------------
// 2. Fund USDC + approve; 3. top up victims' tBNB
// ------------------------------------------------------------------------------------------------

const needUsdc = ADDED_BUDGET + ADDED_BUDGET_R2;
const bal = await usdc.balanceOf(fund.address);
if (bal < needUsdc) {
  st.mint = await send("USDC.mint", (o) => usdc.mint(fund.address, needUsdc - bal, o));
  save();
}
if ((await usdc.allowance(fund.address, C)) < needUsdc) {
  st.approve = await send("USDC.approve", (o) => usdc.approve(C, needUsdc, o));
  save();
}

st.topups = st.topups || {};
for (const v of VICTIMS) {
  const b = await provider.getBalance(v.address);
  if (b >= VICTIM_MIN_BNB) continue;
  const r = await send(`tBNB top-up ${v.name}`, (o) => fund.sendTransaction({ to: v.address, value: VICTIM_TOPUP_BNB, ...o }));
  st.topups[v.name] = { ...r, before: ethers.formatEther(b), amount: ethers.formatEther(VICTIM_TOPUP_BNB) };
  save();
}

// ------------------------------------------------------------------------------------------------
// Merkle tree over the 5 victims
// ------------------------------------------------------------------------------------------------

const leaves = VICTIMS.map((v) => leafOf(v.address, v.claim));
const tree = merkle(leaves);
VICTIMS.forEach((v, i) => {
  v.proof = tree.proofs[i];
  if (!verify(v.proof, tree.root, leaves[i])) throw new Error("local Merkle proof check failed for " + v.name);
});
if (tree.proofs.filter((p) => p.length >= 2).length < 2) throw new Error("expected 2+ multi-sibling proofs");
st.merkle = {
  root: tree.root,
  leaves: Object.fromEntries(
    VICTIMS.map((v, i) => [v.name, { address: v.address, claimSize: v.claim.toString(), leaf: leaves[i], proof: v.proof }]),
  ),
};
save();

// ------------------------------------------------------------------------------------------------
// Round helpers
// ------------------------------------------------------------------------------------------------

const STATES = ["None", "Open", "Closed", "Settling", "Settled", "Cancelled"];
const roundState = async (r) => STATES[Number(await ef.roundState(r))];

async function openRound(key, budget, window = JOIN_WINDOW) {
  if (st[key]?.open) return;
  const blk = await provider.getBlock("latest");
  const deadline = BigInt(blk.timestamp) + window;
  const r = await send(
    `openRound(${key}, budget ${budget})`,
    (o) => ef.openRound(tree.root, PRICE_CAP, deadline, budget, o),
    () => ef.openRound.estimateGas(tree.root, PRICE_CAP, deadline, budget),
  );
  st[key] = { ...(st[key] || {}), roundId: (await ef.currentRoundId()).toString(), open: { ...r, deadline: deadline.toString(), addedBudget: budget.toString() } };
  save();
}

async function closeAndFinalize(key) {
  const R = st[key];
  const rid = BigInt(R.roundId);
  await waitUntil(BigInt(R.open.deadline));
  if (!R.close) {
    R.close = await send(`closeRound(${key})`, (o) => ef.closeRound(o), () => ef.closeRound.estimateGas());
    save();
  }
  if ((await roundState(rid)) === "Cancelled") throw new Error(`${key} was cancelled (< 5 participants)`);
  if (!R.finalize) {
    const winnerHandle = (await ef.getRound(rid)).winnerHandle;
    const sdk = sdkFor(fund);
    const t0 = Date.now();
    const { clearValues, decryptionProof, abiEncodedClearValues } = await sdk.decryption.decryptPublicValues([winnerHandle]);
    const winner = BigInt(clearValues[winnerHandle] ?? Object.values(clearValues)[0]);
    const decMs = Date.now() - t0;
    const r = await send(
      `finalizePrice(${key}, ${winner})`,
      (o) => ef.finalizePrice(winner, decryptionProof, o),
      () => ef.finalizePrice.estimateGas(winner, decryptionProof),
    );
    R.finalize = { ...r, winnerHandle, winner: winner.toString(), abiEncodedClearValues, decryptionProof, publicDecryptMs: decMs };
    save();
  }
  log(`${key}: Round price bucket ${R.finalize.winner} (${Number(R.finalize.winner) * 5}c). Sales volume is private.`);
}

async function tokenState(when) {
  const out = { when, at: new Date().toISOString(), block: await provider.getBlockNumber() };
  out.observerCount = (await cusdcCtl.observerCount()).toString();
  try { out.observers = [...(await cusdcCtl.observers())]; } catch (e) { out.observers = "call failed: " + (e.shortMessage || e.message); }
  out.paused = await cusdcCtl.paused();
  out.rate = (await cusdcCtl.rate()).toString();
  out.isBlocked = { ExitFair: await cusdcCtl.isBlocked(C) };
  for (const v of VICTIMS) out.isBlocked[v.name] = await cusdcCtl.isBlocked(v.address);
  log("token state", when, JSON.stringify(out));
  return out;
}

async function preSettleChecks() {
  const paused = await cusdcCtl.paused();
  const efBlocked = await cusdcCtl.isBlocked(C);
  const victimsBlocked = {};
  for (const v of VICTIMS) victimsBlocked[v.name] = await cusdcCtl.isBlocked(v.address);
  const res = { paused, exitFairBlocked: efBlocked, victimsBlocked };
  log("pre-settle token controls", JSON.stringify(res));
  if (paused) throw new Error("cUSDC is paused: settleBatch would revert with TokenPaused. Retry later.");
  if (efBlocked) throw new Error("ExitFair is blocked on cUSDC: settleBatch would revert with ContractBlocked.");
  return res;
}

async function settleAll(key) {
  const R = st[key];
  const rid = BigInt(R.roundId);
  R.settle = R.settle || [];
  while ((await roundState(rid)) === "Settling") {
    const checks = await preSettleChecks();
    const r = await send(`settleBatch(${SETTLE_BATCH}) ${key}`, (o) => ef.settleBatch(SETTLE_BATCH, o), () =>
      ef.settleBatch.estimateGas(SETTLE_BATCH),
    );
    R.settle.push({ ...r, checks });
    save();
  }
}

async function rebuildAll(key) {
  const R = st[key];
  const rid = BigInt(R.roundId);
  R.rebuild = R.rebuild || [];
  const total = await ef.participantCount();
  while ((await ef.getRound(rid)).rebuildCursor < total) {
    const r = await send(`rebuildBatch(${REBUILD_BATCH}) ${key}`, (o) => ef.rebuildBatch(REBUILD_BATCH, o), () =>
      ef.rebuildBatch.estimateGas(REBUILD_BATCH),
    );
    R.rebuild.push(r);
    save();
  }
}

// Slices every settle receipt of a round into per-participant segments ending at ParticipantSettled.
const T_SETTLED = ef.interface.getEvent("ParticipantSettled").topicHash;
async function settleSegments(key) {
  const segs = {};
  for (const s of st[key].settle) {
    const rc = await provider.send("eth_getTransactionReceipt", [s.tx]);
    let cur = [];
    let first = true;
    for (const l of rc.logs) {
      cur.push(l);
      if (l.address.toLowerCase() === C.toLowerCase() && l.topics[0] === T_SETTLED) {
        const victim = ethers.getAddress("0x" + l.topics[2].slice(26));
        const name = VICTIMS.find((v) => v.address === victim)?.name || victim;
        const counts = {};
        const seq = [];
        for (const x of cur) {
          const n = label(x.address);
          counts[n] = (counts[n] || 0) + 1;
          seq.push(n + ":" + x.topics[0]);
        }
        segs[name] = { tx: s.tx, firstInTx: first, total: cur.length, counts, seq };
        cur = [];
        first = false;
      }
    }
  }
  return segs;
}

function compare(segs, a, b) {
  const A = segs[a];
  const B = segs[b];
  if (!A || !B) return { a, b, error: "segment missing" };
  // The first segment of a tx also carries the batch's shared FHE.asEuint64(0) prefix; compare its tail.
  const sa = A.firstInTx && !B.firstInTx ? A.seq.slice(A.seq.length - B.seq.length) : A.seq;
  const sb = B.firstInTx && !A.firstInTx ? B.seq.slice(B.seq.length - A.seq.length) : B.seq;
  const cnt = (seq) => seq.reduce((m, x) => ((m[x.split(":")[0]] = (m[x.split(":")[0]] || 0) + 1), m), {});
  const ca = cnt(sa);
  const cb = cnt(sb);
  return {
    a,
    b,
    comparedLogsA: sa.length,
    comparedLogsB: sb.length,
    comparedCountsA: ca,
    comparedCountsB: cb,
    identicalCounts: sa.length === sb.length && JSON.stringify(ca) === JSON.stringify(cb),
    countsA: A.counts,
    countsB: B.counts,
    totalA: A.total,
    totalB: B.total,
    identicalTopic0Sequence: sa.length === sb.length && sa.every((x, i) => x === sb[i]),
  };
}

async function userDecrypt(v, handle, contractAddress = C) {
  if (BigInt(handle) === 0n) return "unset";
  const sdk = sdkFor(v.wallet);
  for (let attempt = 1; ; ++attempt) {
    try {
      const out = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]);
      return BigInt(out[handle] ?? Object.values(out)[0]).toString();
    } catch (e) {
      if (attempt >= 4) throw e;
      log("user decrypt retry", v.name, attempt, e.shortMessage || e.message);
      await sleep(10000 * attempt);
    }
  }
}

// Victim-decrypted cUSDC balance (an unset balance handle means 0).
async function cusdcBalances() {
  const out = {};
  for (const v of VICTIMS) {
    const h = await cusdcCtl.confidentialBalanceOf(v.address);
    out[v.name] = BigInt(h) === 0n ? "0" : await userDecrypt(v, h, CUSDC);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// 4. Round 1
// ------------------------------------------------------------------------------------------------

st.tokenStateStart = st.tokenStateStart || (await tokenState("after deploy, before Round 1"));
save();
await openRound("round1", ADDED_BUDGET);
st.joins = st.joins || {};
for (const v of VICTIMS) {
  if (st.joins[v.name]) continue;
  if (await ef.hasEverJoined(v.address)) throw new Error(`${v.name} already joined this ExitFair (state lost?)`);
  const sdk = sdkFor(v.wallet);
  const t0 = Date.now();
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [{ value: v.bucket, type: "euint8" }],
    contractAddress: C,
    userAddress: v.address,
  });
  const handle = ethers.hexlify(encryptedValues[0]);
  const proofHex = ethers.hexlify(inputProof);
  const encMs = Date.now() - t0;
  const c = new ethers.Contract(C, abi, v.wallet);
  const r = await send(
    `join ${v.name} (bucket ${v.bucket})`,
    (o) => c.join(v.claim, v.proof, handle, proofHex, o),
    () => c.join.estimateGas(v.claim, v.proof, handle, proofHex),
  );
  st.joins[v.name] = { ...r, address: v.address, handle, encMs, proofSiblings: v.proof.length, bucket: v.bucket.toString() };
  save();
}
await closeAndFinalize("round1");
if (!st.round1.balancesBefore) {
  st.round1.balancesBefore = await cusdcBalances();
  save();
}
await settleAll("round1");
if (!st.round1.balancesAfter) {
  st.round1.balancesAfter = await cusdcBalances();
  save();
}
st.round1.lastPayout = {};
for (const v of VICTIMS) st.round1.lastPayout[v.name] = await userDecrypt(v, await ef.lastPayoutOf(v.address));
save();
await rebuildAll("round1");

// ------------------------------------------------------------------------------------------------
// 5. Round 2
// ------------------------------------------------------------------------------------------------

await openRound("round2", ADDED_BUDGET_R2, JOIN_WINDOW_R2);
await closeAndFinalize("round2");
if (!st.round2.balancesBefore) {
  st.round2.balancesBefore = st.round1.balancesAfter;
  save();
}
await settleAll("round2");
if (!st.round2.balancesAfter) {
  st.round2.balancesAfter = await cusdcBalances();
  save();
}
st.round2.lastPayout = {};
for (const v of VICTIMS) st.round2.lastPayout[v.name] = await userDecrypt(v, await ef.lastPayoutOf(v.address));
st.round2.remainingClaim = {};
for (const v of VICTIMS) st.round2.remainingClaim[v.name] = await userDecrypt(v, await ef.remainingClaimOf(v.address));
save();
const adaR2 = st.round2.lastPayout.victim_ada;
log(`Ada (Round 1 exiter) Round 2 lastPayout user-decrypted = ${adaR2} (expected 0)`);

// ------------------------------------------------------------------------------------------------
// 6. Log comparison
// ------------------------------------------------------------------------------------------------

const seg1 = await settleSegments("round1");
const seg2 = await settleSegments("round2");
// Round 1 (default scenario): Ben exits, Chi holds, Dee never exits. Round 2: Eli exits, Ben past exiter, Chi holds.
st.logCompare = {
  round1: [compare(seg1, "victim_ben", "victim_chi"), compare(seg1, "victim_ben", "victim_dee"), compare(seg1, "victim_ada", "victim_chi")],
  round2: [compare(seg2, "victim_eli", "victim_chi"), compare(seg2, "victim_ben", "victim_chi"), compare(seg2, "victim_ada", "victim_eli")],
};
st.segments = { round1: seg1, round2: seg2 };
save();

// ------------------------------------------------------------------------------------------------
// 6b. Final token state + hard assertions (script exits non-zero unless EVERY check passes)
// ------------------------------------------------------------------------------------------------

st.tokenStateEnd = await tokenState("after Round 2 settle");
save();

const EXPECT = {
  round1: { bucket: "4", payout: { victim_ada: "400000000", victim_ben: "200000000", victim_chi: "0", victim_dee: "0", victim_eli: "0" } },
  round2: { bucket: "7", payout: { victim_ada: "0", victim_ben: "0", victim_chi: "0", victim_dee: "0", victim_eli: "350000000" } },
  remainingClaim: { victim_ada: "0", victim_ben: "0", victim_chi: "30000000", victim_dee: "20000000", victim_eli: "0" },
};
const assertions = [];
const check = (name, actual, expected) => {
  const pass = String(actual) === String(expected);
  assertions.push({ name, expected: String(expected), actual: String(actual), pass });
};
for (const key of ["round1", "round2"]) {
  const rid = BigInt(st[key].roundId);
  check(`${key} finalizePrice clear winner`, st[key].finalize.winner, EXPECT[key].bucket);
  check(`${key} on-chain winningBucket`, (await ef.winningBucket(rid)).toString(), EXPECT[key].bucket);
  check(`${key} roundState`, await roundState(rid), "Settled");
  for (const v of VICTIMS) {
    check(`${key} lastPayout ${v.name}`, st[key].lastPayout[v.name], EXPECT[key].payout[v.name]);
    const before = BigInt(st[key].balancesBefore[v.name]);
    const after = BigInt(st[key].balancesAfter[v.name]);
    check(`${key} cUSDC balance delta ${v.name}`, (after - before).toString(), EXPECT[key].payout[v.name]);
  }
}
for (const v of VICTIMS) check(`final remainingClaim ${v.name}`, st.round2.remainingClaim[v.name], EXPECT.remainingClaim[v.name]);
for (const [rk, list] of Object.entries(st.logCompare)) {
  for (const c of list) {
    check(`${rk} logs ${c.a} vs ${c.b}: identical topic0 sequence`, c.identicalTopic0Sequence, true);
    check(`${rk} logs ${c.a} vs ${c.b}: identical log counts per contract`, c.identicalCounts, true);
  }
}
for (const [when, ts] of [["start", st.tokenStateStart], ["end", st.tokenStateEnd]]) {
  check(`token ${when}: paused`, ts.paused, false);
  for (const [k, b] of Object.entries(ts.isBlocked)) check(`token ${when}: isBlocked(${k})`, b, false);
}
const failed = assertions.filter((x) => !x.pass);
st.assertions = { total: assertions.length, failed: failed.length, list: assertions };
save();
for (const x of assertions) log(x.pass ? "PASS" : "FAIL", x.name, "expected", x.expected, "actual", x.actual);

// ------------------------------------------------------------------------------------------------
// 7. Reports
// ------------------------------------------------------------------------------------------------

const report = {
  chainId: 97,
  rpc: RPC,
  generatedAt: new Date().toISOString(),
  exitFair: C,
  cUSDC: CUSDC,
  usdc: USDC,
  fund: fund.address,
  deploy: st.deploy,
  merkle: st.merkle,
  topups: st.topups,
  joins: st.joins,
  round1: st.round1,
  round2: st.round2,
  logCompare: st.logCompare,
  segments: st.segments,
  tokenStateStart: st.tokenStateStart,
  tokenStateEnd: st.tokenStateEnd,
  failedAttempts: st.failedAttempts || [],
  assertions: st.assertions,
};
fs.writeFileSync(REPORT_JSON, JSON.stringify(report, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

const md = [];
md.push("# ExitFair Step 2 - BSC Testnet (97) live run", "");
md.push(`Generated ${report.generatedAt} by \`scripts/live-join/live-step2.mjs\`. Raw data: \`reports/bsc-testnet-step2.json\`.`, "");
md.push(`- ExitFair: \`${C}\`${st.deploy ? ` (deploy tx \`${st.deploy.tx}\`)` : " (reused)"}`);
md.push(`- cUSDCMock: \`${CUSDC}\`, USDCMock: \`${USDC}\`, fund: \`${fund.address}\``);
md.push(`- Merkle root (5 leaves): \`${tree.root}\``, "");
md.push("## Joins", "", "| victim | address | min bucket | proof siblings | tx | gas |", "|---|---|---|---|---|---|");
for (const v of VICTIMS) {
  const j = st.joins[v.name];
  md.push(`| ${v.name} | \`${v.address}\` | ${v.bucket === 0n ? "encrypted 0 (never exit)" : v.bucket} | ${j.proofSiblings} | \`${j.tx}\` | ${j.gasUsed} |`);
}
for (const key of ["round1", "round2"]) {
  const R = st[key];
  md.push("", `## ${key === "round1" ? "Round 1" : "Round 2"} (round id ${R.roundId})`, "");
  md.push(`- openRound: added budget ${R.open.addedBudget} USDC base units, tx \`${R.open.tx}\``);
  md.push(`- closeRound tx \`${R.close.tx}\`; finalizePrice tx \`${R.finalize.tx}\` (public decrypt ${R.finalize.publicDecryptMs} ms)`);
  md.push(`- **Round price: ${Number(R.finalize.winner) * 5}c. Sales volume is private.**`);
  for (const s of R.settle) md.push(`- settleBatch(${SETTLE_BATCH}) tx \`${s.tx}\` gas ${s.gasUsed}; token controls ${JSON.stringify(s.checks)}`);
  for (const s of R.rebuild || []) md.push(`- rebuildBatch(${REBUILD_BATCH}) tx \`${s.tx}\` gas ${s.gasUsed}`);
  md.push("", "| victim | lastPayout (user-decrypted by the victim) |", "|---|---|");
  for (const v of VICTIMS) md.push(`| ${v.name} | ${R.lastPayout[v.name]} |`);
}
md.push("", `Ada exited in Round 1 and received an encrypted 0 in Round 2: lastPayout decrypts to **${adaR2}**.`, "");
md.push("## Settle receipt logs: exiter vs holder", "");
md.push("Each settle receipt is sliced at `ParticipantSettled` boundaries (the first segment of a tx also contains the batch's shared encrypted-zero prefix, so its tail is compared).", "");
md.push("| round | A | B | logs A | logs B | per-contract counts A | per-contract counts B | identical topic0 sequence |", "|---|---|---|---|---|---|---|---|");
for (const [rk, list] of Object.entries(st.logCompare)) {
  for (const c of list) {
    md.push(`| ${rk} | ${c.a} | ${c.b} | ${c.totalA} | ${c.totalB} | \`${JSON.stringify(c.countsA)}\` | \`${JSON.stringify(c.countsB)}\` | ${c.identicalTopic0Sequence} |`);
  }
}
md.push("", "## Live cUSDCMock token state", "", "| when | block | observerCount | observers | paused | rate | " + ["ExitFair", ...VICTIMS.map((v) => v.name)].map((n) => `isBlocked(${n})`).join(" | ") + " |");
md.push("|" + "---|".repeat(6 + 1 + VICTIMS.length));
for (const ts of [st.tokenStateStart, st.tokenStateEnd]) {
  md.push(`| ${ts.when} | ${ts.block} | ${ts.observerCount} | ${JSON.stringify(ts.observers)} | ${ts.paused} | ${ts.rate} | ` + ["ExitFair", ...VICTIMS.map((v) => v.name)].map((n) => ts.isBlocked[n]).join(" | ") + " |");
}
md.push("", "## cUSDC balance deltas (victim user-decrypted)", "", "| victim | R1 before | R1 after | R1 delta | R2 after | R2 delta |", "|---|---|---|---|---|---|");
for (const v of VICTIMS) {
  const b1 = BigInt(st.round1.balancesBefore[v.name]), a1 = BigInt(st.round1.balancesAfter[v.name]), a2 = BigInt(st.round2.balancesAfter[v.name]);
  md.push(`| ${v.name} | ${b1} | ${a1} | ${a1 - b1} | ${a2} | ${a2 - a1} |`);
}
md.push("", "## Final remainingClaim (victim user-decrypted)", "", "| victim | remainingClaim |", "|---|---|");
for (const v of VICTIMS) md.push(`| ${v.name} | ${st.round2.remainingClaim[v.name]} |`);
md.push("", "## Real gas for every transaction", "", "| step | tx | gas used |", "|---|---|---|");
const gasRows = [];
if (st.deploy) gasRows.push(["deploy ExitFair", st.deploy]);
if (st.mint) gasRows.push(["USDC.mint", st.mint]);
if (st.approve) gasRows.push(["USDC.approve", st.approve]);
for (const [n, t] of Object.entries(st.topups || {})) gasRows.push([`tBNB top-up ${n}`, t]);
gasRows.push(["Round 1 openRound", st.round1.open]);
for (const v of VICTIMS) gasRows.push([`join ${v.name}`, st.joins[v.name]]);
gasRows.push(["Round 1 closeRound", st.round1.close], ["Round 1 finalizePrice", st.round1.finalize]);
st.round1.settle.forEach((t, i) => gasRows.push([`Round 1 settleBatch #${i + 1}`, t]));
(st.round1.rebuild || []).forEach((t, i) => gasRows.push([`Round 1 rebuildBatch #${i + 1}`, t]));
gasRows.push(["Round 2 openRound", st.round2.open], ["Round 2 closeRound", st.round2.close], ["Round 2 finalizePrice", st.round2.finalize]);
st.round2.settle.forEach((t, i) => gasRows.push([`Round 2 settleBatch #${i + 1}`, t]));
for (const [n, t] of gasRows) md.push(`| ${n} | [\`${t.tx.slice(0, 10)}…\`](https://testnet.bscscan.com/tx/${t.tx}) | ${t.gasUsed} |`);
if ((st.failedAttempts || []).length) {
  md.push("", "## Failed attempts (kept, not hidden)", "");
  for (const f of st.failedAttempts) md.push(`- ${f.at} ${f.label}: ${f.error}${f.tx ? ` (tx \`${f.tx}\`)` : ""}`);
}
md.push("", `## Assertions: ${assertions.length - failed.length}/${assertions.length} passed`, "", "| check | expected | actual | result |", "|---|---|---|---|");
for (const x of assertions) md.push(`| ${x.name} | ${x.expected} | ${x.actual} | ${x.pass ? "PASS" : "**FAIL**"} |`);
fs.writeFileSync(REPORT_MD, md.join("\n") + "\n");
log("wrote", REPORT_JSON, REPORT_MD);
if (failed.length) {
  console.error(`ASSERTIONS FAILED: ${failed.length}/${assertions.length}`);
  for (const x of failed) console.error("FAIL", x.name, "expected", x.expected, "actual", x.actual);
  process.exit(1);
}
log(`ALL ${assertions.length} ASSERTIONS PASSED`);
process.exit(0);
