import type { Metadata } from "next";
import type { ReactNode } from "react";

import { Header } from "@/components/header";
import { WalletProvider } from "@/lib/wallet";

import "./globals.css";

export const metadata: Metadata = {
  title: "Adelanto · streamed pay with on-chain advances",
  description:
    "Employers stream pay to a worker's Pay Account on Cardano; lenders advance unvested pay and are repaid first from every claim.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WalletProvider>
          <Header />
          <main className="container">{children}</main>
          <footer className="site-footer">
            Adelanto runs on a Cardano test network with a test stablecoin (tUSD). Nothing here has real value.
          </footer>
        </WalletProvider>
      </body>
    </html>
  );
}
