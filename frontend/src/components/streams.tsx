"use client";

import type { Stream } from "adelanto-off-chain";

import { type Chain, explorerTx, streamTotal } from "@/lib/chain";
import { formatAmount, formatDuration, formatTime, percentOf } from "@/lib/format";
import { useNow } from "@/lib/hooks";

import { Badge, Mono, Progress, TxLink } from "./ui";

// Streams with a live ticker: what has vested is recomputed every second
// with the library's own `vestedQuantity`, the function the vesting validator
// uses.

type Asset = { policyId: string; assetName: string };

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

function streamStatus(stream: Stream, now: number) {
  if (now < stream.datum.startTime) return <Badge tone="info">Starts in {formatDuration(stream.datum.startTime - now)}</Badge>;
  if (now < stream.datum.endTime) return <Badge tone="good">Vesting · {formatDuration(stream.datum.endTime - now)} left</Badge>;
  if (now < stream.datum.recoveryTime) return <Badge>Fully vested</Badge>;
  return <Badge tone="warn">Recoverable by employer</Badge>;
}

/** Live "earned so far" across a list of streams. */
export function EarnedTicker({ chain, streams, asset }: { chain: Chain; streams: Stream[]; asset: Asset }) {
  const now = useNow(1000);
  const sum = streams.reduce(
    (acc, s) => {
      const f = streamFigures(chain, s, asset, now);
      return { vested: acc.vested + f.vested, total: acc.total + f.total, claimable: acc.claimable + f.claimable };
    },
    { vested: 0n, total: 0n, claimable: 0n },
  );
  return (
    <div>
      <div className="stat-label">Earned so far</div>
      <div className="ticker" aria-live="off">
        {formatAmount(sum.vested)} <span className="small-text">/ {formatAmount(sum.total)} tUSD</span>
      </div>
      <Progress value={percentOf(sum.vested, sum.total)} label="Earned so far" />
      <p className="muted small-text">Claimable now: {formatAmount(sum.claimable)} tUSD</p>
    </div>
  );
}

export function StreamTable({
  chain,
  streams,
  asset,
  accountLabel,
}: {
  chain: Chain;
  streams: Stream[];
  asset: Asset;
  /** Shows an Account column with this label for each stream's beneficiary. */
  accountLabel?: (hash: string) => string | undefined;
}) {
  const now = useNow(1000);
  if (streams.length === 0) return <p className="muted">No streams yet.</p>;
  const sorted = [...streams].sort((a, b) => b.datum.startTime - a.datum.startTime);
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {accountLabel && <th>Account</th>}
            <th>Period</th>
            <th className="num">Total</th>
            <th className="num">Vested</th>
            <th className="num">Claimed</th>
            <th style={{ minWidth: 140 }}>Progress</th>
            <th>Status</th>
            <th>UTxO</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((s) => {
            const f = streamFigures(chain, s, asset, now);
            const key = `${s.utxo.input.txHash}#${s.utxo.input.outputIndex}`;
            const hash = s.datum.beneficiary.hash;
            return (
              <tr key={key}>
                {accountLabel && <td>{accountLabel(hash) ?? <Mono value={hash} />}</td>}
                <td className="small-text">
                  {formatTime(s.datum.startTime)}
                  <br />→ {formatTime(s.datum.endTime)}
                </td>
                <td className="num">{formatAmount(f.total)}</td>
                <td className="num">{formatAmount(f.vested)}</td>
                <td className="num">{formatAmount(f.claimed)}</td>
                <td>
                  <Progress value={percentOf(f.vested, f.total)} label="Vested" />
                  <span className="muted small-text">
                    {percentOf(f.vested, f.total).toFixed(1)}% vested · {percentOf(f.claimed, f.total).toFixed(1)}% claimed
                  </span>
                </td>
                <td>{streamStatus(s, now)}</td>
                <td>
                  <TxLink url={explorerTx(chain.config, s.utxo.input.txHash)} hash={s.utxo.input.txHash} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
