"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useMemo, useState } from "react";

import { listAccounts, listTreasuries, registerTreasury } from "@/lib/api";
import { asParams, type Chain, fetchParams } from "@/lib/chain";
import { formatAda, formatAmount, formatTime, parseAmount, shorten } from "@/lib/format";
import { useChain, useLoad, useTx } from "@/lib/hooks";
import type { TreasuryDeploymentJson, TreasuryRecord } from "@/lib/types";
import { type ConnectedWallet, useWallet } from "@/lib/wallet";

import { Badge, Card, ErrorLine, Mono, Notice, Stat, TxStatus } from "./ui";

// The employer treasury (spec/treasury.md): payroll funds in a library smart
// wallet whose rules let money leave only into pay streams locked by the
// employer. Create one, deposit into it, and fund streams from it.

const UNITS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 } as const;
type Unit = keyof typeof UNITS;

/** After a stream ends, how long before the employer may recover what is unclaimed. */
const RECOVERY_DELAY_MS = 24 * 3_600_000;

/** Ada a stream output carries (the ledger minimum for an output with a datum, rounded up). */
const STREAM_LOVELACE = 2_000_000n;

/** Ada the treasury keeps (the wallet output's own minimum). */
const KEEP_LOVELACE = 2_000_000n;

type Holdings = { lovelace: bigint; tusd: bigint; members: string[]; threshold: number };

async function fetchHoldings(chain: Chain, deployment: TreasuryDeploymentJson, unit: string): Promise<Holdings> {
  const [state, settingsUtxo] = await Promise.all([
    chain.treasury.fetch(deployment),
    chain.treasury.fetchSettings(deployment),
  ]);
  const config = chain.offchain.decodeMemberSettings(settingsUtxo.output.plutusData ?? "");
  return { lovelace: state.lovelace, tusd: state.balance(unit), members: config.members, threshold: config.threshold };
}

