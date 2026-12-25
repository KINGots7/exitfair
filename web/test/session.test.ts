import { describe, expect, it } from "vitest";
import { SessionGuard } from "@/lib/session";

const A = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d";
const B = "0x0a5AD7269A07f338398f4f18cB644F37c3D2bE9C";

describe("SessionGuard", () => {
  it("a token stays current until the account changes", () => {
    const g = new SessionGuard();
    g.next(A);
    const t = g.current();
    expect(g.isCurrent(t)).toBe(true);
    expect(t.account).toBe(A.toLowerCase());
    g.next(B);
    expect(g.isCurrent(t)).toBe(false);
  });

  it("A -> B -> A does not revive a token from the first A session", () => {
    const g = new SessionGuard();
    g.next(A);
    const first = g.current();
    g.next(B);
    g.next(A);
    expect(g.activeAccount).toBe(A.toLowerCase());
    expect(g.isCurrent(first)).toBe(false);
    expect(g.isCurrent(g.current())).toBe(true);
  });

  it("disconnect (null account) invalidates tokens and ids only increase", () => {
    const g = new SessionGuard();
    const t1 = g.next(A);
    const t2 = g.next(null);
    expect(t2.id).toBeGreaterThan(t1.id);
    expect(t2.account).toBeNull();
    expect(g.isCurrent(t1)).toBe(false);
    expect(g.isCurrent(t2)).toBe(true);
  });

  it("a forged token with the right account but an old id is rejected", () => {
    const g = new SessionGuard();
    g.next(A);
    g.next(A);
    expect(g.isCurrent({ id: 1, account: A.toLowerCase() })).toBe(false);
    expect(g.isCurrent({ id: 2, account: B.toLowerCase() })).toBe(false);
  });
});
