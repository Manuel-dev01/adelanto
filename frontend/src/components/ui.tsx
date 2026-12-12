"use client";

import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { plainError } from "@/lib/errors";
import { shorten } from "@/lib/format";

import { ArrowUpRight, Check, Copy, X } from "./icons";

// Small presentational pieces shared by the pages.

export function PageHead({ eyebrow, title, lead }: { eyebrow?: string; title: ReactNode; lead?: ReactNode }) {
  return (
    <div className="page-head">
      {eyebrow && <span className="eyebrow">{eyebrow}</span>}
      <h1>{title}</h1>
      {lead && <p className="lead">{lead}</p>}
    </div>
  );
}

export function Card({
  title,
  children,
  actions,
  className,
  id,
}: {
  title?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section className={className ? `card ${className}` : "card"} id={id}>
      {(title || actions) && (
        <header className="card-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      <div className="card-body">{children}</div>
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

/** A label and a value on one line, as in a receipt. */
export function Line({ label, children, total }: { label: ReactNode; children: ReactNode; total?: boolean }) {
  return (
    <div className={total ? "line line-total" : "line"}>
      <span className="line-label">{label}</span>
      <span className="line-value">{children}</span>
    </div>
  );
}

export function Progress({
  value,
  label,
  tone = "accent",
}: {
  value: number;
  label: string;
  tone?: "accent" | "coral" | "good";
}) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div
      className={`bar bar-${tone}`}
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <div className="bar-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

export type Tone = "neutral" | "good" | "warn" | "bad" | "info";

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/** A small "live" dot with a label. */
export function LiveDot({ children, tone = "good" }: { children: ReactNode; tone?: "good" | "neutral" }) {
  return (
    <span className={`live live-${tone}`}>
      <span className="live-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "bad" | "good"; children: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "bad" ? "alert" : undefined}>
      {children}
    </div>
  );
}

export function Banner({ children }: { children: ReactNode }) {
  return (
    <div className="banner" role="status">
      {children}
    </div>
  );
}

export function Mono({ value, short = true }: { value: string; short?: boolean }) {
  return (
    <code className="mono" title={value}>
      {short ? shorten(value) : value}
    </code>
  );
}

export function TxLink({ url, hash, label }: { url: string; hash?: string; label?: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" className="ext-link">
      {label ?? <span className="mono">{shorten(hash ?? "", 8, 6)}</span>}
      <ArrowUpRight size={13} aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** An error, in plain words (see plainError), with the raw text behind Details and an optional Retry. */
export function ErrorLine({ message, onRetry }: { message: string | null; onRetry?: () => void }) {
  if (!message) return null;
  const { text, detail } = plainError(message);
  return (
    <div className="error-text" role="alert">
      <span>
        {text}
        {onRetry && (
          <>
            {" "}
            <button type="button" className="btn-link" onClick={onRetry}>
              Retry
            </button>
          </>
        )}
      </span>
      {detail && (
        <details className="tx-details">
          <summary>Details</summary>
          <code>{detail}</code>
        </details>
      )}
    </div>
  );
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be blocked; the value is still selectable on the page.
    }
  }
  return (
    <button type="button" className="icon-btn icon-btn-sm" onClick={copy} aria-label={copied ? "Copied" : label} title={label}>
      {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
    </button>
  );
}

export type StepState = "done" | "current" | "todo" | "failed";

/** A numbered list of steps with a status on each. */
export function Steps({ items }: { items: { label: ReactNode; state: StepState; status?: string }[] }) {
  return (
    <ol className="steps">
      {items.map((item, i) => (
        <li key={i} className={`step step-${item.state}`} aria-current={item.state === "current" ? "step" : undefined}>
          <span className="step-dot" aria-hidden="true">
            {item.state === "done" ? <Check size={14} weight="bold" /> : i + 1}
          </span>
          <span className="step-label">{item.label}</span>
          {item.status && <span className="step-status">{item.status}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Thin segments that fill up as a flow advances. */
export function Segments({ total, done, label }: { total: number; done: number; label: string }) {
  return (
    <div className="segments" role="img" aria-label={label}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={i < done ? "segment segment-on" : "segment"} />
      ))}
    </div>
  );
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skeleton-line" style={{ width: `${90 - i * 18}%` }} />
      ))}
    </div>
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])';

/**
 * A modal dialog: centred on wide screens, a bottom sheet on phones. Escape
 * and the backdrop close it; focus stays inside and returns where it was.
 */
export function Dialog({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  leading,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  leading?: ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel.current)?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel.current) return;
      const nodes = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) return;
      const head = nodes[0];
      const tail = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === head) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && document.activeElement === tail) {
        event.preventDefault();
        head.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="dialog-layer">
      <div className="dialog-backdrop" onClick={onClose} aria-hidden="true" />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panel} tabIndex={-1}>
        <div className="dialog-head">
          {leading}
          <span className="dialog-title">
            <strong id={titleId}>{title}</strong>
            {subtitle && <span className="dialog-subtitle">{subtitle}</span>}
          </span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>
  );
}
