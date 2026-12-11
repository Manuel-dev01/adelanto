"use client";

import { useWallet } from "@/lib/wallet";

import { ArrowRight } from "./icons";

/** Shown in place of a page's content until a wallet is connected. */
export function ConnectCard({ why }: { why: string }) {
  const { available, connecting, connect } = useWallet();
  return (
    <section className="card connect-card" aria-labelledby="connect-title">
      <div className="card-body stack">
        <span className="brand-tile" aria-hidden="true" />
        <h2 id="connect-title" className="display-sm">
          Connect your wallet
        </h2>
        <p className="lead">{why}</p>
        <p className="muted">Your keys stay in your wallet, and every transaction asks for your approval first.</p>
        {available.length > 0 ? (
          <div className="wallet-options">
            {available.map((w) => (
              <button
                key={w.id}
                type="button"
                className="wallet-option"
                onClick={() => void connect(w.id)}
                disabled={connecting}
              >
                <span className="wallet-option-name">
                  {w.icon && <img src={w.icon} alt="" width={22} height={22} />}
                  {w.name}
                </span>
                <span className="muted">
                  {connecting ? "Connecting…" : "Detected"} <ArrowRight size={14} aria-hidden="true" />
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="notice notice-info">
            No Cardano wallet found in this browser. Install{" "}
            <a href="https://www.lace.io" target="_blank" rel="noreferrer">
              Lace
            </a>{" "}
            or{" "}
            <a href="https://eternl.io" target="_blank" rel="noreferrer">
              Eternl
            </a>
            , set it to the test network, and reload this page.
          </p>
        )}
        <span className="small muted">Test network only. Balances are in tUSD, a test dollar token with no real value.</span>
      </div>
    </section>
  );
}
