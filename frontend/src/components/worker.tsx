"use client";

import type { Params } from "adelanto-off-chain";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { listAccounts, listAdvances, registerAccount, send, type SignedChange } from "@/lib/api";
import { type AccountView, type Chain, explorerTx, fetchAccount } from "@/lib/chain";
import { errorMessage } from "@/lib/errors";
import { signChange } from "@/lib/sign";
import { formatAmount, formatBps, shorten } from "@/lib/format";
import { useChain, useLoad, useNow, useSettings } from "@/lib/hooks";
import type { AccountParamsJson, AccountRecord, AdvanceRecord } from "@/lib/types";
import { type ConnectedWallet, useWallet } from "@/lib/wallet";

import { AdvanceCard } from "./advance";
import { available, runClaim, splitSummary, useClaimPlan, WithdrawDialog } from "./claim";
import { ConnectCard } from "./connect";
import { DemoFund, DemoLender, DemoStream } from "./demo";
import {
  ArrowDown,
  ArrowDownLeft,
  CaretDown,
  CheckCircle,
  Lightning,
  PaperPlaneTilt,
  SlidersHorizontal,
  WaveSine,
  X,
} from "./icons";
import { type Asset, schedulesOf, shortDate, StreamList } from "./streams";
import { earnedAt, formatDecimal, formatRate, fractionDone, nowMarkerLeft, ratePerSecond, RollingNumber, type Schedule, useTick } from "./ticker";
import { TxProgress, useTxFlow } from "./tx";
import {
  Badge,
  Banner,
  CopyButton,
  ErrorLine,
  LiveDot,
  Mono,
  Notice,
  PageHead,
  Progress,
  Skeleton,
  TxLink,
} from "./ui";

