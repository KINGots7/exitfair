// Part 4 Step 0 test route (docs/part4-step0.md). Not linked anywhere in the UI, and a 404 unless the build was made
// with NEXT_PUBLIC_EXITFAIR_E2E=1 (only the test builds are). It contains no key and no permit: the live check
// (e2e/live-demo-decrypt.mjs) hands the demo permit file to window.__exitfairDemoDecrypt at run time.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import DemoDecryptCheck from "./check";

export const metadata: Metadata = { title: "ExitFair demo decrypt check", robots: { index: false, follow: false } };

export default function Page() {
  if (process.env.NEXT_PUBLIC_EXITFAIR_E2E !== "1") notFound();
  return <DemoDecryptCheck />;
}
