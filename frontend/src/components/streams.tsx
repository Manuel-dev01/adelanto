"use client";

import type { Stream } from "adelanto-off-chain";
import type { ReactNode } from "react";

import { type Chain, explorerTx, streamTotal } from "@/lib/chain";
import { formatAmount, formatDuration, percentOf, shorten } from "@/lib/format";
import { useNow } from "@/lib/hooks";

import { Buildings, WaveSine } from "./icons";
import type { Schedule } from "./ticker";
import { formatDecimal } from "./ticker";
import { Badge, Progress, TxLink } from "./ui";

// Pay streams. Vested and claimed amounts are recomputed every second with
// the library's own `vestedQuantity`, the function the vesting validator uses.

export type Asset = { policyId: string; assetName: string };

export type StreamFigures = {
  total: bigint;
  held: bigint;
  vested: bigint;
  /** total - held: what left the stream already. */
  claimed: bigint;
  /** What could be claimed now: vested - claimed. */
  claimable: bigint;
};

export function streamFigures(chain: Chain, stream: Stream, asset: Asset, now: number): StreamFigures {
  const total = streamTotal(stream, asset.policyId, asset.assetName);
  const unit = chain.offchain.unitOf(asset.policyId, asset.assetName);
  const held = chain.offchain.quantityOf(stream.utxo, unit);
  const vested = chain.library.vestedQuantity(total, stream.datum.startTime, stream.datum.endTime, now);
  const claimed = total > held ? total - held : 0n;
  const claimable = vested > claimed ? vested - claimed : 0n;
  return { total, held, vested, claimed, claimable };
}

/** Each stream's linear schedule, for the live ticker. */
export function schedulesOf(streams: Stream[], asset: Asset): Schedule[] {
  return streams.map((s) => ({
    total: Number(streamTotal(s, asset.policyId, asset.assetName)),
    start: s.datum.startTime,
    end: s.datum.endTime,
  }));
}

export function shortDate(ms: number, withTime = false): string {
  return new Date(ms).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

/** "Dec 3 → Jan 2", with times when the stream is shorter than two days. */
export function period(stream: Stream): string {
  const { startTime, endTime } = stream.datum;
  const withTime = endTime - startTime < 2 * 86_400_000;
  return `${shortDate(startTime, withTime)} → ${shortDate(endTime, withTime)}`;
}

export function streamStatus(stream: Stream, now: number): { text: string; tone: "info" | "good" | "neutral" | "warn" } {
  const { startTime, endTime, recoveryTime } = stream.datum;
  if (now < startTime) return { text: `Starts in ${formatDuration(startTime - now)}`, tone: "info" };
  if (now < endTime) return { text: `Ends in ${formatDuration(endTime - now)}`, tone: "good" };
  if (now < recoveryTime) return { text: "Fully earned", tone: "neutral" };
  // The stream contract lets its locker take back what is unclaimed from now on.
  return { text: "Employer may take back", tone: "warn" };
}

/** Pay per day, from the schedule, for display. */
export function perDay(total: bigint, stream: Stream): string {
  const days = (stream.datum.endTime - stream.datum.startTime) / 86_400_000;
  return days > 0 ? formatDecimal(Number(total) / days, 2) : formatAmount(total);
}

function lockerText(stream: Stream): string {
  const locker = stream.datum.locker;
  return `${locker.kind === "key" ? "Employer key" : "Employer script"} ${shorten(locker.hash, 6, 4)}`;
}

/**
 * The streams of one account (worker view) or of one employer (employer
 * view, with `accountLabel` naming each stream's Pay Account).
 */
export function StreamList({
  chain,
  streams,
  asset,
  accountLabel,
  empty,
}: {
  chain: Chain;
  streams: Stream[];
  asset: Asset;
  accountLabel?: (hash: string) => string | undefined;
  empty?: ReactNode;
}) {
  const now = useNow(1000);
  if (streams.length === 0) return <div className="empty">{empty ?? "No pay streams yet."}</div>;
  const sorted = [...streams].sort((a, b) => b.datum.startTime - a.datum.startTime);
  return (
    <ul className="item-list">
      {sorted.map((s) => {
        const f = streamFigures(chain, s, asset, now);
        const key = `${s.utxo.input.txHash}#${s.utxo.input.outputIndex}`;
        const hash = s.datum.beneficiary.hash;
        const status = streamStatus(s, now);
        const name = accountLabel ? (accountLabel(hash) ?? "Unregistered account") : "Pay stream";
        return (
          <li key={key} className="item">
            <span className="tile tile-info" aria-hidden="true">
              {accountLabel ? <WaveSine size={20} /> : <Buildings size={20} />}
            </span>
            <div className="item-main">
              <div className="item-row">
                <strong>{name}</strong>
                <span className="num strong">{formatAmount(f.total)} tUSD</span>
              </div>
              <div className="item-row muted small">
                <span>{accountLabel ? <span className="mono">{shorten(hash, 8, 4)}</span> : lockerText(s)}</span>
                <span>
                  {perDay(f.total, s)} tUSD/day · {period(s)}
                </span>
              </div>
              <Progress value={percentOf(f.vested, f.total)} label={`${name}: share earned`} />
              <div className="item-row small">
                <span className="muted">
                  Earned <span className="num">{formatAmount(f.vested)}</span> · Withdrawn{" "}
                  <span className="num">{formatAmount(f.claimed)}</span>
                </span>
                <Badge tone={status.tone}>{status.text}</Badge>
              </div>
              {now >= s.datum.endTime && f.held > 0n && (
                <span className="small muted">
                  {now < s.datum.recoveryTime ? "After" : "Since"} {shortDate(s.datum.recoveryTime, true)}{" "}
                  {accountLabel
                    ? "you may take back what is unclaimed (not available in this app yet)."
                    : "the employer may take back what is unclaimed."}
                </span>
              )}
              <div className="item-row small">
                <span />
                <TxLink url={explorerTx(chain.config, s.utxo.input.txHash)} label="Latest transaction" />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
