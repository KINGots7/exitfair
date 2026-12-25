"use client";
import dynamic from "next/dynamic";

// The whole spike screen is client-only: it touches window.ethereum and lazily loads @zama-fhe/sdk (WASM).
const Spike = dynamic(() => import("./Spike"), {
  ssr: false,
  loading: () => <p className="p-6 text-sm text-slate-400">Loading…</p>,
});

export default function ClientOnly() {
  return <Spike />;
}
