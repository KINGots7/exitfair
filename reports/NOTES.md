# Step 1 notes

No test had to be weakened or removed: all 8 required checks are possible with fhevm-forge v0.14.1, and all
26 tests pass (`reports/forge-test.txt`).

## How each requirement is checked

| # | Requirement | How |
|---|---|---|
| 1 | Exact bucket totals | `plaintextOf(handle)` reads the cleartext stack with no permission check. That is the contract's own view: the contract is the only ACL holder, and `acl.isAllowed(handle, ExitFair)` is asserted on every read. User-decrypting is impossible by design, because nobody else is allowed. |
| 2 | 0 / 9 / 255 → 255, no bucket change | The totals are snapshotted before and after the join. The stored minimum is user-decrypted by that victim. A fuzz test covers every out-of-range `uint8`. |
| 3 | Duplicate join | `AlreadyJoined(roundId, victim)` |
| 4 | Proof binding | Covered: someone else's proof, the right proof with the wrong claim, a garbage proof, an empty proof, and an outsider. All revert with `InvalidProof`. |
| 5 | ACL privacy | `IACL.isAllowed` / `isAllowedForDecryption` (ACL address from `fhevm.protocol().acl`). The test also expects the framework's exact `CleartextErrorUserNotAuthorizedForDecrypt(handle, user)` and `CleartextErrorHandleNotAllowedForPublicDecryption(handle)` reverts. The decrypt calls are wrapped in external `this.extDecrypt*` helpers so that `vm.expectRevert` targets the decryption itself and not an inner SDK call. |
| 6 | Event leaks nothing | `vm.expectEmit` checks the exact fields. `vm.recordLogs` checks that ExitFair emits exactly one log per join, and that its data is byte-identical for Ada (bucket 2) and Gus (bucket 8), who have the same 20,000,000-unit claim. Logs from the FHEVM executor/ACL are filtered out by emitter. |
| 7 | Deadline / no round | `DeadlinePassed`, `NoOpenRound` |
| 8 | HCU | `resetHCU()` / `lastHCU()`; see `reports/hcu.txt` |

## Caveats
- **Gas numbers** come from the fhevm-forge cleartext stack, so they are indicative only. On BSC Testnet the
  real FHEVMExecutor/ACL charge different gas for the same symbolic ops.
- **Event comparison** checks the ExitFair-emitted log only. The FHEVM executor's own events (handles, op
  types) are protocol-level and the same for every joiner, because every join runs the identical FHE op
  sequence (no branches on encrypted data).
- **Minimums are per victim, not per round.** `minBucket` / `remainingClaim` are keyed by victim, as the
  spec says, so that minimums can be auto-carried later. Re-joining a later round overwrites them. Step 2+
  must decide carry-over semantics.
- **openRound guard.** There is no `closeRound` in Step 1, so `openRound` refuses to start a new round until
  the previous deadline has passed (`RoundStillOpen`).
- **OpenZeppelin confidential-contracts.** It is installed at v0.5.3, the latest stable tag. No tag declares
  @fhevm/solidity 0.14.x (v0.5.3 and v0.6.0-rc.0 pin 0.11.1 as a peer, and master's devDependency is
  ^0.13.3). It requires solc `^0.8.27`, so it cannot compile under this project's 0.8.24. A throwaway probe
  showed that `ERC7984 + ZamaMultiChainConfig` compiles under solc 0.8.27 against @fhevm/solidity 0.14.9
  (compile only, behaviour untested). It is NOT imported in Step 1. Step 2 will need
  `solc_version = "0.8.27"`.

---

# Step 2 notes (full contract + tests, Foundry only)

Everything below ran in Foundry against fhevm-forge's in-memory cleartext stack. Nothing from Step 2 has been
deployed to BSC Testnet. 82 tests pass (`reports/forge-test-step2.txt`). HCU figures are in `reports/hcu-step2.txt`.

