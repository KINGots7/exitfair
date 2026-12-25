// Wallet session guard. Every async action (encrypt, join, decrypt, account/balance/chain/hasEverJoined reads)
// captures a token {id, account} when it starts and drops its result if the token is no longer current.
// The id increments on every account change / disconnect, so a late result from wallet A can never be written
// into the UI while wallet B is connected - even if the user switches A -> B -> A in between.
// Pure (no React, no browser APIs): unit-tested in test/session.test.ts.

export type SessionToken = { readonly id: number; readonly account: string | null };

export class SessionGuard {
  private id = 0;
  private account: string | null = null;

  /** Token for an action starting now. */
  current(): SessionToken {
    return { id: this.id, account: this.account };
  }

  /** Starts a new session (account changed, disconnected, or reconnected). Returns the new token. */
  next(account: string | null): SessionToken {
    this.id += 1;
    this.account = account ? account.toLowerCase() : null;
    return this.current();
  }

  /** True only while the session that produced `t` is still the active one. */
  isCurrent(t: SessionToken): boolean {
    return t.id === this.id && t.account === this.account;
  }

  /** Lower-cased account of the active session. */
  get activeAccount(): string | null {
    return this.account;
  }
}
