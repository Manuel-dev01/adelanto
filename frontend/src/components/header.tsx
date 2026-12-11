"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { formatAda, formatAmount, shorten } from "@/lib/format";
import { useWallet } from "@/lib/wallet";

const LINKS = [
  { href: "/employer", label: "Employer" },
  { href: "/treasury", label: "Treasury" },
  { href: "/worker", label: "Worker" },
  { href: "/lender", label: "Lender" },
];

export function Header() {
  const pathname = usePathname();
  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/" className="brand">
          Adelanto
        </Link>
        <nav className="nav">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} className={pathname === l.href ? "nav-link active" : "nav-link"}>
              {l.label}
            </Link>
          ))}
        </nav>
        <WalletButton />
      </div>
    </header>
  );
}

function WalletButton() {
  const { available, wallet, balance, connecting, error, connect, disconnect, refreshBalance } = useWallet();
  const [open, setOpen] = useState(false);

  if (wallet) {
    return (
      <div className="wallet">
        <div className="wallet-info">
          <span className="wallet-address" title={wallet.address}>
            {wallet.icon && <img src={wallet.icon} alt="" width={16} height={16} />} {shorten(wallet.address, 12, 6)}
          </span>
          <span className="wallet-balance">
            {balance ? (
              <>
                {formatAda(balance.lovelace)} tADA · {formatAmount(balance.tusd)} tUSD
              </>
            ) : (
              "Reading balance…"
            )}
          </span>
        </div>
        <button className="button small ghost" onClick={() => void refreshBalance()} title="Refresh balance">
          ↻
        </button>
        <button className="button small ghost" onClick={disconnect}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="wallet">
      <div className="wallet-menu">
        <button className="button small" onClick={() => setOpen((o) => !o)} disabled={connecting}>
          {connecting ? "Connecting…" : "Connect wallet"}
        </button>
        {open && (
          <div className="wallet-list" role="menu">
            {available.length === 0 && (
              <p className="muted">
                No Cardano wallet found. Install Lace, Eternl or another CIP-30 wallet, set it to Preprod, and reload.
              </p>
            )}
            {available.map((w) => (
              <button
                key={w.id}
                className="wallet-option"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void connect(w.id);
                }}
              >
                {w.icon && <img src={w.icon} alt="" width={20} height={20} />} {w.name}
              </button>
            ))}
          </div>
        )}
      </div>
      {error && <span className="wallet-error error-text">{error}</span>}
    </div>
  );
}