## Toolchain
- `solc_version = "0.8.27"` (needed by OpenZeppelin Confidential Contracts v0.5.3); `evm_version = cancun`,
  optimizer still off. ExitFair runtime size is 19,568 bytes (EIP-170 limit 24,576).
- Use the Foundry `forge` (`~/.foundry/bin`). On this machine `~/.local/bin/forge` is an unrelated binary that
  shadows it on `PATH`.

## Design decisions
- **State machine.** `RoundState {None, Open, Closed, Settling, Settled, Cancelled}` per round, with per-round
  `settleCursor` and `rebuildCursor` over the global `participantList`. Round N >= 2 opens only if round N-1 is
  `Cancelled`, or `Settled` with `rebuildCursor == participantList.length` (that is the "next round buckets ready"
  flag; no separate bool is needed because the list cannot grow outside `Open`).
- **Cancelled rounds carry totals forward.** A cancelled round runs no FHE and changes no claim or minimum, so
  `openRound` copies its 8 bucket-total handles into the next round (they are already ACL-allowed to the contract).
  `rebuildBatch` is not allowed after a cancel (`WrongRoundState`). Tested in `test_UnderFive_CancelsThenNextRoundClears`
  (the handles are equal and the next round clears correctly).
- **Winner 0 still requires a rebuild.** After `finalizePrice(0)` the round is `Settled` and follows the same
  rebuild path as any settled round. This keeps the rule uniform.
- **Bucket totals per round:** `mapping(round => euint64[9])`. `rebuildBatch` writes `round+1` (initialised to
  encrypted 0 on its first call). New joiners add into the current round's array.
- **Overflow bounds.** `MAX_TOTAL_CLAIM_UNITS = uint64.max / 40` caps the public sum of claim units ever joined
  (`ClaimCapExceeded` checks only public data). Every bucket total and every `remainingClaim` is at most that cap,
  so `total * 5b` and `claim * cents` (at most 40) never wrap. `totalBudgetAdded <= uint64.max` (`BudgetOverflow`),
  and the encrypted budget never exceeds it.
- **No budget underflow.** For winner w, the sum of owed amounts is `total[w] * cents`, which is `<= budget` by
  construction. Each `sent <= owed`, so `FHE.sub(budget, sent)` cannot underflow.
- **Monotonic cost.** `total[b]` sums over the growing set `{m <= b}` and the price `5b` grows, so the affordable
  buckets form a prefix, and the last `select` that fits is the highest affordable bucket. Caveat (from the frozen
  formula): a bucket with total 0 costs 0 and so "fits". If every willing minimum is above the highest affordable
  bucket, the round clears at a zero-volume price and nobody is paid. True "no clear" (winner 0) happens only when
  even `total[1] * 5 > budget` (see `test_NoClear_BudgetRollsOver`).
- **Budget accounting uses the public `addedBudget`.** The constructor requires `cUSDC.rate() == 1`
  (`UnsupportedToken`) so that the wrapped amount equals `addedBudget`. The `euint64` returned by `wrap` is ignored
  on purpose (lint `unused-return`).
- **Reentrancy.** `openRound` follows checks-effects-interactions: USDC pull and wrap come last. `settleBatch`
  advances the cursor before any `confidentialTransfer`. The cUSDC/USDC addresses are immutable and trusted. The
  remaining forge-lint notes (`reentrancy-events`, `calls-loop`, `reentrancy-no-eth` on `_remainingClaim`) come
  from FHE-executor calls and the trusted-token call inside the settlement loop.
- **`MIN_PARTICIPANTS` counts everyone who ever joined** (`participantList.length`), as specified. That includes
  victims who already fully exited in an earlier round.
- **Events.** `Joined(round, victim, claim)`, plus one `ParticipantSettled(round, victim)` per participant with
  no data. `RoundClosed` carries the winner handle, which is public anyway, so a relayer can find it.

