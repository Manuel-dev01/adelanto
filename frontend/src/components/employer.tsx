"use client";

import { type FormEvent, useMemo, useState } from "react";

import { listAccounts } from "@/lib/api";
import { asParams, fetchAllStreams, fetchParams } from "@/lib/chain";
import { formatAmount, formatTime, parseAmount, shorten } from "@/lib/format";
import { useChain, useLoad, useTx } from "@/lib/hooks";
import { useWallet } from "@/lib/wallet";

import { StreamTable } from "./streams";
import { Card, ErrorLine, Notice, TxStatus } from "./ui";

const UNITS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 } as const;
type Unit = keyof typeof UNITS;

/** After a stream ends, how long before the employer may recover what is unclaimed. */
const RECOVERY_DELAY_MS = 24 * 3_600_000;

export function EmployerView() {
  const { chain, error: chainError } = useChain();
  const { wallet, balance, refreshBalance } = useWallet();
  const accounts = useLoad(() => listAccounts(), []);
  const params = useLoad(chain ? () => fetchParams(chain) : null, [chain]);
  const streams = useLoad(chain && wallet ? () => fetchAllStreams(chain) : null, [chain, wallet?.keyHash]);
  const tx = useTx(() => {
    streams.reload();
    void refreshBalance();
  });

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
    await tx.run(`Stream ${formatAmount(total)} tUSD to ${selected.label}`, async () => {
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
      await built.sign();
      await built.submit();
      return built.txHash;
    });
  }

  const asset = params.data
    ? { policyId: params.data.streamPolicyId, assetName: params.data.streamAssetName }
    : null;

  return (
    <>
      <h1>Employer</h1>
      <p className="lead">
        Stream tUSD to a worker&apos;s Pay Account. Pay vests linearly from now until the end of the period; one day
        after the end you can recover whatever the worker has not claimed.
      </p>
      <ErrorLine message={chainError} />

      <Card title="New stream">
        {!wallet && <Notice>Connect your wallet to create a stream.</Notice>}
        <form className="form" onSubmit={submit}>
          <div className="field">
            <label htmlFor="account">Pay Account</label>
            <select id="account" value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
              <option value="">{accounts.data?.length === 0 ? "No registered accounts yet" : "Choose an account…"}</option>
              {(accounts.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label} · {shorten(a.id, 8, 4)} (worker {shorten(a.params.owner, 6, 4)})
                </option>
              ))}
            </select>
            <ErrorLine message={accounts.error} />
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="amount">Amount (tUSD)</label>
              <input id="amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="duration">Duration</label>
              <input id="duration" inputMode="decimal" value={duration} onChange={(e) => setDuration(e.target.value)} style={{ width: 90 }} />
            </div>
            <div className="field">
              <label htmlFor="unit">&nbsp;</label>
              <select id="unit" value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
                <option value="days">days</option>
              </select>
            </div>
            <button
              className="button"
              type="submit"
              disabled={!wallet || !chain || !params.data || !selected || total === null || !durationOk || tx.busy}
            >
              Create stream
            </button>
          </div>
          {total === null && <p className="error-text">Enter a whole, positive amount.</p>}
          {!durationOk && <p className="error-text">Enter a positive duration of at most five years.</p>}
          {short && (
            <Notice tone="warn">
              Your wallet holds {formatAmount(balance!.tusd)} tUSD, less than {formatAmount(total!)}. tUSD is a test token
              minted by the protocol admin.
            </Notice>
          )}
          {durationOk && (
            <p className="muted small-text">
              Ends about {formatTime(Date.now() + length * UNITS[unit])}; unclaimed pay becomes recoverable a day later.
              The stream output also holds 2 tADA (the ledger&apos;s minimum for an output with a datum).
            </p>
          )}
          <ErrorLine message={params.error && `Could not read Settings: ${params.error}`} />
        </form>
        <TxStatus state={tx.state} onDismiss={tx.reset} />
      </Card>

      <Card
        title="Your streams"
        actions={
          <button className="button small ghost" onClick={streams.reload} disabled={!wallet || streams.loading}>
            {streams.loading ? "Loading…" : "Refresh"}
          </button>
        }
      >
        {!wallet && <p className="muted">Connect your wallet to see the streams you created.</p>}
        <ErrorLine message={streams.error} />
        {wallet && chain && asset && streams.data && (
          <StreamTable chain={chain} streams={mine} asset={asset} accountLabel={(h) => labels.get(h)} />
        )}
      </Card>
    </>
  );
}
