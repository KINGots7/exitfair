"use client";
import { useObservers } from "@/hooks/useObservers";
import { short } from "@/lib/format";

/** "What ExitFair can't hide" - shown on every screen. The observer count only ever comes from a live chain read. */
export default function Honesty() {
  const obs = useObservers();
  return (
    <section className="lim" aria-labelledby="lim-h">
      <div className="in">
        <h2 id="lim-h">What ExitFair can&apos;t hide</h2>
        <ul>
          <li>
            <b>That you joined</b>Your address and claim size are public. Your lowest price, your payout and whether you exited are encrypted.
          </li>
          <li>
            <b>Clues in small rounds</b>With few people, the public price and claim sizes can narrow down who exited. Five participants is the minimum.
          </li>
          <li>
            <b>Past exiters count toward the minimum</b>The five-person minimum counts everyone who ever joined, including people who already exited, so a
            later round can go ahead with fewer people still holding a claim.
          </li>
          <li data-testid="observers">
            <b>Payouts from token observers</b>The cUSDC token can have observers who decrypt balances and transfers.{" "}
            <span data-testid="observer-count" data-status={obs.status} aria-live="polite">
              {obs.status === "loading" && "Reading the live observer count from the chain…"}
              {obs.status === "ok" &&
                `Live count from the chain: ${obs.count.toString()} observer${obs.count === 1n ? "" : "s"} on ${short(obs.token)}, read ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.`}
              {obs.status === "error" && "The live observer count could not be read from the chain just now, so we can't say how many there are."}
            </span>
          </li>
          <li>
            <b>Token controls</b>The token&apos;s owner can pause transfers or block an address. Blocked people keep their claim.
          </li>
          <li>
            <b>Leftover budget stays locked</b>Money the fund adds but that is not paid out stays in the contract. There is no withdrawal path for it.
          </li>
          <li>
            <b>Your amount after you unwrap</b>Changing cUSDC back to ordinary USDC shows the amount publicly.
          </li>
          <li>
            <b>The fund&apos;s control of the list</b>The fund decides who is listed and could add fake victims. Check the list against the hack&apos;s records.
          </li>
          <li>
            <b>Unaudited code</b>ExitFair is a hackathon project on BSC testnet. Its code has not been audited.
          </li>
        </ul>
      </div>
    </section>
  );
}
