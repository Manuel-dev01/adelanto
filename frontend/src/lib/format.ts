// Number, time and hash formatting. Pure.

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** A whole token amount with thousands separators: 1234567n -> "1,234,567". */
export function formatAmount(quantity: bigint): string {
  const negative = quantity < 0n;
  const digits = group((negative ? -quantity : quantity).toString());
  return negative ? `-${digits}` : digits;
}

/** Lovelace as ada with two decimals: 12345678n -> "12.35". */
export function formatAda(lovelace: bigint): string {
  const cents = (lovelace + 5_000n) / 10_000n;
  const whole = cents / 100n;
  const fraction = (cents % 100n).toString().padStart(2, "0");
  return `${formatAmount(whole)}.${fraction}`;
}

/** Basis points as a percentage: 250 -> "2.5%". */
export function formatBps(bps: number): string {
  return `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

/** `part / total` as a percentage between 0 and 100. */
export function percentOf(part: bigint, total: bigint): number {
  if (total <= 0n) return 0;
  const p = Number((part * 10_000n) / total) / 100;
  return Math.min(100, Math.max(0, p));
}

/** A long hex string or address, shortened: "addr_test1qz…3x3lk9". */
export function shorten(value: string, head = 10, tail = 6): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** A duration in ms, roughly: "3 d 4 h", "12 min", "45 s". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  if (d > 0) return h > 0 ? `${d} d ${h} h` : `${d} d`;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return `${m} min`;
  return `${s} s`;
}

/** Parse a whole, positive amount typed by a user ("1,000" is accepted). Null if invalid. */
export function parseAmount(text: string): bigint | null {
  const clean = text.replace(/[,_\s]/g, "");
  if (!/^[0-9]{1,16}$/.test(clean)) return null;
  const value = BigInt(clean);
  return value > 0n ? value : null;
}
