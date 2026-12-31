# Mainnet readiness

ExitFair runs on BSC testnet only. It is not audited. This page lists what is ready now and what must change before
mainnet. **Everything after "Ready now" is Planned. None of it is built.**

## Ready now (on testnet)

- The full round lifecycle, run 6 times on BSC testnet: six rounds, five different prices
  ([JUDGING.md](JUDGING.md#every-round-on-bsc-testnet)).
- Verified source: [Sourcify, exact match](https://repo.sourcify.dev/97/0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7).
- Batch sizes inside the live HCU limits (20,000,000 total / 5,000,000 depth per tx): `settleBatch(10)` and
  `rebuildBatch(8)` are recommended, 12 and 9 are the max safe sizes ([COSTS.md](COSTS.md),
  [reports/hcu-step2.txt](../reports/hcu-step2.txt)).
- Token pause and denylist handled without losing state ([CONTRACT.md](CONTRACT.md#trust--disclosure)).
- Tests (run 31 Dec 2026 on `551d186` (v0.6.1)): Foundry 94 passed ([report](../reports/v0.6.1-forge-test.txt)),
  Vitest 255 passed ([report](../reports/v0.6.1-vitest.txt)), Playwright 244 passed, 0 failed, 2 skipped
  ([report](../reports/v0.6.1-playwright.txt)).

## Must change first (Planned)

### Leftover budget (Planned)

**Today:** budget that is not spent stays locked in the contract and rolls into later rounds. There is no withdrawal
path ([CONTRACT.md](CONTRACT.md#trust--disclosure), point (c)). On testnet $2,900 was added over 6 rounds
([JUDGING.md](JUDGING.md#every-round-on-bsc-testnet)). Whatever was not paid out is still in ExitFair. That is fine
for test USDC, but a real fund can't lock money forever.

**Planned fix:** let the fund withdraw the leftover only after the project ends: after a final round is settled and no
new round can open. Then no withdrawal can change a running round's price.

**What it would reveal:** the leftover is encrypted today. A withdrawal of plain USDC shows the amount. Total budget
added is public, so the leftover gives away the total paid out across all rounds (added minus leftover). It would
not show who exited or any single payout. With few people, it could still be one more clue. The app would say this before the fund ends the project.

### An independent audit (Planned)

The contract and the app have only my own tests. Before real money, an independent audit of `src/ExitFair.sol`
and its FHE use is needed.

### Fund wallet: multisig (Planned)

**Today:** one key is the fund ([DEPLOY.md](DEPLOY.md#deploy-bsc-testnet), `FUND_ADDRESS` defaults to the deployer).
It publishes the list and opens rounds. **Planned:** make the fund a multisig, so one stolen key can't publish a fake
list or open a round.

### Victim list checks and disputes (Planned)

**Today:** the fund publishes a Merkle root of `(address, claimSize)`. A dishonest fund could add fake victims.
**Planned:**

- Build each list from the hack's public record: the affected addresses and amounts from the exploit transactions,
  or the project's published loss list. Publish the full list and the script that rebuilds the root, so anyone can
  check it before the round opens. (The app already refuses to open a round whose list it does not store with the
  same root: [web/README.md](../web/README.md#fund).)
- A dispute window before joining opens. Anyone can point to a wrong address or claim. A disputed list is fixed and
  republished with a new root before the round opens.

### Automatic round closing and bigger rounds (Planned)

**Today:** anyone must call `closeRound`, `finalizePrice`, `settleBatch` and `rebuildBatch` by hand. Measured on
BSC testnet in Round 6 (8 people) ([COSTS.md](COSTS.md#real-gas-on-bsc-testnet)): open 498,555 gas, close 729,158,
finalize 374,473, `settleBatch` for 8 4,826,148 (about 603,000 per person), `rebuildBatch` for 8 5,762,331 (about
720,000 per person).

**Planned:** a keeper calls these steps after the deadline. More people per round means more batches: payout and
rebuild grow with the number of people, while close and finalize do not. At the max safe batch of 12 for payouts,
100 people need 9 `settleBatch` transactions.

### Legal checks on buying claims (Planned)

Buying recovery claims may be regulated, and depends on where the victims and the fund are. Before mainnet, a lawyer
must check whether claims can be bought this way and what the fund must disclose.