export function WorkerView() {
  const { chain, error: chainError } = useChain();
  const { wallet } = useWallet();
  const accounts = useLoad(wallet ? () => listAccounts(wallet.keyHash) : null, [wallet?.keyHash]);
  // Retried until it works; the panel waits for it, with the error and a Retry meanwhile.
  const params = useSettings(chain);
  const [selected, setSelected] = useState<string>("");

  const mine = accounts.data ?? [];
  const account = mine.find((a) => a.id === selected) ?? mine[0];
  const errors = (
    <>
      <ErrorLine message={chainError} />
      <ErrorLine
        message={params.error && `Could not read the protocol settings: ${params.error}`}
        onRetry={() => void params.reload()}
      />
      <ErrorLine message={accounts.error} />
    </>
  );

  return (
    <>
      {params.data?.paused && (
        <Banner>New advances are paused. Your pay keeps arriving and withdrawals always work.</Banner>
      )}

      {!wallet && (
        <div className="page">
          <PageHead eyebrow="Worker" title="Your pay, as you earn it" />
          {errors}
          <ConnectCard why="Connect your wallet to see or open your Pay Account." />
        </div>
      )}

      {wallet && (!chain || !accounts.data) && (
        <div className="page">
          <PageHead eyebrow="Worker" title="Your pay" />
          {errors}
          {!chainError && !accounts.error && <Skeleton lines={4} />}
        </div>
      )}

      {wallet && chain && accounts.data && mine.length === 0 && (
        <div className="page">
          <PageHead eyebrow="Worker" title="Your pay, as you earn it" />
          {errors}
          <DemoFund />
          <OpenAccount chain={chain} wallet={wallet} first onOpened={accounts.reload} />
        </div>
      )}

      {wallet && chain && account && (
        <>
          <h1 className="sr-only">Your pay</h1>
          {(chainError || params.error || accounts.error) && <div className="page">{errors}</div>}
          {params.data ? (
            <AccountPanel
              key={account.id}
              chain={chain}
              wallet={wallet}
              account={account}
              params={params.data}
              reloadParams={params.reload}
            />
          ) : (
            <div className="page">{!params.error && <Skeleton lines={4} />}</div>
          )}
          <div className="page page-tail">
            {mine.length > 1 && (
              <div className="field field-inline">
                <label htmlFor="account">Pay Account shown</label>
                <select id="account" value={account.id} onChange={(e) => setSelected(e.target.value)}>
                  {mine.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} · {shorten(a.id, 8, 4)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <details className="card disclosure">
              <summary>
                <strong>Open another Pay Account</strong>
                <CaretDown size={16} aria-hidden="true" className="muted" />
              </summary>
              <div className="card-body">
                <OpenAccount chain={chain} wallet={wallet} first={false} onOpened={accounts.reload} />
              </div>
            </details>
          </div>
        </>
      )}
    </>
  );
}

function OpenAccount({
  chain,
  wallet,
  first,
  onOpened,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  first: boolean;
  onOpened: () => void;
}) {
  const [label, setLabel] = useState("My pay");
  const [unregistered, setUnregistered] = useState<{ params: AccountParamsJson; txHash: string } | null>(null);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const flow = useTxFlow(onOpened);

  // Listing the account is signed by its owner; `listing` is the signature
  // asked for before the transaction, and a retry asks for a new one.
  async function register(params: AccountParamsJson, txHash: string, listing?: SignedChange<AccountRecord>) {
    try {
      await send(listing ?? (await signChange(wallet, registerAccount({ params, label, openTxHash: txHash }))));
      setUnregistered(null);
      setRegisterError(null);
      onOpened();
    } catch (error) {
      setUnregistered({ params, txHash });
      setRegisterError(errorMessage(error));
    }
  }

  async function open(event: FormEvent) {
    event.preventDefault();
    await flow.run("Open Pay Account", async ({ signing, confirming }) => {
      const { built, params } = await chain.adelanto.openAccount(wallet.api);
      // The parameters are what employers and lenders need to find the account.
      // Sign their listing first, so both wallet prompts come before anything is sent.
      confirming();
      const listing = await signChange(wallet, registerAccount({ params, label, openTxHash: built.txHash }));
      signing(built);
      await built.sign();
      await built.submit();
      await register(params, built.txHash, listing);
      return built.txHash;
    });
  }

  const form = (
    <form className="stack" onSubmit={open}>
      <div className="field">
        <label htmlFor={first ? "label" : "label-more"}>Name for this account</label>
        <input
          id={first ? "label" : "label-more"}
          value={label}
          maxLength={40}
          onChange={(e) => setLabel(e.target.value)}
        />
        <span className="hint">Shown to employers and lenders next to the account ID.</span>
      </div>
      <button
        className={first ? "btn btn-primary btn-lg" : "btn btn-ghost"}
        type="submit"
        disabled={flow.busy || label.trim() === ""}
      >
        Open Pay Account
      </button>
      <TxProgress flow={flow} />
      {unregistered && (
        <Notice tone="warn">
          The account was opened but could not be listed here: {registerError}{" "}
          <button type="button" className="btn-link" onClick={() => void register(unregistered.params, unregistered.txHash)}>
            List it again
          </button>
        </Notice>
      )}
    </form>
  );

  if (!first) return form;
  return (
    <section className="card split-card" aria-labelledby="open-title">
      <div className="split-main stack">
        <span className="badge badge-info self-start">One-time setup</span>
        <h2 id="open-title" className="display-md">
          Open your Pay Account
        </h2>
        <p className="lead">
          This is where employers stream your pay. You open it once, then share its ID with whoever pays you.
        </p>
        {form}
      </div>
      <div className="split-side">
        <span className="side-title">What it costs, once</span>
        <div className="line">
          <span>Network fee</span>
          <span className="muted">shown in your wallet before you sign</span>
        </div>
        <div className="line">
          <span>Account deposit</span>
          <span className="muted">the network&apos;s stake registration deposit, plus the ada kept with the account</span>
        </div>
        <div className="line">
          <span>Then share</span>
          <strong>your account ID</strong>
        </div>
      </div>
    </section>
  );
}

function AccountPanel({
  chain,
  wallet,
  account,
  params,
  reloadParams,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  account: AccountRecord;
  params: Params;
  /** Read the protocol settings again (Refresh). */
  reloadParams: () => Promise<void>;
}) {
  const view = useLoad(() => fetchAccount(chain, account.params), [account.id]);
  const { refreshBalance } = useWallet();
  // Settles once the account has been read again, so actions can wait for it.
  const reload = () => Promise.all([view.reload(), refreshBalance(), reloadParams()]);
  // The chain moves on its own (lender claims, new streams): re-read every 30 s.
  useEffect(() => {
    const timer = setInterval(view.reload, 30_000);
    return () => clearInterval(timer);
  }, [view.reload]);

  const v = view.data;
  if (!v) {
    return (
      <div className="page">
        <ErrorLine message={view.error} />
        {!view.error && (
          <div className="grid-worker">
            <div className="card">
              <div className="card-body">
                <Skeleton lines={4} />
              </div>
            </div>
            <div className="card">
              <div className="card-body">
                <Skeleton lines={3} />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
  return (
    <AccountLoaded
      chain={chain}
      wallet={wallet}
      account={account}
      params={params}
      view={v}
      error={view.error}
      loading={view.loading}
      onReload={reload}
    />
  );
}

function AccountLoaded({
  chain,
  wallet,
  account,
  params,
  view,
  error,
  loading,
  onReload,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  account: AccountRecord;
  params: Params;
  view: AccountView;
  error: string | null;
  loading: boolean;
  onReload: () => Promise<unknown>;
}) {
  const [sheet, setSheet] = useState(false);
  const flow = useTxFlow(onReload);
  const plan = useClaimPlan(chain, view, params);
  const history = useLoad(() => listAdvances(account.id), [account.id, view]);
  const asset: Asset = { policyId: params.streamPolicyId, assetName: params.streamAssetName };
  const schedules = schedulesOf(view.streams, asset);
  const rate = ratePerSecond(schedules, Date.now());
  const lien = view.state?.lien ?? null;
  const amount = available(plan);
  const cantWithdraw = view.state === null || view.streams.length === 0 || amount === 0n || flow.busy;

  function confirmWithdraw() {
    if (!plan) return;
    setSheet(false);
    void runClaim(flow, chain, wallet, account, params, "owner", splitSummary(plan, "owner"));
  }

  // A finished stream withdrawn in full leaves nothing on chain; an advance
  // received here shows this account was paid before.
  const paidBefore = (history.data ?? []).some((a) => a.status === "completed");

  const original = lien
    ? (history.data ?? [])
        .filter((a) => a.status === "completed" && a.offer?.lenderAddress === lien.lenderAddress)
        .map((a) => BigInt(a.offer!.debt))
        .find((d) => d >= lien.debt) ?? null
    : null;

  return (
    <>
      <Hero
        label={account.label}
        accountId={account.id}
        schedules={schedules}
        paidBefore={paidBefore}
        withdraw={
          <WithdrawBar
            amount={amount}
            repay={plan?.repay ?? 0n}
            mine={plan?.ownerShare ?? 0n}
            disabled={cantWithdraw}
            onWithdraw={() => setSheet(true)}
          />
        }
      />
      <div className="page">
        {view.state === null && (
          <Notice tone="warn">
            The account&apos;s state is not on chain yet. If you just opened it, wait for the transaction to be included;
            this page checks again every 30 seconds.
          </Notice>
        )}
        <ErrorLine message={error} />
        <div className="grid-worker">
          <div className="col">
            {lien && (
              <LienCard debt={lien.debt} original={original} available={amount} rate={rate} lender={lien.lenderAddress} />
            )}
            {view.state && (
              <AdvanceCard
                chain={chain}
                wallet={wallet}
                account={account}
                view={view}
                params={params}
                rate={rate}
                onDone={onReload}
              />
            )}
            {view.state && <DemoLender account={account} lien={lien !== null} />}
            <DemoStream account={account} streams={view.streams} onDone={onReload} />
            <section className="card" aria-labelledby="streams-title">
              <header className="card-head">
                <h2 id="streams-title">Pay streams</h2>
                {schedules.some((s) => fractionDone(s, Date.now()) < 1 && Date.now() >= s.start) ? (
                  <LiveDot>Live</LiveDot>
                ) : (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={onReload} disabled={loading}>
                    {loading ? "Loading…" : "Refresh"}
                  </button>
                )}
              </header>
              <StreamList
                chain={chain}
                streams={view.streams}
                asset={asset}
                empty={
                  <>
                    <strong>No running streams</strong>
                    <span className="muted">
                      Share your Pay Account ID with your employer; their stream shows up here. A stream you have
                      withdrawn in full is no longer listed.
                    </span>
                  </>
                }
              />
              <div className="card-foot">
                <span>Your Pay Account ID</span>
                <span className="id-copy">
                  <span className="mono">{shorten(account.id, 10, 6)}</span>
                  <CopyButton value={account.id} label="Copy Pay Account ID" />
                </span>
              </div>
            </section>
          </div>
          <div className="col">
            <Activity chain={chain} account={account} view={view} advances={history.data ?? []} wallet={wallet} asset={asset} />
            <details className="card disclosure">
              <summary>
                <span className="row-icon">
                  <SlidersHorizontal size={18} aria-hidden="true" className="muted" />
                  <strong>Protocol settings</strong>
                </span>
                <CaretDown size={16} aria-hidden="true" className="muted" />
              </summary>
              <div className="card-body">
                <div className="line">
                  <span>Max advance</span>
                  <strong>{formatBps(params.maxAdvanceBps)} of unearned pay</strong>
                </div>
                <div className="line">
                  <span>Fee</span>
                  <strong>{formatBps(params.feeBps)}</strong>
                </div>
                <div className="line">
                  <span>Advances</span>
                  <strong className={params.paused ? "coral" : "good"}>{params.paused ? "Paused" : "Open"}</strong>
                </div>
                <p className="muted small">If advances are paused, withdrawals still work.</p>
              </div>
            </details>
            <details className="card disclosure">
              <summary>
                <strong>Account details</strong>
                <CaretDown size={16} aria-hidden="true" className="muted" />
              </summary>
              <div className="card-body stack-sm small">
                <div className="kv">
                  <span className="muted">Pay Account ID</span>
                  <span className="id-copy">
                    <code className="mono break">{account.id}</code>
                    <CopyButton value={account.id} label="Copy Pay Account ID" />
                  </span>
                </div>
                <div className="kv">
                  <span className="muted">State address</span>
                  <TxLink url={`${chain.config.explorer}/address/${view.stateAddress}`} label={shorten(view.stateAddress, 14, 6)} />
                </div>
                {account.openTxHash && (
                  <div className="kv">
                    <span className="muted">Opened in</span>
                    <TxLink url={explorerTx(chain.config, account.openTxHash)} hash={account.openTxHash} />
                  </div>
                )}
                {lien && (
                  <div className="kv">
                    <span className="muted">Lender</span>
                    <Mono value={lien.lenderAddress} />
                  </div>
                )}
              </div>
            </details>
          </div>
        </div>
      </div>
      <WithdrawDialog open={sheet} onClose={() => setSheet(false)} plan={plan} onConfirm={confirmWithdraw} />
      <TxProgress flow={flow} floating />
    </>
  );
}

function greeting(now: number): string {
  const h = new Date(now).getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function Hero({
  label,
  accountId,
  schedules,
  paidBefore,
  withdraw,
}: {
  label: string;
  accountId: string;
  schedules: Schedule[];
  /** The account is known to have been paid before (its streams may all be withdrawn). */
  paidBefore: boolean;
  withdraw: ReactNode;
}) {
  const now = useTick(200);
  const earned = earnedAt(schedules, now);
  const total = schedules.reduce((sum, s) => sum + s.total, 0);
  const rate = ratePerSecond(schedules, now);
  const active = schedules.filter((s) => now >= s.start && now < s.end).length;
  const main = formatDecimal(Math.floor(earned * 100) / 100, 2);
  const sub = String(Math.floor(earned * 10_000) % 100).padStart(2, "0");
  const start = schedules.length ? Math.min(...schedules.map((s) => s.start)) : 0;
  const end = schedules.length ? Math.max(...schedules.map((s) => s.end)) : 0;
  const progress = end > start ? Math.max(0, Math.min(1, (now - start) / (end - start))) : 0;
  const withTime = end - start < 2 * 86_400_000;
  const today = new Date(now).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

  return (
    <section className="hero hero-app" aria-labelledby="hero-title">
      <div className="hero-photo" aria-hidden="true" />
      <div className="hero-tint" aria-hidden="true" />
      <div className="hero-shade" aria-hidden="true" />
      <div className="hero-inner">
        <div className="hero-top">
          <span className="stack-xxs">
            <span className="hero-soft small">
              {today} · {greeting(now)}
            </span>
            <strong id="hero-title" className="hero-name">
              {label}
            </strong>
          </span>
          <span className="glass-pill">
            <span className={active ? "live-dot pulse" : "live-dot idle"} aria-hidden="true" />
            {active ? `${active} stream${active > 1 ? "s" : ""} · Live` : "No stream running"}
          </span>
        </div>
        {schedules.length > 0 ? (
          <>
            <span className="hero-soft">Earned so far</span>
            <div
              className="hero-ticker"
              role="timer"
              aria-live="off"
              aria-label={`About ${formatDecimal(Math.floor(earned), 0)} of ${formatDecimal(total, 0)} tUSD earned`}
            >
              <RollingNumber text={main} />
              <span className="hero-sub" aria-hidden="true">
                {sub}
              </span>
              <span className="hero-unit" aria-hidden="true">
                tUSD
              </span>
            </div>
            <div className="hero-meta">
              <span className="rate-pill">+{formatRate(rate)} tUSD / sec</span>
              <span className="hero-soft">
                of {formatDecimal(total, 0)} tUSD · {now < end ? `last stream ends ${shortDate(end, withTime)}` : "all streams fully earned"}
              </span>
            </div>
            <div className="day-bars" aria-hidden="true">
              {Array.from({ length: 30 }, (_, i) => {
                const f = Math.max(0, Math.min(1, progress * 30 - i));
                const current = i === Math.min(29, Math.floor(progress * 30)) && progress < 1;
                return (
                  <span
                    key={i}
                    className={current ? "day day-now" : f > 0 ? "day day-on" : "day"}
                    style={{ height: `${f > 0 ? 30 + 70 * f : 16}%` }}
                  />
                );
              })}
            </div>
            <div className="day-now-row">
              <span className="day-now-mark accent-text" style={{ left: nowMarkerLeft(progress) }}>
                <span aria-hidden="true">▲</span>
                Now
              </span>
            </div>
            <div className="day-legend">
              <span>{shortDate(start, withTime)}</span>
              <span>{shortDate(end, withTime)}</span>
            </div>
          </>
        ) : (
          // Nothing on chain says whether streams were here before: a stream withdrawn in full leaves no trace.
          <>
            <strong className="hero-name">No running streams</strong>
            <p className="hero-soft">
              {paidBefore
                ? "Streams you have withdrawn in full are no longer listed. New pay shows up here when your employer starts a stream to "
                : "Pay shows up here when your employer starts a stream to your Pay Account ID "}
              <span className="mono">{shorten(accountId, 8, 4)}</span>.
            </p>
          </>
        )}
        {withdraw}
      </div>
    </section>
  );
}

function WithdrawBar({
  amount,
  repay,
  mine,
  disabled,
  onWithdraw,
}: {
  amount: bigint;
  repay: bigint;
  mine: bigint;
  disabled: boolean;
  onWithdraw: () => void;
}) {
  // On phones the bar is fixed above the tab bar, and its height changes with the split line:
  // publish it, so the footer and the transaction card stay clear of it (globals.css, --dock-h).
  const dock = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dock.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty("--dock-h", `${Math.ceil(el.offsetHeight)}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--dock-h");
    };
  }, []);
  return (
    <div className="withdraw-dock" ref={dock}>
      <span className="stack-xxs grow">
        <span className="dock-label">Available to withdraw</span>
        <strong className="dock-amount num">{formatAmount(amount)} tUSD</strong>
        {repay > 0n && (
          <span className="dock-split">
            On withdraw: {formatAmount(repay)} to lender, {formatAmount(mine)} to you
          </span>
        )}
      </span>
      <button type="button" className="btn btn-sky btn-lg" onClick={onWithdraw} disabled={disabled}>
        <ArrowDown size={18} aria-hidden="true" /> Withdraw
      </button>
    </div>
  );
}

function LienCard({
  debt,
  original,
  available,
  rate,
  lender,
}: {
  debt: bigint;
  original: bigint | null;
  available: bigint;
  rate: number;
  lender: string;
}) {
  const now = useNow(1000);
  const repaid = original !== null ? original - debt : null;
  const remaining = Number(debt - (available < debt ? available : debt));
  const eta = remaining === 0 ? null : rate > 0 ? now + (remaining / rate) * 1000 : null;
  const line =
    remaining === 0
      ? "What you have earned already covers it: your next withdrawal clears it."
      : eta !== null
        ? `At your current pay rate, enough is earned to clear it around ${shortDate(eta, eta - now < 2 * 86_400_000)}, as you withdraw. Nothing else for you to do.`
        : "It is repaid from your withdrawals as your streams pay out.";
  return (
    <section className="card" aria-labelledby="lien-title">
      <div className="card-body stack-sm">
        <div className="row-between">
          <strong id="lien-title">Advance · repaying</strong>
          <Badge tone="bad">Automatic</Badge>
        </div>
        <span className="muted small">Owed to lender</span>
        <div className="row-baseline">
          <span className="figure-lg num coral">{formatAmount(debt)} tUSD</span>
          {original !== null && <span className="muted">left of {formatAmount(original)}</span>}
        </div>
        {original !== null && repaid !== null && (
          <Progress tone="coral" value={original > 0n ? Number((repaid * 10_000n) / original) / 100 : 0} label="Share of the advance repaid" />
        )}
        <span className="muted small">{line}</span>
        <span className="muted small">
          Lender <Mono value={lender} />
        </span>
      </div>
    </section>
  );
}

type ActivityItem = {
  key: string;
  at: number;
  label: string;
  icon: ReactNode;
  tone: "info" | "good" | "bad" | "muted";
  amount?: string;
  link?: { url: string; label: string };
};

function Activity({
  chain,
  account,
  view,
  advances,
  wallet,
  asset,
}: {
  chain: Chain;
  account: AccountRecord;
  view: AccountView;
  advances: AdvanceRecord[];
  wallet: ConnectedWallet;
  asset: Asset;
}) {
  const now = useNow(30_000);
  const items: ActivityItem[] = [];
  items.push({
    key: "open",
    at: account.createdAt,
    label: "Pay Account opened",
    icon: <CheckCircle size={19} />,
    tone: "good",
    link: account.openTxHash ? { url: explorerTx(chain.config, account.openTxHash), label: "Explorer" } : undefined,
  });
  for (const s of view.streams) {
    const total = s.datum.vesting.find((a) => a.policyId === asset.policyId && a.assetName === asset.assetName)?.total ?? 0n;
    items.push({
      key: `stream-${s.utxo.input.txHash}-${s.utxo.input.outputIndex}`,
      at: s.datum.startTime,
      label: "Pay stream started",
      icon: <WaveSine size={19} />,
      tone: "info",
      amount: `${formatAmount(total)} tUSD`,
      link: { url: explorerTx(chain.config, s.utxo.input.txHash), label: "Latest tx" },
    });
  }
  for (const a of advances) {
    items.push({
      key: `req-${a.id}`,
      at: a.createdAt,
      label: "Advance requested",
      icon: <PaperPlaneTilt size={19} />,
      tone: "muted",
      amount: `${formatAmount(BigInt(a.principal))} tUSD`,
    });
    if (a.status === "completed") {
      items.push({
        key: `adv-${a.id}`,
        at: a.updatedAt,
        label: "Advance received",
        icon: <Lightning size={19} />,
        tone: "good",
        amount: `+${formatAmount(BigInt(a.principal))} tUSD`,
        link: a.txHash ? { url: explorerTx(chain.config, a.txHash), label: "Explorer" } : undefined,
      });
    }
    if (a.status === "cancelled") {
      items.push({ key: `cancel-${a.id}`, at: a.updatedAt, label: "Request closed", icon: <X size={19} />, tone: "muted" });
    }
  }
  items.sort((a, b) => b.at - a.at);

  return (
    <section className="card" aria-labelledby="activity-title">
      <header className="card-head">
        <h2 id="activity-title">Activity</h2>
        <span className="muted small">{items.length}</span>
      </header>
      <ul className="item-list">
        {items.map((item) => (
          <li key={item.key} className="item item-compact">
            <span className={`tile tile-${item.tone}`} aria-hidden="true">
              {item.icon}
            </span>
            <div className="item-main">
              <div className="item-row">
                <span className="strong-500">{item.label}</span>
                {item.amount && <strong className={item.tone === "good" ? "num good" : "num"}>{item.amount}</strong>}
              </div>
              <div className="item-row small muted">
                <span>{relative(item.at, now)}</span>
                {item.link && <TxLink url={item.link.url} label={item.link.label} />}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <div className="card-foot small muted">
        <span>
          <ArrowDownLeft size={14} aria-hidden="true" /> Withdrawals are not listed here. They go to your wallet:{" "}
          <TxLink url={`${chain.config.explorer}/address/${wallet.address}`} label="see them on the explorer" />
        </span>
      </div>
    </section>
  );
}

function relative(at: number, now: number): string {
  const d = (now - at) / 1000;
  if (d < -60) return `in ${Math.round(-d / 60) < 60 ? `${Math.round(-d / 60)} min` : shortDate(at, true)}`;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86_400) return `${Math.floor(d / 3600)} h ago`;
  if (d < 7 * 86_400) return `${Math.floor(d / 86_400)} days ago`;
  return shortDate(at);
}