## What is mocked (test-only, under `test/mocks/`)
- `USDCMock`: a 6-decimal ERC20 with public `mint`, standing in for USDCMock 0xF468...24DC.
- `CUSDCMock`: the **unmodified** OZ Confidential Contracts 0.5.3 `ERC7984ERC20Wrapper` (the non-upgradeable
  variant; live is an ERC1967 proxy to the upgradeable one with the same logic), plus `ZamaMultiChainConfig`,
  so `rate() == 1` and `decimals() == 6`. Its only addition is `testOnlyBurn(from, amount)`, used by
  `test_InsufficientBalance_ClaimNotZeroed` to burn 500,000,000 of ExitFair's cUSDC after the price is final.
  ExitFair then holds 200M against a 700M tracked budget. The real OZ `FHESafeMath.tryDecrease` sends an
  encrypted 0 to Ada (owed 400M), whose claim is not zeroed and whose `lastPayout` is 0, and the full 200M to
  Ben (zeroed).
- The FHEVM, KMS and ACL are fhevm-forge's cleartext stack. Public decryption proofs come from
  `decryptPublicWithSignatures` and are verified on-chain by the real `FHE.checkSignatures` path (KMSVerifier).

## Rule -> test mapping
| Rule | Tests |
|---|---|
| 1 one join ever / new root admits only new victims | `test_DuplicateJoin_Reverts`, `test_HasEverJoined_PersistsAcrossRounds`, `test_LateJoinerNewRoot_ExistingUnchanged` |
| 2 participantList / participantCount | `test_BucketTotals_AdaBenChi`, `test_LateJoinerNewRoot_ExistingUnchanged` |
| 3 encrypted min, 0 / >8 -> 255, all 8 buckets, event leaks nothing | `test_Sanitise_*`, `testFuzz_*`, `test_JoinedEvent_*` (full-tx log shape identical for b2 vs b8) |
| 4 openRound checks, wrap, contract-only budget, round gating | `test_OpenRound_Validation`, `_OnlyFund`, `_WhileOpen_Reverts`, `_WrapsBudget`, `_WithoutApproval_Reverts`, `_BudgetOverflow_Reverts`, `test_Round2_RebuildAndHigherPrice`, `test_BatchedSettle_ExactlyOnce` |
| 4 cancelled-round carry-forward | `test_UnderFive_CancelsThenNextRoundClears` |
| 5 closeRound: < 5 cancels with no FHE (HCU == 0); winner only public; cap respected | `test_UnderFive_*`, `test_CloseRound_OnlyWinnerPublic`, `test_CloseRound_PriceCapLimitsWinner`, `test_CloseRound_BeforeDeadline_Reverts`, `test_MaxTotalClaimUnits_Bound`, `test_Join_ClaimCapExceeded_Reverts` |
| 6 finalizePrice with checkSignatures | `test_FinalizePrice_WrongCleartext_Reverts` (KMSInvalidSigner), `_BadProof_Reverts` (empty / bad v / truncated), `_ProofForOtherHandle_Reverts`, `_BeforeClose_Reverts`, `test_NoClear_BudgetRollsOver` (0 -> Settled) |
| 7 settleBatch: every participant transferred, claim zeroed only if sent == owed, cursor | `test_Round1_FullFiveVictims`, `test_EveryParticipantGetsTransfer_IdenticalLogShape`, `test_InsufficientBalance_ClaimNotZeroed`, `test_BatchedSettle_ExactlyOnce`, `test_SettleBatch_ZeroAndWrongState_Revert` |
| 8 rebuildBatch from every participant | `test_Round2_RebuildAndHigherPrice` (batches of 2, exact totals), `test_InsufficientBalance_ClaimNotZeroed` |
| 9 errors / proofs / cross-wallet input | `test_*Proof*`, `test_Outsider_Reverts`, `test_CrossWalletEncryptedInput_Reverts` (InvalidSigner), `test_Root2VictimCannotUseRoot1` |
| ACL | `test_ACL_*`, the `_assertContractOnly` / `_assertVictimOnly64` checks in the Round 1 / Round 2 / no-clear tests |
| Units ($0.0001 x cents = base units, no x100) | `test_Round1_FullFiveVictims` |
| HCU | `test/ExitFairHCU.t.sol`, `reports/hcu-step2.txt` |

