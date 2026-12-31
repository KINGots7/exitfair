// Which round the Join capsule's "Received" value belongs to, and the line shown under it. Pure: no I/O.
//
// HOW THE ROUND IS DETERMINED (public view state only, no eth_getLogs, so no log-range limits apply):
// ExitFair.lastPayoutOf(v) is overwritten every time settleBatch() settles v, and settleBatch() walks the ONE
// append-only participantList from round.settleCursor upward, emitting ParticipantSettled(roundId, v) for every
// index it passes (blocked victims included; a no-clear round settles nobody). participantList only grows while
// a round is Open, and settling happens later, so for the person's index i in participantList:
//     ParticipantSettled(R, v) was emitted  <=>  getRound(R).settleCursor > i.
// The payout round is therefore the LATEST round R (1..currentRoundId) with getRound(R).settleCursor > i, which
// is exactly the latest round with a ParticipantSettled event for them. None (or a zero lastPayout handle, which
// settleBatch never leaves behind) means "No payout yet".

export type SettleView = { id: bigint; settleCursor: bigint };

/** Latest round whose settlement reached participant index `index`; null when none did (or index unknown). */
export function payoutRoundOf(index: number | null, rounds: readonly SettleView[]): bigint | null {
  if (index === null || index < 0) return null;
  let best: bigint | null = null;
  for (const r of rounds) if (r.settleCursor > BigInt(index) && (best === null || r.id > best)) best = r.id;
  return best;
}

export const RECEIVED_SOLD_EARLIER = "Your claim was sold in an earlier round. That payout is in your cUSDC balance unless you've moved it.";
/** Kept line; `round` is the payout round (the same X as "Received in Round X"), not the round open now. */
export const receivedKept = (round: bigint): string => `You kept your claim in Round ${round}.`;

/** Row label: "Received in Round X", or "Received" when no round has paid out (the value then says "No payout yet"). */
export function receivedLabel(round: bigint | null): string {
  return round === null ? "Received" : `Received in Round ${round}`;
}

/**
 * Line under the values, only after the person opened them. Needs a known payout round and a $0 received value:
 * claim left $0 -> sold in an earlier round; claim left > $0 -> kept in the payout round. Otherwise none.
 */
export function receivedNote(v: { round: bigint | null; received: bigint | null; remainingClaim: bigint | null }): string | null {
  if (v.round === null || v.received !== 0n || v.remainingClaim === null) return null;
  return v.remainingClaim === 0n ? RECEIVED_SOLD_EARLIER : receivedKept(v.round);
}
