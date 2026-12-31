# Measured cost

Moved from the README; nothing was removed. Real BSC testnet gas from Round 6 is added at the end.

## HCU and forge gas (test stack)

| | HCU total | HCU depth | Gas (forge, cleartext stack) |
|---|---|---|---|
| `join()` (all 8 buckets) | 2,390,096 | 413,000 | see [`reports/gas-report-step2.txt`](../reports/gas-report-step2.txt) |
| `closeRound()` cap 8 | 4,552,288 | 954,000 | |
| `settleBatch(1)` | 1,568,096 | 827,000 | |
| `settleBatch(1)`, blocked victim | 64 | 32 | |
| `settleBatch(5)` | 7,840,352 | 1,695,000 | |
| `settleBatch(10)` (recommended) | 15,680,672 | 2,780,000 | |
| `rebuildBatch(8)` (recommended) | 17,600,032 | 1,409,000 | |

ExitFair runtime size: 20,187 bytes (EIP-170 limit 24,576). Gas comes from fhevm-forge's in-memory cleartext
stack and is indicative only; real BSC Testnet gas will differ. Full outputs are in `reports/`.


## Real gas on BSC testnet

Round 6 (8 participants), read from the receipts in [`reports/docs-round-events.json`](../reports/docs-round-events.json)
and the transactions themselves:

| Step | Transaction | Gas used |
|---|---|---|
| `openRound` (cap 8, $1,200 budget) | [0x7858b925…d817](https://testnet.bscscan.com/tx/0x7858b92559749f3f154f294aec2d65c032cd72dd8a444a47d8d32f713d0bd817) | 498,555 |
| `closeRound` (8 people) | [0x0a74a759…eeef](https://testnet.bscscan.com/tx/0x0a74a7596c3c2ed379c2d22af1ee533eed1f7a9158a6d35893d309308bc3eeef) | 729,158 |
| `finalizePrice` | [0xea806ca9…6ec6](https://testnet.bscscan.com/tx/0xea806ca9493321b1ffd6a3d7d4f5bdc50c948ae5d65cf1327b407f9dd5ce6ec6) | 374,473 |
| `settleBatch` for 8 | [0xeeca709e…5b53](https://testnet.bscscan.com/tx/0xeeca709e2c0eddea758d3bcd89e934414e35a6b68e53a5d876595d035db25b53) | 4,826,148 |
| `rebuildBatch` for 8 | [0x9704048f…676d](https://testnet.bscscan.com/tx/0x9704048f8905a78833b48d9b13062a7b845862b726ec520d799e9d2ec68b676d) | 5,762,331 |

Per-person cost is roughly 603,000 gas to pay out (4,826,148 / 8) and 720,000 gas to prepare the next round
(5,762,331 / 8). `closeRound` does not grow with the number of people: it works on the 8 bucket totals.

A `join()` cost about 1.3M gas on BSC testnet (1,298,694 to 1,320,526 for the five Round 1 joins). Every Round 1 and
Round 2 transaction with its gas is in [`reports/bsc-testnet-step2.md`](../reports/bsc-testnet-step2.md#real-gas-for-every-transaction).
