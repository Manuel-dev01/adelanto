"use client";

import Link from "next/link";
import { type FormEvent, useMemo, useState } from "react";

import { listAccounts } from "@/lib/api";
import { asParams, type Chain, fetchAllStreams } from "@/lib/chain";
import { formatAmount, formatTime, parseAmount, shorten } from "@/lib/format";
import { useChain, useLoad, useNow, useSettings } from "@/lib/hooks";
import { useWallet } from "@/lib/wallet";

import { ConnectCard } from "./connect";
import { DemoFund } from "./demo";
import { type Asset, StreamList, streamFigures } from "./streams";
import { formatDecimal } from "./ticker";
import { TxProgress, useTxFlow } from "./tx";
import { ErrorLine, Notice, PageHead, Stat } from "./ui";

export const UNITS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 } as const;
export type Unit = keyof typeof UNITS;

/** After a stream ends, how long before the employer may recover what is unclaimed. */
const RECOVERY_DELAY_MS = 24 * 3_600_000;

/** "They'll earn" preview: per day and per hour, from the schedule. */
export function RatePreview({ total, ms }: { total: bigint | null; ms: number | null }) {
  const ok = total !== null && ms !== null && ms > 0;
  const day = ok ? (Number(total) / ms!) * 86_400_000 : 0;
  return (
    <div className="note-box">
      <span className="small strong">They&apos;ll earn</span>
      <div className="line">
        <span>Per day</span>
        <strong className="num">{ok ? `${formatDecimal(day, 2)} tUSD` : "—"}</strong>
      </div>
      <div className="line">
        <span>Per hour</span>
        <strong className="num">{ok ? `${formatDecimal(day / 24, 2)} tUSD` : "—"}</strong>
      </div>
      <span className="small">Paid out second by second; withdrawals are in whole tUSD.</span>
    </div>
  );
}