export function TreasuryView() {
  const { chain, error: chainError } = useChain();
  const { wallet } = useWallet();
  const treasuries = useLoad(wallet ? () => listTreasuries(wallet.keyHash) : null, [wallet?.keyHash]);
  const [selectedId, setSelectedId] = useState("");

  const list = treasuries.data ?? [];
  const selected = list.find((t) => t.id === selectedId) ?? list[0] ?? null;

  return (
    <>
      <h1>Treasury</h1>
      <p className="lead">
        Keep payroll in a treasury that can only pay into pay streams. Money leaves it only as a stream to a
        worker&apos;s Pay Account, locked by you, so you can always recover what goes unclaimed. Anyone can deposit.
      </p>
      <ErrorLine message={chainError} />

      {!wallet && (
        <Card>
          <Notice>Connect your wallet to see or create your treasury.</Notice>
        </Card>
      )}

      {wallet && (
        <>
          <ErrorLine message={treasuries.error} />
          {list.length > 1 && (
            <div className="field">
              <label htmlFor="treasury">Treasury</label>
              <select id="treasury" value={selected?.id ?? ""} onChange={(e) => setSelectedId(e.target.value)}>
                {list.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} · {shorten(t.id, 8, 4)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {treasuries.data && list.length === 0 && chain && (
            <CreateTreasury chain={chain} wallet={wallet} onCreated={treasuries.reload} />
          )}
          {selected && chain && <TreasuryPanel key={selected.id} chain={chain} wallet={wallet} record={selected} />}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ create

type Pending = { settings: TreasuryDeploymentJson["settings"]; txHash: string };

const pendingKey = (keyHash: string) => `adelanto.treasury.pending.${keyHash}`;

function loadPending(keyHash: string): Pending | null {
  try {
    const raw = window.localStorage.getItem(pendingKey(keyHash));
    return raw ? (JSON.parse(raw) as Pending) : null;
  } catch {
    return null;
  }
}

function savePending(keyHash: string, pending: Pending | null) {
  try {
    if (pending) window.localStorage.setItem(pendingKey(keyHash), JSON.stringify(pending));
    else window.localStorage.removeItem(pendingKey(keyHash));
  } catch {
    // Storage may be unavailable (private window); the page still works in one sitting.
  }
}

function CreateTreasury({ chain, wallet, onCreated }: { chain: Chain; wallet: ConnectedWallet; onCreated: () => void }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [label, setLabel] = useState("Payroll treasury");
  const [maxFee, setMaxFee] = useState("3");
  const launch = useTx();
  const create = useTx(onCreated);

  useEffect(() => setPending(loadPending(wallet.keyHash)), [wallet.keyHash]);

  const feeAda = Number(maxFee);
  const feeOk = Number.isFinite(feeAda) && feeAda >= 0.5 && feeAda <= 10;
  const launched = pending !== null && (launch.state.phase === "idle" || launch.state.phase === "confirmed");

  async function launchMembers() {
    await launch.run("Set up the treasury's members", async () => {
      const { built, settings } = await chain.treasury.launchSettings(wallet.api, { applyDelay: 0 });
      await built.sign();
      await built.submit();
      const next = { settings, txHash: built.txHash };
      savePending(wallet.keyHash, next);
      setPending(next);
      return built.txHash;
    });
  }

  async function createWallet(event: FormEvent) {
    event.preventDefault();
    if (!pending || !feeOk) return;
    await create.run("Create the treasury", async () => {
      const { built, deployment } = await chain.treasury.create(wallet.api, pending.settings, {
        maxFee: Math.round(feeAda * 1_000_000),
      });
      await built.sign();
      await built.submit();
      await registerTreasury({ deployment, label, createTxHash: built.txHash });
      savePending(wallet.keyHash, null);
      return built.txHash;
    });
  }

  return (
    <Card title="Create a treasury">
      <p className="muted">
        Two transactions, each signed in your wallet. You become the treasury&apos;s admin and its only member (1 of 1).
      </p>
      <ol className="steps">
        <li>
          <strong>Set up members.</strong> A small Settings record that lists who may spend from the treasury.{" "}
          {pending ? (
            <Badge tone="good">Done</Badge>
          ) : (
            <button className="button small" onClick={launchMembers} disabled={launch.busy}>
              Set up members
            </button>
          )}
          <TxStatus state={launch.state} onDismiss={launch.reset} />
        </li>
        <li>
          <strong>Create the treasury.</strong> The wallet itself, with its spending rules.
          <form className="form" onSubmit={createWallet}>
            <div className="row">
              <div className="field">
                <label htmlFor="treasury-label">Name</label>
                <input id="treasury-label" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="treasury-fee">Fee cap (tADA)</label>
                <input
                  id="treasury-fee"
                  inputMode="decimal"
                  value={maxFee}
                  onChange={(e) => setMaxFee(e.target.value)}
                  style={{ width: 90 }}
                />
              </div>
              <button className="button" type="submit" disabled={!launched || !feeOk || create.busy}>
                Create treasury
              </button>
            </div>
            {!feeOk && <p className="error-text">Enter a fee cap from 0.5 to 10 tADA.</p>}
            {pending && !launched && (
              <p className="muted small-text">Waiting for the members&apos; record to be confirmed…</p>
            )}
          </form>
          <TxStatus state={create.state} onDismiss={create.reset} />
        </li>
      </ol>
    </Card>
  );
}

// ------------------------------------------------------------------ panel

function TreasuryPanel({ chain, wallet, record }: { chain: Chain; wallet: ConnectedWallet; record: TreasuryRecord }) {
  const { refreshBalance } = useWallet();
  const params = useLoad(() => fetchParams(chain), [chain]);
  const unit = params.data ? params.data.streamPolicyId + params.data.streamAssetName : null;
  const holdings = useLoad(unit ? () => fetchHoldings(chain, record.deployment, unit) : null, [unit, record.id]);
  const refresh = () => {
    holdings.reload();
    void refreshBalance();
  };

  const h = holdings.data;
  const isMember = h?.members.includes(wallet.keyHash) ?? false;
  const notFound = holdings.error !== null && /No treasury wallet|not on chain/.test(holdings.error);

  return (
    <>
      <Card
        title={record.label}
        actions={
          <button className="button small ghost" onClick={holdings.reload} disabled={holdings.loading}>
            {holdings.loading ? "Loading…" : "Refresh"}
          </button>
        }
      >
        {notFound ? (
          <Notice tone="warn">
            The treasury is not on chain yet. If you just created it, wait for the next block and refresh.
          </Notice>
        ) : (
          <ErrorLine message={holdings.error ?? (params.error && `Could not read Settings: ${params.error}`)} />
        )}
        <div className="stats">
          <Stat label="tUSD" value={h ? formatAmount(h.tusd) : "…"} hint="Payroll, paid out as streams" />
          <Stat label="tADA" value={h ? formatAda(h.lovelace) : "…"} hint="Stream deposits and fees" />
          <Stat
            label="Members"
            value={h ? `${h.threshold} of ${h.members.length}` : "…"}
            hint={isMember ? "You are a member" : h ? "You are not a member" : undefined}
          />
          <Stat label="Fee cap" value={`${formatAda(BigInt(record.deployment.maxFee))} tADA`} hint="Per transaction" />
        </div>
        <h3>What this treasury can do</h3>
        <ul className="rules">
          <li>Pay only into pay streams to a Pay Account, with you as the stream&apos;s locker.</li>
          <li>Pay its own transaction fee, up to the fee cap. Nothing is taken from the member who signs.</li>
          <li>Take deposits from anyone.</li>
        </ul>
        <p className="muted small-text">
          Address{" "}
          <a href={`${chain.config.explorer}/address/${record.address}`} target="_blank" rel="noreferrer">
            <Mono value={record.address} />
          </a>
          {record.createTxHash && (
            <>
              {" "}· created in{" "}
              <a href={`${chain.config.explorer}/transaction/${record.createTxHash}`} target="_blank" rel="noreferrer">
                <Mono value={record.createTxHash} />
              </a>
            </>
          )}
        </p>
      </Card>

      {!notFound && unit && params.data && (
        <>
          <Deposit chain={chain} wallet={wallet} record={record} unit={unit} onDone={refresh} />
          <FundStream
            chain={chain}
            wallet={wallet}
            record={record}
            holdings={h}
            isMember={isMember}
            policyId={params.data.streamPolicyId}
            assetName={params.data.streamAssetName}
            onDone={refresh}
          />
        </>
      )}
    </>
  );
}

function Deposit({
  chain,
  wallet,
  record,
  unit,
  onDone,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  record: TreasuryRecord;
  unit: string;
  onDone: () => void;
}) {
  const { balance } = useWallet();
  const [tusd, setTusd] = useState("1000");
  const [ada, setAda] = useState("20");
  const tx = useTx(onDone);

  const amount = tusd.trim() === "" || tusd.trim() === "0" ? 0n : parseAmount(tusd);
  const adaNumber = ada.trim() === "" ? 0 : Number(ada);
  const lovelace = Number.isFinite(adaNumber) && adaNumber >= 0 ? BigInt(Math.round(adaNumber * 1_000_000)) : null;
  const valid = amount !== null && lovelace !== null && (amount > 0n || lovelace > 0n);
  const short = balance !== null && amount !== null && amount > balance.tusd;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    const assets = [
      ...(amount! > 0n ? [{ unit, quantity: amount!.toString() }] : []),
      ...(lovelace! > 0n ? [{ unit: "lovelace", quantity: lovelace!.toString() }] : []),
    ];
    const what = [amount! > 0n && `${formatAmount(amount!)} tUSD`, lovelace! > 0n && `${formatAda(lovelace!)} tADA`]
      .filter(Boolean)
      .join(" and ");
    await tx.run(`Deposit ${what}`, async () => {
      const built = await chain.treasury.deposit(wallet.api, record.deployment, assets);
      await built.sign();
      await built.submit();
      return built.txHash;
    });
  }

  return (
    <Card title="Deposit">
      <form className="form" onSubmit={submit}>
        <div className="row">
          <div className="field">
            <label htmlFor="deposit-tusd">tUSD</label>
            <input id="deposit-tusd" inputMode="numeric" value={tusd} onChange={(e) => setTusd(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="deposit-ada">tADA</label>
            <input
              id="deposit-ada"
              inputMode="decimal"
              value={ada}
              onChange={(e) => setAda(e.target.value)}
              style={{ width: 90 }}
            />
          </div>
          <button className="button" type="submit" disabled={!valid || tx.busy}>
            Deposit
          </button>
        </div>
        {!valid && <p className="error-text">Enter a whole tUSD amount, a tADA amount, or both.</p>}
        {short && (
          <Notice tone="warn">
            Your wallet holds {formatAmount(balance!.tusd)} tUSD. tUSD is a test token minted by the protocol admin.
          </Notice>
        )}
        <p className="muted small-text">
          Each stream takes {formatAda(STREAM_LOVELACE)} tADA as its deposit, plus the fee, from the treasury&apos;s tADA.
        </p>
      </form>
      <TxStatus state={tx.state} onDismiss={tx.reset} />
    </Card>
  );
}

function FundStream({
  chain,
  wallet,
  record,
  holdings,
  isMember,
  policyId,
  assetName,
  onDone,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  record: TreasuryRecord;
  holdings: Holdings | null;
  isMember: boolean;
  policyId: string;
  assetName: string;
  onDone: () => void;
}) {
  const accounts = useLoad(() => listAccounts(), []);
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState("500");
  const [duration, setDuration] = useState("60");
  const [unit, setUnit] = useState<Unit>("minutes");
  const tx = useTx(onDone);

  const total = parseAmount(amount);
  const length = Number(duration);
  const durationOk = Number.isFinite(length) && length > 0 && length * UNITS[unit] <= 5 * 365 * 86_400_000;
  const selected = accounts.data?.find((a) => a.id === accountId);
  const adaNeeded = KEEP_LOVELACE + STREAM_LOVELACE + BigInt(record.deployment.maxFee);
  const shortTusd = holdings !== null && total !== null && holdings.tusd < total;
  const shortAda = holdings !== null && holdings.lovelace < adaNeeded;
  const labels = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a.label])), [accounts.data]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || total === null || !durationOk) return;
    await tx.run(`Stream ${formatAmount(total)} tUSD from the treasury to ${selected.label}`, async () => {
      const account = chain.adelanto.account(asParams(selected.params));
      const start = await chain.adelanto.now();
      const end = start + Math.round(length * UNITS[unit]);
      const built = await chain.treasury.fundStream(wallet.api, record.deployment, {
        accountHash: account.hash,
        policyId,
        assetName,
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

  return (
    <Card title="Fund a stream">
      {holdings && !isMember && (
        <Notice tone="warn">Only a member of this treasury can fund streams from it, and your wallet is not one.</Notice>
      )}
      <form className="form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="fund-account">Pay Account</label>
          <select id="fund-account" value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
            <option value="">{accounts.data?.length === 0 ? "No registered accounts yet" : "Choose an account…"}</option>
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {labels.get(a.id)} · {shorten(a.id, 8, 4)} (worker {shorten(a.params.owner, 6, 4)})
              </option>
            ))}
          </select>
          <ErrorLine message={accounts.error} />
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="fund-amount">Amount (tUSD)</label>
            <input id="fund-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="fund-duration">Duration</label>
            <input
              id="fund-duration"
              inputMode="decimal"
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              style={{ width: 90 }}
            />
          </div>
          <div className="field">
            <label htmlFor="fund-unit">&nbsp;</label>
            <select id="fund-unit" value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </div>
          <button
            className="button"
            type="submit"
            disabled={!isMember || !selected || total === null || !durationOk || shortTusd || tx.busy}
          >
            Fund stream
          </button>
        </div>
        {total === null && <p className="error-text">Enter a whole, positive amount.</p>}
        {!durationOk && <p className="error-text">Enter a positive duration of at most five years.</p>}
        {shortTusd && (
          <Notice tone="warn">The treasury holds {formatAmount(holdings!.tusd)} tUSD. Deposit more first.</Notice>
        )}
        {shortAda && (
          <Notice tone="warn">
            The treasury holds {formatAda(holdings!.lovelace)} tADA; a stream needs about {formatAda(adaNeeded)} (its
            deposit, the fee, and what the treasury keeps). Deposit some tADA first.
          </Notice>
        )}
        {durationOk && (
          <p className="muted small-text">
            Ends about {formatTime(Date.now() + length * UNITS[unit])}. The treasury pays the stream, its{" "}
            {formatAda(STREAM_LOVELACE)} tADA deposit and the fee; your wallet only signs and backs the transaction with
            collateral (a UTxO of at least 5 tADA). Funded streams appear with your others on the{" "}
            <Link href="/employer">Employer</Link> page.
          </p>
        )}
      </form>
      <TxStatus state={tx.state} onDismiss={tx.reset} />
    </Card>
  );
}
