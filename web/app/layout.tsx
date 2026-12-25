import type { Metadata, Viewport } from "next";
import { Gabarito } from "next/font/google";
import "./globals.css";

// Downloaded at build time and served from this origin (no runtime request to Google; COEP-safe).
const gabarito = Gabarito({ subsets: ["latin"], display: "swap", variable: "--font-gabarito" });

export const metadata: Metadata = {
  title: "ExitFair",
  description: "Sell your hack claim at one fair price for everyone, without revealing your lowest price. BSC testnet.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#b9bcbf" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={gabarito.variable}>
      <body>{children}</body>
    </html>
  );
}
