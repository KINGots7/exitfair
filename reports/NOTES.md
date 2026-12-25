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