## Caveats
- Gas and HCU come from the cleartext stack and are indicative only. They have not been measured on BSC Testnet.
- The deploy script compiles with the new constructor `(fund, cUSDC)`, but it was not run in Step 2.
  `scripts/live-join/*.mjs` were updated to the new constructor and `openRound` in reviewer round 2 (see below; not run).
- Balances: every participant receives a `confidentialTransfer` (an encrypted 0 for holders). Unwrapping to
  USDC would reveal the amount.

## Reviewer round 2: fail list -> tests (`test/ExitFairReviewer.t.sol` unless noted)

All 82 tests pass: 31 join, 20 lifecycle, 22 reviewer, 9 HCU.

| Item | Test(s) | What is asserted |
|---|---|---|
| Cross-wallet input (exact error) | `test_CrossWalletEncryptedInput_Reverts` (ExitFair.t.sol) | The raw revert data is exactly `IInputVerifier.InvalidSigner(address)` (36 bytes). The recovered address is not a registered coprocessor signer (`InputVerifier.isSigner == false`, address read via `FHEVMExecutor.getInputVerifierAddress()`). The call is then replayed with `vm.expectRevert(exact bytes)`. Control: the same input submitted by Ada is accepted. |
| Fail 1: Round-1 exiter gets encrypted 0 in Round 2 | `test_Fail1_Round1ExiterGetsEncryptedZeroInRound2` | Exactly one round-2 `ConfidentialTransfer` goes to Ada and to Ben, each decrypting (as the victim) to 0. `lastPayout` is a new handle equal to 0. cUSDC balances stay 400M / 200M. `remainingClaim` stays 0. |
| Fail 2: short transfer keeps the claim | `test_Fail2_ShortTransferDoesNotReduceClaim` | **Mock:** `CUSDCMock.testOnlyBurn` leaves ExitFair one unit short of Ada's 400M. The real OZ transfer sends 0, so Ada's claim stays 20M, `lastPayout == 0`, and the budget is cut only by Ben's 200M. |
| Fail 3: no repeat / skip / out of order | `test_Fail3_RebuildBeforeSettled_Reverts`, `_SettleBeforeFinalize_Reverts`, `_SettleAfterDone_Reverts`, `_RebuildAfterDone_Reverts`, `_OpenRoundBeforeRebuildDone_Reverts`, `_CursorsAdvanceExactly_EachParticipantOnce`, `_OversizedBatchClampsToList` | Exact `WrongRoundState` / `RebuildAlreadyComplete` / `RebuildIncomplete(1, k, 5)` errors. Cursors go 2→4→5 for both batch functions. The `ParticipantSettled` sequence equals `participantList`, each participant once and in order. Rebuilt totals count every participant exactly once. Skipping is impossible by construction because there is no start-index parameter. |
| Fail 4a: proof from another round | `test_Fail4a_ProofFromAnotherRound_Reverts` | Round 1's genuine proof against round 2 (claimed 4 or 7) gives exact `KMSInvalidSigner(recovered)`, and the recovered address is not a KMS signer. Round 2's own proof then succeeds. |
| Fail 4b: tampered cleartext / proof | `test_Fail4b_TamperedCleartextOrProof_Reverts` | Cleartexts 0, 3, 5 and 8 give exact `KMSInvalidSigner(recovered)`. A bad `v` byte gives `ECDSAInvalidSignature`. An empty proof gives `EmptyDecryptionProof`. Nothing is published. |
| Fail 4c: second finalize | `test_Fail4c_SecondFinalize_Reverts`, `_AfterZero_Reverts` | `WrongRoundState(1, Settling)`, `WrongRoundState(1, Settled)`, and `WrongRoundState(1, Settled)` after a winner-0 finalize. |
| Fail 5: totals and budget never decryptable | `test_Fail5_TotalsAndBudgetPrivate_EveryStage` | 13 stages, from open through join, close, finalize, partial and full settle, partial and full rebuild, round-2 open, late join, close, settle and round-3 rebuild. At each stage, every bucket handle of every round and the budget handle is: not publicly decryptable (the same `ACL.isAllowedForDecryption` query `FHE.isPubliclyDecryptable` makes); ACL-allowed to ExitFair only; refused for user decryption by the fund, a victim and an outsider; refused for public decryption. |
| Fail 6: identical settle logs | `test_Fail6_SettleLogsIdentical_ExiterVsHolder`, `_Round2PastExiterVsExiterVsHolder` | Each participant is settled with its own `settleBatch(1)`. ALL recorded logs (ExitFair, cUSDC, FHEVMExecutor, ACL) match in count, emitter order, topic count and topic0 sequence across exiter, holder and never-exit. The last tx differs only by one trailing `RoundSettled`. |
| 20c example + 2 never-exit | `test_Scenario_20cExample_TwoNeverExit` | Payouts 400M / 200M / 0 / 0 / 0. Leftover 100M, read through the harness's cleartext view of a handle whose only ACL holder is ExitFair. |
| 4 participants | `test_Scenario_FourParticipants_CancelsCleanly` | HCU 0. The only log is `RoundCancelled` (no executor or ACL logs). No winner handle. Nothing publicly decryptable. Claims and budget intact. |
| No affordable bucket | `test_Scenario_NoAffordableBucket_ClearsAtZero` | Budget 99,999,999 < 100M (the b1 cost) gives winner 0 and the budget is fully preserved. |
| Everyone encrypted 0 | `test_Scenario_EveryoneEncryptedZero_RevealsCap_ZeroPaid`, `_Cap5_RevealsCap` | See the question below. **Actual revealed bucket = the cap (8; 5 with cap 5)**, with $0 paid and 100% of the budget preserved. |
| Cap below best affordable | `test_Scenario_PriceCapBelowBestAffordable` | Cap 3 clears at 3. Ada gets 300M, Ben 0. Leftover 400M. |
| HCU 1 and 5 victims | `test/ExitFairHCU.t.sol` | Table in `reports/hcu-step2.txt`. |

