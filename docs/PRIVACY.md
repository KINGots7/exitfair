# Privacy: who can see what

ExitFair keeps each victim's lowest price, payout and claim left encrypted with Zama FHE on BSC testnet. Some things
are public by design. This page says exactly which. The ACL rules below are enforced and tested
([reports/docs-forge-test.txt](../reports/docs-forge-test.txt), 94 passed); the full table is in
[CONTRACT.md](CONTRACT.md#who-can-see-what).

## What each person can see

| | Outsider | Fund | Victim | Token observer |
|---|---|---|---|---|
| Victim list (Merkle root), who joined, claim sizes | Yes | Yes | Yes | Yes |
| Price cap, deadline, budget added, round price | Yes | Yes | Yes | Yes |
| A victim's lowest price | No | No | Their own only | No |
| A victim's payout and claim left | No | No | Their own only | **Yes**: sees every transfer amount |
| Who exited | No | No | Only whether they did | **Yes**, from the amounts |
| Bucket totals (how much would exit at each price) | No | No | No | No |
| Leftover budget | No | No | No | **Yes**, from ExitFair's token balance |

- **Outsider:** sees only public fields and encrypted handles. The no-wallet demo shows exactly this before it opens
  Cole's payout ([part4.md](part4.md)).
- **Fund:** writes the list and adds budget. It gets no ACL permission on any per-person value, the bucket totals or
  the running budget. It learns the round price like everyone else.
- **Victim:** can decrypt their own minimum, claim left and last payout with an EIP-712 permit from their wallet.
- **Token observer:** the test cUSDC token (ERC7984) can name observers who decrypt every balance and transfer. On
  25 Dec 2026 `observerCount()` was 0 ([reports/live-cusdc-readings.txt](../reports/live-cusdc-readings.txt)). The
  app reads this live on every screen. It can change at any time.

## What small rounds can give away

The round price is public, and so are claim sizes and the budget added. With few people, these can narrow down
choices. Example: if only one person's claim fits the budget at the round price, an outsider can guess they exited.
`closeRound` cancels any round with fewer than 5 participants (`MIN_PARTICIPANTS`), with no FHE work
([CONTRACT.md](CONTRACT.md#functions-step-2-contract)). That helps but does not remove the risk. The count includes
past participants who already fully exited, so a round can reach 5 with fewer active sellers.

The public price is a price only, not a volume. It can be a price at which nobody exited. The app says "Round price: 40c.
Sales volume is private."

## Why failed joins reveal nothing

A join with a minimum of 0 or above 8 does not revert. The contract maps it to 255 ("never exit") inside FHE, with no
branch on the value ([CONTRACT.md](CONTRACT.md#design)). So the transaction looks the same whatever was encrypted. Only
public checks can revert (not on the list, wrong claim, already joined, round not open), and those depend only on
public data.

## Why payouts go to everyone

`settleBatch` sends an encrypted `confidentialTransfer` to every participant, every round. Someone who did not exit,
or already exited earlier, gets an encrypted 0. So the list of transfers is the same whatever people chose. Outsiders
can't tell a payout from a 0. See Round 6, where all 8 participants got a transfer in one transaction:
[0xeeca709e…5b53](https://testnet.bscscan.com/tx/0xeeca709e2c0eddea758d3bcd89e934414e35a6b68e53a5d876595d035db25b53).

One exception: a victim blocked on the token's public denylist is skipped (no transfer, claim kept). Their blocked
status is already public, so the different path shows nothing about their choice.

## Other things that are not hidden

- **Joining is public**: who joined and their claim size.
- **Unwrapping cUSDC to USDC reveals the amount** at that point.
- **The fund controls the list.** A dishonest fund could add fake victims to move the price. Checking the list is
  Planned ([MAINNET.md](MAINNET.md#victim-list-checks-and-disputes-planned)).

## The public demo permit

[`web/public/demo/cole-permit.json`](../web/public/demo/cole-permit.json) is public on purpose, so judges can see a real
decryption without a wallet. It holds only a demo-only ML-KEM transport key pair (not a wallet key) and an EIP-712
decryption permit that Cole's test wallet signed.

- It opens **Cole's ExitFair values only**. It names only ExitFair on chain 97, and the on-chain ACL refuses anyone
  else's values. On production, Drew's payout was refused in 0.32 s ([report](../reports/v0.6.0-prod-live-390.json)).
- It **can't move money**: no transaction, approval or wallet control.
- It **can't be cancelled** early.
- It **ends 1 Mar 2027** (2027-03-01 00:33:51 UTC).
- Because of this, Cole's test wallet must never be used for anything private.

Full facts, the no-private-key proof and the secret scan: [part4.md](part4.md#the-demo-permit-public-on-purpose).
