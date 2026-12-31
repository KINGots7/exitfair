// Part 4 Step 1: pure logic for the home page "Open a real payout" section (components/PayoutDemo.tsx).
// No I/O, no SDK. Unit-tested in test/demo-payout.test.ts.
//
// The one rule that matters here: "Refused" is said ONLY for a real access refusal (the on-chain ACL says Cole may not
// decrypt the handle: the SDK's AclUserDecryptionError, or the relayer's not_allowed_on_host_acl). A network error, a
// 5xx, a timeout or a 429 is never a refusal: it is "Zama is down / slow / rate-limited", with "Try again".
import type { Hex } from "viem";
import { DEMO_PERMIT_EXPIRES_AT } from "./demo-round6";

export type FailKind = "refused" | "rate-limited" | "timeout" | "down" | "expired" | "other";

export type ErrorFacts = { name: string; message: string; status?: number; label?: string };

/** Name, message, HTTP status and relayer label of an error and its causes (SDK errors nest the real one in `cause`). */
export function errorFacts(e: unknown): ErrorFacts {
  const names: string[] = [];
  const msgs: string[] = [];
  let status: number | undefined;
  let label: string | undefined;
  let cur: unknown = e;
  for (let depth = 0; cur != null && depth < 6; depth++) {
    if (typeof cur !== "object") {
      msgs.push(String(cur));
      break;
    }
    const x = cur as { name?: unknown; message?: unknown; status?: unknown; statusCode?: unknown; label?: unknown; relayerApiError?: { label?: unknown; message?: unknown }; cause?: unknown };
    const read = (k: () => unknown) => {
      try {
        return k();
      } catch {
        return undefined; // getters on SDK errors
      }
    };
    const name = read(() => x.name);
    const message = read(() => x.message);
    if (typeof name === "string" && name) names.push(name);
    if (typeof message === "string" && message) msgs.push(message);
    const st = read(() => x.statusCode) ?? read(() => x.status);
    if (status === undefined && typeof st === "number" && st > 0) status = st;
    const api = read(() => x.relayerApiError) as { label?: unknown; message?: unknown } | undefined;
    const lb = read(() => x.label) ?? api?.label;
    if (label === undefined && typeof lb === "string") label = lb;
    if (api && typeof api.message === "string") msgs.push(api.message);
    cur = read(() => x.cause);
  }
  return { name: names[0] ?? "Error", message: [...new Set(msgs)].join(" | ") || String(e), status, label };
}

/** What kind of failure this is. Order matters: a refusal is recognised only by its own words, never by a status. */
export function classifyDemoError(e: unknown): FailKind {
  if (e && typeof e === "object" && (e as { demoKind?: unknown }).demoKind) return (e as { demoKind: FailKind }).demoKind;
  const f = errorFacts(e);
  const all = `${f.name} ${f.message} ${f.label ?? ""}`;
  if (/AclUserDecryptionError|not authorized to decrypt|not_allowed_on_host_acl|not allowed on host acl/i.test(all)) return "refused";
  if (/permit expired|permission (has )?ended/i.test(all)) return "expired";
  if (f.status === 429 || /\b429\b|rate.?limit|too many requests/i.test(all)) return "rate-limited";
  if (/RelayerTimeoutError|timeout|timed out|AbortError/i.test(all)) return "timeout";
  if ((f.status !== undefined && f.status >= 500) || /RelayerFetchError|failed to fetch|fetch failed|networkerror|network error|load failed|http request failed|ECONN|ENOTFOUND|\b50[0-9]\b/i.test(all)) return "down";
  return "other";
}

/** An error the section raises itself (permit ended, our own time limit), classified without guessing from text. */
export function demoError(kind: FailKind, message: string): Error & { demoKind: FailKind } {
  return Object.assign(new Error(message), { name: "DemoError", demoKind: kind });
}

/** Has the demo permission ended at `nowMs`? */
export const permitEnded = (nowMs: number) => nowMs >= DEMO_PERMIT_EXPIRES_AT * 1000;

/** "0x94a4ed…610500": enough to recognise a handle, short enough for a 320px screen. */
export const shortHandle = (h: Hex | string) => `${h.slice(0, 8)}…${h.slice(-6)}`;

/** Words for a failure (title + body). Never says "Refused" for anything but a refusal. */
export function failText(kind: FailKind, who: "cole" | "drew"): { title: string; body: string } {
  const what = who === "cole" ? "Cole's payout" : "Drew's payout";
  switch (kind) {
    case "refused":
      return who === "drew"
        ? { title: "Refused.", body: "Cole's permission can't open Drew's payout. Only Drew's wallet can." }
        : { title: "Refused.", body: "Zama refused to open Cole's payout with this permission." };
    case "rate-limited":
      return { title: "Zama is busy (rate-limited).", body: `Too many requests just now, so ${what} was not checked. This is not a refusal.` };
    case "timeout":
      return { title: "Zama is too slow right now.", body: `No answer in time, so ${what} was not checked. This is not a refusal.` };
    case "down":
      return { title: "Zama could not be reached.", body: `The network or Zama's service failed, so ${what} was not checked. This is not a refusal.` };
    case "expired":
      return { title: "The demo permission has ended.", body: "Cole's read-only permission for this demo ended on 1 Mar 2027, so it can't be checked live any more." };
    default:
      return { title: "Zama could not answer just now.", body: `Something went wrong, so ${what} was not checked. This is not a refusal.` };
  }
}

/** "31 Dec 2026, 00:37 UTC" for the recorded result. */
export function recordedWhen(iso: string): string {
  const d = new Date(iso);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

/** "14:03:22" local time for a live result. */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** "1 s", "12 s". */
export const secs = (ms: number) => `${Math.max(0, Math.floor(ms / 1000))} s`;
