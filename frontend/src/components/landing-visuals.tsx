"use client";

import { type RefObject, useEffect } from "react";

import { formatAmount } from "@/lib/format";

// Small decorative pictures for the landing page, drawn with CSS and inline
// SVG. Every one is hidden from screen readers: the text beside it says the
// same thing in words.

/**
 * Reveals each `[data-reveal]` element under `root` as it scrolls into view,
 * by adding `is-in`. Without IntersectionObserver everything shows at once;
 * the hidden starting state is CSS behind `.reveal-on` and
 * `prefers-reduced-motion: no-preference`, so it never applies otherwise.
 */
export function useReveal(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>("[data-reveal]"));
    if (typeof IntersectionObserver === "undefined") {
      for (const item of items) item.classList.add("is-in");
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.12 },
    );
    for (const item of items) io.observe(item);
    el.classList.add("reveal-on");
    return () => io.disconnect();
  }, [root]);
}

/** Worker: pay arriving day by day, today's bar still filling. */
export function WorkerVisual() {
  const bars = 16;
  return (
    <div className="who-visual who-visual-worker" aria-hidden="true">
      <div className="mini-bars">
        {Array.from({ length: bars }, (_, i) => (
          <span key={i} className={i === bars - 1 ? "now" : undefined} style={{ ["--i" as string]: i }} />
        ))}
      </div>
      <span className="mini-label">
        <span className="live-dot" /> Pay arriving
      </span>
    </div>
  );
}

/** Employer: one stream from the company to a Pay Account, flowing on its own. */
export function EmployerVisual() {
  return (
    <div className="who-visual who-visual-employer" aria-hidden="true">
      <span className="mini-node">
        <svg viewBox="0 0 24 24" width="18" height="18">
          <path d="M4 20V6l7-3v17M11 20V9l9 3v8M2 20h20M7 9h1M7 13h1M7 16h1M15 14h1M15 17h1" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </span>
      <span className="mini-flow" />
      <span className="mini-node">
        <svg viewBox="0 0 24 24" width="18" height="18">
          <circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </span>
      <span className="mini-label mini-label-under">Set once</span>
    </div>
  );
}

/** Lender: each withdrawal repays the lender's share first. */
export function LenderVisual() {
  return (
    <div className="who-visual who-visual-lender" aria-hidden="true">
      <span className="mini-split">
        <span />
      </span>
      <span className="mini-legend">
        <span className="coral-key">Repaid first</span>
        <span>Rest to the worker</span>
      </span>
    </div>
  );
}

/** Rule 1: a withdrawal, split by the contract: lender first, then the worker. */
export function SplitDiagram() {
  return (
    <div className="safe-visual" aria-hidden="true">
      <span className="sv-label">A withdrawal while an advance is open</span>
      <span className="sv-split">
        <span className="sv-split-lender" />
        <span className="sv-split-you" />
      </span>
      <span className="sv-legend">
        <span className="sv-key sv-key-coral">Lender first</span>
        <span className="sv-key sv-key-sky">Then you</span>
      </span>
    </div>
  );
}

/** Rule 2: advances switched off, withdrawals still flowing. */
export function PauseDiagram() {
  return (
    <div className="safe-visual" aria-hidden="true">
      <span className="sv-row">
        <span>New advances</span>
        <span className="sv-toggle">
          <span />
        </span>
        <span className="sv-pill sv-pill-warn">Paused</span>
      </span>
      <span className="sv-row">
        <span>Withdrawals</span>
        <svg className="sv-flow" viewBox="0 0 80 12" preserveAspectRatio="none">
          <line x1="0" y1="6" x2="70" y2="6" />
          <path d="M68 1l8 5-8 5" />
        </svg>
        <span className="sv-pill sv-pill-good">Open</span>
      </span>
    </div>
  );
}

/** Rule 3: repayment climbs to what's owed and stops at that line. */
export function CapDiagram({ owe }: { owe: bigint | null }) {
  return (
    <div className="safe-visual" aria-hidden="true">
      <span className="sv-cap-top">
        <span>{owe !== null ? "Borrowed 300" : "Borrowed"}</span>
        <span className="sv-cap-label">{owe !== null ? `Owed ${formatAmount(owe)}` : "Owed"}</span>
      </span>
      <span className="sv-cap">
        <span className="sv-cap-fill" />
        <span className="sv-cap-line" />
        <span className="sv-cap-over" />
      </span>
      <span className="sv-legend">
        <span className="sv-key sv-key-sky">Repaid from withdrawals</span>
        <span className="sv-key sv-key-muted">Then nothing more</span>
      </span>
    </div>
  );
}

/** The try-it panel's picture: a wallet on the test network, test money dropping in. */
export function TryVisual() {
  return (
    <div className="try-visual" aria-hidden="true">
      <span className="try-coin try-coin-1">tUSD</span>
      <span className="try-coin try-coin-2">tUSD</span>
      <div className="try-wallet">
        <span className="try-wallet-top">
          <span>Lace wallet</span>
          <span className="try-net">
            <span className="live-dot" /> Preprod
          </span>
        </span>
        <span className="try-wallet-line">Test money</span>
        <span className="try-wallet-bar">
          <span />
        </span>
        <span className="try-wallet-note">No real-world value</span>
      </div>
    </div>
  );
}
