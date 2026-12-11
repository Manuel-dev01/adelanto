"use client";

import { useEffect, useState } from "react";

// The live "earned so far" figure. It is computed from each stream's linear
// schedule (total × elapsed / length), so it can show fractions of a tUSD
// between whole units; what can be withdrawn is always the whole on-chain
// amount, shown elsewhere.

export type Schedule = { total: number; start: number; end: number };

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/** The local clock, ticking every `ms` (once a second when motion is reduced). */
export function useTick(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const every = reducedMotion() ? Math.max(ms, 1000) : ms;
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

export function fractionDone(s: Schedule, now: number): number {
  if (s.end <= s.start) return now >= s.end ? 1 : 0;
  return Math.max(0, Math.min(1, (now - s.start) / (s.end - s.start)));
}

export function earnedAt(schedules: Schedule[], now: number): number {
  return schedules.reduce((sum, s) => sum + s.total * fractionDone(s, now), 0);
}

/** About half the width of the "Now" label under the timeline. */
const NOW_HALF_WIDTH = 16;

/**
 * Where the "Now" label sits under the timeline, as a CSS `left` value for a
 * centred label: at `progress` (0 to 1) along it, but kept far enough from
 * either edge for the label to stay whole.
 */
export function nowMarkerLeft(progress: number): string {
  const pct = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) * 100 : 0;
  return `clamp(${NOW_HALF_WIDTH}px, ${Number(pct.toFixed(2))}%, calc(100% - ${NOW_HALF_WIDTH}px))`;
}

/** Pay per second across the streams that are vesting at `now`. */
export function ratePerSecond(schedules: Schedule[], now: number): number {
  return schedules
    .filter((s) => now >= s.start && now < s.end)
    .reduce((sum, s) => sum + (s.total / (s.end - s.start)) * 1000, 0);
}

export function formatDecimal(value: number, decimals: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** A rate with enough digits to be non-zero: 0.000386, 1.39. */
export function formatRate(value: number): string {
  if (value === 0) return "0";
  const digits = value >= 1 ? 2 : Math.min(8, Math.max(2, 1 - Math.floor(Math.log10(value)) + 2));
  return formatDecimal(value, digits);
}

/** Digits that roll into place. Hidden from screen readers: the container carries the label. */
export function RollingNumber({ text }: { text: string }) {
  return (
    <span className="roll" aria-hidden="true">
      {text.split("").map((ch, i) =>
        /\d/.test(ch) ? (
          <span key={i} className="roll-digit">
            <span className="roll-col" style={{ transform: `translateY(${-Number(ch)}em)` }}>
              {"0123456789".split("").map((d) => (
                <span key={d}>{d}</span>
              ))}
            </span>
          </span>
        ) : (
          <span key={i} className="roll-char">
            {ch}
          </span>
        ),
      )}
    </span>
  );
}
