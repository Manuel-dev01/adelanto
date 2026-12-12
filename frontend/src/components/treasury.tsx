"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useMemo, useState } from "react";

import { listAccounts, listTreasuries, registerTreasury, sendWithRetry, type SignedChange } from "@/lib/api";
import { asParams, type Chain } from "@/lib/chain";
import { errorMessage, plainError } from "@/lib/errors";
import { formatAda, formatAmount, formatTime, parseAmount, shorten } from "@/lib/format";
import { useChain, useLoad, useSettings } from "@/lib/hooks";
import { signChange } from "@/lib/sign";
import type { TreasuryDeploymentJson, TreasuryRecord } from "@/lib/types";
import { type ConnectedWallet, useWallet } from "@/lib/wallet";

import { ConnectCard } from "./connect";
import { RatePreview, type Unit, UNITS } from "./employer";
import { CheckCircle, ShieldCheck as ShieldIcon } from "./icons";
import { TxProgress, useTxFlow } from "./tx";
import { Badge, Card, ErrorLine, Notice, PageHead, Skeleton, Stat, Steps, TxLink } from "./ui";

// The employer treasury (spec/treasury.md): payroll funds in a library smart
// wallet whose rules let money leave only into pay streams locked by the
// employer. Create one, deposit into it, and fund streams from it.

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
    <div className="page">
      <PageHead
        eyebrow="Employer"
        title="Treasury"
        lead="Keep payroll in a treasury that can only pay into pay streams. Money leaves it only as a stream to a worker's Pay Account, locked by you, so from a day after a stream ends you may take back what goes unclaimed (not available in this app yet). Anyone can deposit."
      />
      <ErrorLine message={chainError} />

      {!wallet && <ConnectCard why="Connect your wallet to see or create your treasury." />}

      {wallet && (
        <>
          <ErrorLine message={treasuries.error} />
          {!treasuries.data && !treasuries.error && <Skeleton lines={4} />}
          {list.length > 1 && (
            <div className="field field-inline">
              <label htmlFor="treasury">Treasury shown</label>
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
    </div>
  );
}

// ------------------------------------------------------------------ create

type Pending = {
  settings: TreasuryDeploymentJson["settings"];
  txHash: string;
  /** The treasury, once created on chain, until it is listed here (`saved`: its record is, awaiting the confirmation). */
  created?: { deployment: TreasuryDeploymentJson; createTxHash: string; label: string; saved?: boolean };
};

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

function CreateTreasury({ chain, wallet, onCreated }: { chain: Chain; wallet: ConnectedWallet; onCreated: () => unknown }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [label, setLabel] = useState("Payroll treasury");
  const [maxFee, setMaxFee] = useState("3");
  const launch = useTxFlow();
  // The list is read again only once the creation is confirmed: listing it
  // earlier would replace this card, and its progress, with a treasury the
  // chain does not show yet.
  const create = useTxFlow(() => {
    const now = loadPending(wallet.keyHash);
    if (now?.created?.saved) savePending(wallet.keyHash, null);
    return onCreated();
  });

  useEffect(() => setPending(loadPending(wallet.keyHash)), [wallet.keyHash]);

  const feeAda = Number(maxFee);
  const feeOk = Number.isFinite(feeAda) && feeAda >= 0.5 && feeAda <= 10;
  const launched = pending !== null && (launch.state.phase === "idle" || launch.state.phase === "confirmed");

  async function launchMembers() {
    await launch.run("Set up the treasury's members", async ({ signing }) => {
      const { built, settings } = await chain.treasury.launchSettings(wallet.api, { applyDelay: 0 });
      signing(built);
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
    await create.run("Create the treasury", async ({ signing, confirming }) => {
      const { built, deployment } = await chain.treasury.create(wallet.api, pending.settings, {
        maxFee: Math.round(feeAda * 1_000_000),
      });
      // Listing the treasury is signed by the employer, before the transaction.
      confirming();
      const listing = await signChange(wallet, registerTreasury({ deployment, label, createTxHash: built.txHash }));
      signing(built);
      await built.sign();
      await built.submit();
      // The treasury exists from here on: a failure to save its record must
      // not read as a failed transaction, nor invite creating a second one.
      const created = { deployment, createTxHash: built.txHash, label };
      const next = { ...pending, created };
      savePending(wallet.keyHash, next);
      setPending(next);
      await save(created, listing, false);
      return built.txHash;
    });
  }

  /**
   * Save the created treasury's record: with the change signed before the
   * transaction, or a new signature. `show` lists it at once (Save again);
   * during the creation the list waits for the confirmation instead.
   */
  async function save(created: NonNullable<Pending["created"]>, signed?: SignedChange<TreasuryRecord>, show = true) {
    setSaving(true);
    setSaveError(null);
    try {
      await sendWithRetry(
        signed ??
          (await signChange(
            wallet,
            registerTreasury({ deployment: created.deployment, label: created.label, createTxHash: created.createTxHash }),
          )),
      );
      const next: Pending = { ...(loadPending(wallet.keyHash) ?? pending!), created: { ...created, saved: true } };
      if (show) {
        savePending(wallet.keyHash, null);
        void onCreated();
      } else {
        savePending(wallet.keyHash, next);
      }
      setPending(next);
    } catch (error) {
      setSaveError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const created = pending?.created ?? null;

  return (
    <section className="card split-card" aria-labelledby="create-title">
      <div className="split-main stack">
        <span className="badge badge-info self-start">One-time setup</span>
        <h2 id="create-title" className="display-md">
          Create a treasury
        </h2>
        <p className="lead">
          Two transactions, each signed in your wallet. You become the treasury&apos;s admin and its only member (1 of 1).
        </p>
        <Steps
          items={[
            {
              label: "Set up members",
              state: pending ? "done" : "current",
              status: pending ? "done" : "first",
            },
            {
              label: "Create the treasury",
              state: create.state.phase === "confirmed" ? "done" : pending ? "current" : "todo",
              status: pending && create.state.phase !== "confirmed" ? (launched ? "your turn" : "waiting") : undefined,
            },
          ]}
        />
        <div className="stack-sm">
          <h3>1 · Set up members</h3>
          <p className="muted">A small Settings record that lists who may spend from the treasury.</p>
          {pending ? (
            <Badge tone="good">Done</Badge>
          ) : (
            <button type="button" className="btn btn-primary self-start" onClick={launchMembers} disabled={launch.busy}>
              Set up members
            </button>
          )}
          <TxProgress flow={launch} />
        </div>
        <form className="stack-sm" onSubmit={createWallet}>
          <h3>2 · Create the treasury</h3>
          <p className="muted">The wallet itself, with its spending rules.</p>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="treasury-label">Name</label>
              <input id="treasury-label" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="treasury-fee">Fee cap (tADA)</label>
              <input id="treasury-fee" inputMode="decimal" value={maxFee} onChange={(e) => setMaxFee(e.target.value)} />
            </div>
          </div>
          {!feeOk && <p className="error-text">Enter a fee cap from 0.5 to 10 tADA.</p>}
          {pending && !launched && <p className="muted small">Waiting for the members&apos; record to be confirmed…</p>}
          {created?.saved ? (
            <p className="muted small">Saved. It is listed here as soon as the transaction is confirmed.</p>
          ) : created ? (
            <Notice tone="warn">
              The treasury was created on chain but not saved here{saveError ? `: ${plainError(saveError).text}` : "."}{" "}
              <button
                type="button"
                className="btn-link"
                onClick={() => void save(created)}
                disabled={saving || create.state.phase === "working"}
              >
                {saving ? "Saving…" : "Save again"}
              </button>
            </Notice>
          ) : (
            <button className="btn btn-primary self-start" type="submit" disabled={!launched || !feeOk || create.busy}>
              Create treasury
            </button>
          )}
          <TxProgress flow={create} />
        </form>
      </div>
      <div className="split-side">
        <span className="side-title">What this treasury can do</span>
        <TreasuryRules />
      </div>
    </section>
  );
}

function TreasuryRules() {
  return (
    <ul className="rules">
      <li>
        <ShieldIcon size={18} aria-hidden="true" /> Pay only into pay streams to a Pay Account, with you as the
        stream&apos;s locker.
      </li>
      <li>
        <ShieldIcon size={18} aria-hidden="true" /> Pay its own transaction fee, up to the fee cap. Nothing is taken from
        the member who signs.
      </li>
      <li>
        <CheckCircle size={18} aria-hidden="true" /> Take deposits from anyone.
      </li>
    </ul>
  );
}

// ------------------------------------------------------------------ panel

function TreasuryPanel({ chain, wallet, record }: { chain: Chain; wallet: ConnectedWallet; record: TreasuryRecord }) {
  const { refreshBalance } = useWallet();
  const params = useSettings(chain);
  const unit = params.data ? params.data.streamPolicyId + params.data.streamAssetName : null;
  const holdings = useLoad(unit ? () => fetchHoldings(chain, record.deployment, unit) : null, [unit, record.id]);
  // Bumped by Refresh, so the stream form reads the registered accounts again too.
  const [round, setRound] = useState(0);
  const refresh = () => {
    setRound((r) => r + 1);
    return Promise.all([holdings.reload(), refreshBalance(), params.reload()]);
  };

  const h = holdings.data;
  const isMember = h?.members.includes(wallet.keyHash) ?? false;
  const notFound = holdings.error !== null && /No treasury wallet|not on chain/.test(holdings.error);

  // Just created: look again every 10 s until the chain shows it.
  const { reload: reloadHoldings } = holdings;
  useEffect(() => {
    if (!notFound) return;
    const timer = setInterval(() => void reloadHoldings(), 10_000);
    return () => clearInterval(timer);
  }, [notFound, reloadHoldings]);

  return (
    <>
      <section className="card" aria-labelledby="treasury-name">
        <header className="card-head">
          <h2 id="treasury-name">{record.label}</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={refresh} disabled={holdings.loading}>
            {holdings.loading ? "Loading…" : "Refresh"}
          </button>
        </header>
        <div className="card-body stack">
          {notFound ? (
            <Notice tone="warn">
              The treasury is not on chain yet. If you just created it, this page checks again every 10 seconds.
            </Notice>
          ) : (
            <ErrorLine
              message={holdings.error ?? (params.error && `Could not read the protocol settings: ${params.error}`)}
              onRetry={() => void refresh()}
            />
          )}
          <div className="stat-grid">
            <Stat label="tUSD" value={h ? formatAmount(h.tusd) : "…"} hint="Payroll, paid out as streams" />
            <Stat label="tADA" value={h ? formatAda(h.lovelace) : "…"} hint="Stream deposits and fees" />
            <Stat
              label="Members"
              value={h ? `${h.threshold} of ${h.members.length}` : "…"}
              hint={isMember ? "You are a member" : h ? "You are not a member" : undefined}
            />
            <Stat label="Fee cap" value={`${formatAda(BigInt(record.deployment.maxFee))} tADA`} hint="Per transaction" />
          </div>
          <details className="disclosure-inline">
            <summary>What this treasury can do, and where it is</summary>
            <TreasuryRules />
            <p className="muted small">
              Address <TxLink url={`${chain.config.explorer}/address/${record.address}`} label={shorten(record.address, 14, 6)} />
              {record.createTxHash && (
                <>
                  {" "}
                  · created in <TxLink url={`${chain.config.explorer}/transaction/${record.createTxHash}`} hash={record.createTxHash} />
                </>
              )}
            </p>
          </details>
        </div>
      </section>

      {!notFound && unit && params.data && (
        <div className="grid-employer">
          <Deposit chain={chain} wallet={wallet} record={record} unit={unit} onDone={refresh} />
          <FundStream
            chain={chain}
            wallet={wallet}
            record={record}
            holdings={h}
            isMember={isMember}
            policyId={params.data.streamPolicyId}
            assetName={params.data.streamAssetName}
            round={round}
            onDone={refresh}
          />
        </div>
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
  const flow = useTxFlow(onDone);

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
    await flow.run(`Deposit ${what}`, async ({ signing }) => {
      const built = await chain.treasury.deposit(wallet.api, record.deployment, assets);
      signing(built);
      await built.sign();
      await built.submit();
      return built.txHash;
    });
  }

  return (
    <Card title="Deposit">
      <form className="stack" onSubmit={submit}>
        <div className="field-grid">
          <div className="field">
            <label htmlFor="deposit-tusd">tUSD</label>
            <input id="deposit-tusd" inputMode="numeric" value={tusd} onChange={(e) => setTusd(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="deposit-ada">tADA</label>
            <input id="deposit-ada" inputMode="decimal" value={ada} onChange={(e) => setAda(e.target.value)} />
          </div>
        </div>
        {!valid && <p className="error-text">Enter a whole tUSD amount, a tADA amount, or both.</p>}
        {short && (
          <Notice tone="warn">
            Your wallet holds {formatAmount(balance!.tusd)} tUSD. tUSD is a test token minted by the protocol admin.
          </Notice>
        )}
        <p className="muted small">
          Each stream takes {formatAda(STREAM_LOVELACE)} tADA as its deposit, plus the fee, from the treasury&apos;s tADA.
        </p>
        <button className="btn btn-primary" type="submit" disabled={!valid || flow.busy}>
          Deposit
        </button>
        <TxProgress flow={flow} />
      </form>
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
  round,
  onDone,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  record: TreasuryRecord;
  holdings: Holdings | null;
  isMember: boolean;
  policyId: string;
  assetName: string;
  /** Changes on Refresh: read the registered accounts again. */
  round: number;
  onDone: () => unknown;
}) {
  const accounts = useLoad(() => listAccounts(), [round]);
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState("500");
  const [duration, setDuration] = useState("60");
  const [unit, setUnit] = useState<Unit>("minutes");
  const flow = useTxFlow(onDone);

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
    await flow.run(`Stream ${formatAmount(total)} tUSD from the treasury to ${selected.label}`, async ({ signing }) => {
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
      signing(built);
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
      <form className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="fund-account">Worker&apos;s Pay Account</label>
          <select id="fund-account" value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
            <option value="">{accounts.data?.length === 0 ? "No registered accounts yet" : "Choose an account…"}</option>
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {labels.get(a.id)} · {shorten(a.id, 8, 4)} (worker {shorten(a.params.owner, 6, 4)})
              </option>
            ))}
          </select>
          <span className="hint">
            Not listed?{" "}
            <button type="button" className="btn-link" onClick={accounts.reload} disabled={accounts.loading}>
              {accounts.loading ? "Loading…" : "Refresh the list"}
            </button>
          </span>
          <ErrorLine message={accounts.error} />
        </div>
        <div className="field-grid">
          <div className="field">
            <label htmlFor="fund-amount">Amount (tUSD)</label>
            <input id="fund-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="fund-duration">Duration</label>
            <div className="input-pair">
              <input id="fund-duration" inputMode="decimal" value={duration} onChange={(e) => setDuration(e.target.value)} />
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
        {shortTusd && <Notice tone="warn">The treasury holds {formatAmount(holdings!.tusd)} tUSD. Deposit more first.</Notice>}
        {shortAda && (
          <Notice tone="warn">
            The treasury holds {formatAda(holdings!.lovelace)} tADA; a stream needs about {formatAda(adaNeeded)} (its
            deposit, the fee, and what the treasury keeps). Deposit some tADA first.
          </Notice>
        )}
        {durationOk && (
          <p className="muted small">
            Ends about {formatTime(Date.now() + length * UNITS[unit])}. The treasury pays the stream, its{" "}
            {formatAda(STREAM_LOVELACE)} tADA deposit and the fee; your wallet only signs, and needs a refundable deposit
            for that: keep at least 5 tADA in your wallet. Funded streams appear with your others on the{" "}
            <Link href="/employer">Employer</Link> page.
          </p>
        )}
        <button
          className="btn btn-primary"
          type="submit"
          disabled={!isMember || !selected || total === null || !durationOk || shortTusd || flow.busy}
        >
          Fund stream
        </button>
        <TxProgress flow={flow} />
      </form>
    </Card>
  );
}
