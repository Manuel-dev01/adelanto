import type { Metadata, Viewport } from "next";
import { Familjen_Grotesk, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";

import { THEME_SCRIPT } from "@/components/theme-script";
import { WalletProvider } from "@/lib/wallet";

import "./globals.css";

const sans = Familjen_Grotesk({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Adelanto · streamed pay with on-chain advances",
  description:
    "Employers stream pay to a worker's Pay Account on Cardano; lenders advance unvested pay and are repaid first from every withdrawal.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Lets env(safe-area-inset-*) work: the tab bar and Withdraw bar clear the home indicator, and
  // the header, pages and bars keep clear of a landscape notch (globals.css).
  viewportFit: "cover",
  themeColor: "#081024",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        {/* Applies a saved light/dark choice before the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <WalletProvider>{children}</WalletProvider>
      </body>
    </html>
  );
}
