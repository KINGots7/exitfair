// "Updating the round" after a Fund transaction confirms (hooks/useFundFlow.ts, components/FundPanel.tsx).
//
// Right after a receipt the screen still holds the round read from before the transaction: its step (and that step's
// button) is stale. From the confirmation until a read that STARTED AFTER it has landed, the screen shows only
// "Updating the round" (no action button). If that read fails, or has no result within UPDATE_SLOW_MS, a "Check again"
// button starts a new read (the message stays while it runs). Pure (no React); unit-tested in test/fund-refresh.test.ts.

export const UPDATING_TEXT = "Updating the round";
export const CHECK_AGAIN_TEXT = "Check again";
/** No result from the fresh read within this time: "Check again" is offered. */
export const UPDATE_SLOW_MS = 15_000;

export type RoundRefresh =
  | { status: "idle" }
  | {
      status: "updating";
      /** Number of the read attempt whose result is awaited (a newer attempt replaces it); -1: none started yet. */
      attempt: number;
      /** When the awaited attempt started (or the confirmation, before the first attempt has started). */
      since: number;
      /** null: still waiting within the time; "slow": no result within UPDATE_SLOW_MS; "failed": the read failed. */
      problem: null | "slow" | "failed";
    };

export type RefreshEvent =
  /** A Fund tx confirmed (or the step was done on chain by a replacement): the round read is stale from now on. */
  | { type: "confirmed"; at: number }
  /** A fresh read started (it started after the confirmation by construction: only the hook starts it). */
  | { type: "started"; attempt: number; at: number }
  /** That read landed (round view and wallet facts). */
  | { type: "landed"; attempt: number }
  | { type: "failed"; attempt: number }
  /** Clock tick: marks a read slow after `slowMs`. */
  | { type: "tick"; at: number; slowMs?: number }
  /** Wallet switch etc.: nothing to wait for any more. */
  | { type: "reset" };

export const IDLE: RoundRefresh = { status: "idle" };

export function refreshReducer(s: RoundRefresh, e: RefreshEvent): RoundRefresh {
  switch (e.type) {
    case "confirmed":
      // No read awaited yet (-1): a read already running started before this confirmation, so it can't count. The hook
      // starts a new one at once.
      return { status: "updating", attempt: -1, since: e.at, problem: null };
    case "started":
      if (s.status !== "updating" || e.attempt <= s.attempt) return s;
      return { status: "updating", attempt: e.attempt, since: e.at, problem: null };
    case "landed":
      // Only the newest attempt counts: an older one may have started before a later confirmation.
      return s.status === "updating" && e.attempt === s.attempt ? IDLE : s;
    case "failed":
      return s.status === "updating" && e.attempt === s.attempt ? { ...s, problem: "failed" } : s;
    case "tick":
      if (s.status !== "updating" || s.problem) return s;
      return e.at - s.since >= (e.slowMs ?? UPDATE_SLOW_MS) ? { ...s, problem: "slow" } : s;
    case "reset":
      return IDLE;
  }
}

/** Whether the screen must hide the step (and its action button). */
export const isUpdating = (s: RoundRefresh) => s.status === "updating";
/** Whether "Check again" is offered. */
export const canCheckAgain = (s: RoundRefresh) => s.status === "updating" && s.problem !== null;

/**
 * What the Fund screen shows for this refresh state. While "Updating the round" shows, everything read before the
 * confirmation that belongs to the old step is hidden: the "Next: ..." line, the step pane (heading, text, notes,
 * buttons, inputs), the cancelled-round note and the round facts (price cap, budget, people). Only the updating state
 * remains: the confirmed message, "Updating the round", the BscScan link of the confirmed transaction and, when the
 * fresh read is slow or failed, "Check again". The card header (title, round/state line, capsule, wallet line) stays.
 */
export type FundScreenParts = {
  /** The "Next: ..." line. */
  next: boolean;
  /** The step pane of the round read on screen (heading, text, notes, buttons, inputs). */
  step: boolean;
  /** Notes and facts of the round read on screen (cancelled note, price cap, budget, people). */
  roundDetails: boolean;
  /** "Updating the round". */
  updating: boolean;
  /** "Check again". */
  checkAgain: boolean;
};

export function fundScreenParts(s: RoundRefresh): FundScreenParts {
  const u = isUpdating(s);
  return { next: !u, step: !u, roundDetails: !u, updating: u, checkAgain: canCheckAgain(s) };
}