### Open question for the reviewer: "everyone encrypted 0" reveals the cap
With every minimum set to never-exit (255), every bucket total is 0. Each `cost = 0 <= budget`, so the frozen rule
(`winner = select(fits, b, winner)` for `b = 1..cap`) reveals **the cap**, not 0. Economically nothing happens:
nobody is eligible (`255 > b`), every participant receives an encrypted 0, and the budget is 100% preserved. Both
are asserted. But the public winning bucket equals the cap, which says "no willing seller at any affordable
price". It reads like a clear at the cap even though there is zero volume. More generally, the rule reveals the
highest affordable bucket even when that bucket's volume is 0. Revealing 0 instead would need an extra
`FHE.gt(total[b], 0)` term in `fits`, which would change the frozen clearing rule, so **it was not changed**.

### Test-harness notes
- `FHE.isPubliclyDecryptable` cannot be called from a test contract: the library reads the ACL address from the
  caller's storage, which a test never initialises. The tests make the identical `ACL.isAllowedForDecryption`
  query directly.
- `KMSInvalidSigner` and `InvalidSigner` carry the recovered address, which depends on the (deterministic)
  handle. The tests capture the revert data, check the selector, the exact 36-byte length, and that the address
  is not a registered signer, then replay with `vm.expectRevert(exact data)`.

### Changed in this round
- No contract change. Tests and reports only.
- `scripts/live-join/live3.mjs`: deploys with `(fund, cUSDC 0xbD87...9e78)` and calls the 4-argument
  `openRound` with `ADDED_BUDGET = 0n`. `analyze3.mjs`: `hasJoined(1, a)` becomes `hasEverJoined(a)`.
  Syntax-checked with `node --check` only. They were not run and made no network calls.