export function EmployerView() {
  const { chain, error: chainError } = useChain();
  const { wallet, balance } = useWallet();
  const accounts = useLoad(() => listAccounts(), []);
  const params = useSettings(chain);
  const streams = useLoad(chain && wallet ? () => fetchAllStreams(chain) : null, [chain, wallet?.keyHash]);
  const flow = useTxFlow(streams.reload);
  // Refresh reads the registered accounts too: a worker may have opened one since.
  const refresh = () => Promise.all([streams.reload(), accounts.reload(), params.reload()]);

  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState("1000");
  const [duration, setDuration] = useState("60");
  const [unit, setUnit] = useState<Unit>("minutes");

  const mine = useMemo(
    () =>
      (streams.data ?? []).filter(
        (s) => wallet && s.datum.locker.kind === "key" && s.datum.locker.hash === wallet.keyHash,
      ),
    [streams.data, wallet],
  );

  const labels = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a.label])), [accounts.data]);
  const total = parseAmount(amount);
  const length = Number(duration);
  const durationOk = Number.isFinite(length) && length > 0 && length * UNITS[unit] <= 5 * 365 * 86_400_000;
  const selected = accounts.data?.find((a) => a.id === accountId);
  const short = total !== null && balance !== null && balance.tusd < total;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!chain || !wallet || !params.data || !selected || total === null || !durationOk) return;
    const p = params.data;
    await flow.run(`Start a ${formatAmount(total)} tUSD stream to ${selected.label}`, async ({ signing }) => {
      const account = chain.adelanto.account(asParams(selected.params));
      const start = await chain.adelanto.now();
      const end = start + Math.round(length * UNITS[unit]);
      const built = await chain.adelanto.stream(wallet.api, {
        accountHash: account.hash,
        asset: p,
        total,
        startTime: start,
        endTime: end,
        recoveryTime: end + RECOVERY_DELAY_MS,
      });
      signing(built);
      await built.sign();
      await built.submit();
      return built.txHash;
    });
  }

  const asset: Asset | null = params.data
    ? { policyId: params.data.streamPolicyId, assetName: params.data.streamAssetName }
    : null;

  return (
    <div className="page">
      <PageHead
        eyebrow="Employer"
        title="Pay your team"
        lead="Stream tUSD to a worker's Pay Account. Pay is earned second by second until the end of the period; from a day after the end, you may take back whatever the worker has not withdrawn (not available in this app yet)."
      />
      <ErrorLine message={chainError} />
      {!wallet && <ConnectCard why="Connect your wallet to start pay streams and follow them." />}
      <DemoFund />

      {wallet && chain && asset && streams.data && (
        <TeamStats chain={chain} streams={mine} asset={asset} tusd={balance?.tusd ?? null} />
      )}

      {wallet && (
        <div className="grid-employer">
          <section className="card" aria-labelledby="new-stream">
            <header className="card-head">
              <h2 id="new-stream">Start a pay stream</h2>
            </header>
            <form className="card-body stack" onSubmit={submit}>
              <div className="field">
                <label htmlFor="account">Worker&apos;s Pay Account</label>
                <select id="account" value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
                  <option value="">
                    {accounts.data?.length === 0 ? "No registered accounts yet" : "Choose an account…"}
                  </option>
                  {(accounts.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} · {shorten(a.id, 8, 4)} (worker {shorten(a.params.owner, 6, 4)})
                    </option>
                  ))}
                </select>
                <span className="hint">
                  Workers open a Pay Account on the <Link href="/worker">Worker</Link> page; it is listed here once open.{" "}
                  <button type="button" className="btn-link" onClick={accounts.reload} disabled={accounts.loading}>
                    {accounts.loading ? "Loading…" : "Refresh the list"}
                  </button>
                </span>
                <ErrorLine message={accounts.error} />
              </div>
              <div className="field-grid">
                <div className="field">
                  <label htmlFor="amount">Amount (tUSD)</label>
                  <input id="amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="duration">Duration</label>
                  <div className="input-pair">
                    <input
                      id="duration"
                      inputMode="decimal"
                      value={duration}
                      onChange={(e) => setDuration(e.target.value)}
                    />
                    <select aria-label="Duration unit" value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
                      <option value="minutes">minutes</option>
                      <option value="hours">hours</option>
                      <option value="days">days</option>
                    </select>
                  </div>
                </div>
              </div>
              {total === null && <p className="error-text">Enter a whole, positive amount.</p>}
              {!durationOk && <p className="error-text">Enter a positive duration of at most five years.</p>}
              <RatePreview total={total} ms={durationOk ? length * UNITS[unit] : null} />
              {short && (
                <Notice tone="warn">
                  Your wallet holds {formatAmount(balance!.tusd)} tUSD, less than {formatAmount(total!)}. tUSD is a test
                  token minted by the protocol admin.
                </Notice>
              )}
              {durationOk && (
                <p className="muted small">
                  Ends about {formatTime(Date.now() + length * UNITS[unit])}; a day later you may take back unclaimed
                  pay (not available in this app yet). The full amount leaves your wallet now, and the stream also holds
                  2 tADA (the ledger&apos;s minimum for an output with a datum).
                </p>
              )}
              <ErrorLine
                message={params.error && `Could not read the protocol settings: ${params.error}`}
                onRetry={() => void params.reload()}
              />
              <button
                className="btn btn-primary btn-lg"
                type="submit"
                disabled={!chain || !params.data || !selected || total === null || !durationOk || flow.busy}
              >
                {total !== null ? `Start ${formatAmount(total)} tUSD stream` : "Start stream"}
              </button>
              <TxProgress flow={flow} />
            </form>
          </section>

          <section className="card" aria-labelledby="your-streams">
            <header className="card-head">
              <h2 id="your-streams">Your streams</h2>
              <span className="row-icon">
                <span className="muted small">{mine.length}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={refresh} disabled={streams.loading}>
                  {streams.loading ? "Loading…" : "Refresh"}
                </button>
              </span>
            </header>
            <ErrorLine message={streams.error} />
            {chain && asset && streams.data && (
              <StreamList
                chain={chain}
                streams={mine}
                asset={asset}
                accountLabel={(h) => labels.get(h)}
                empty={
                  <>
                    <strong>No running streams</strong>
                    <span className="muted">
                      Start one and your worker sees their pay arrive every second, ready to withdraw whenever they like.
                      A stream withdrawn in full is no longer listed.
                    </span>
                  </>
                }
              />
            )}
            <div className="card-foot small muted">
              {/* One item, so the row's spacing does not pull the sentence apart around the link. */}
              <span>
                Workers withdraw and take advances on their own. You never need to approve anything after the stream
                starts. Streams funded from your <Link href="/treasury">treasury</Link> are listed here too.
              </span>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function TeamStats({
  chain,
  streams,
  asset,
  tusd,
}: {
  chain: Chain;
  streams: Parameters<typeof StreamList>[0]["streams"];
  asset: Asset;
  tusd: bigint | null;
}) {
  const now = useNow(1000);
  let active = 0;
  let streaming = 0n;
  let earned = 0n;
  for (const s of streams) {
    const f = streamFigures(chain, s, asset, now);
    earned += f.vested;
    if (now >= s.datum.startTime && now < s.datum.endTime) {
      active += 1;
      streaming += f.total;
    }
  }
  return (
    <div className="stat-grid">
      <Stat label="Streaming now" value={`${formatAmount(streaming)} tUSD`} hint={`${active} active stream${active === 1 ? "" : "s"}`} />
      <Stat label="Earned by your team" value={`${formatAmount(earned)} tUSD`} hint="across all your streams" />
      <Stat label="Your balance" value={tusd !== null ? `${formatAmount(tusd)} tUSD` : "…"} hint="in this wallet" />
    </div>
  );
}
