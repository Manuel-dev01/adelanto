"use client";

import type { ReactNode } from "react";

import { shorten } from "@/lib/format";
import type { TxState } from "@/lib/hooks";

// Small presentational pieces shared by the pages.

export function Card({ title, children, actions }: { title?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <header className="card-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export function Progress({ value, label }: { value: number; label?: string }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className="progress-bar" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "good" | "warn" | "bad" | "info"; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "bad" | "good"; children: ReactNode }) {
  return <div className={`notice notice-${tone}`}>{children}</div>;
}

export function Mono({ value, short = true }: { value: string; short?: boolean }) {
  return (
    <code className="mono" title={value}>
      {short ? shorten(value) : value}
    </code>
  );
}

export function TxStatus({ state, onDismiss }: { state: TxState; onDismiss?: () => void }) {
  if (state.phase === "idle") return null;
  if (state.phase === "working") {
    return <Notice>{state.label}: building and waiting for the wallet…</Notice>;
  }
  if (state.phase === "error") {
    return (
      <Notice tone="bad">
        <strong>{state.label} failed.</strong> <span className="error-text">{state.message}</span>
        {onDismiss && (
          <button className="link-button" onClick={onDismiss}>
            Dismiss
          </button>
        )}
      </Notice>
    );
  }
  const confirmed = state.phase === "confirmed";
  return (
    <Notice tone={confirmed ? "good" : "info"}>
      <strong>{state.label}</strong> {confirmed ? "confirmed on chain." : "submitted; waiting for a block…"}{" "}
      <a href={state.url} target="_blank" rel="noreferrer">
        View {shorten(state.txHash, 8, 6)} on Cardanoscan
      </a>
    </Notice>
  );
}

export function TxLink({ url, hash }: { url: string; hash: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" className="mono">
      {shorten(hash, 8, 6)}
    </a>
  );
}

export function ErrorLine({ message }: { message: string | null }) {
  return message ? <p className="error-text">{message}</p> : null;
}
