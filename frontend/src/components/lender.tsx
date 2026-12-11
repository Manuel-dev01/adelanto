"use client";

import type { Params, Stream } from "adelanto-off-chain";
import { useEffect, useMemo, useState } from "react";

import { advanceAction, listAccounts, listAdvances, send } from "@/lib/api";
import { type AccountView, asParams, type Chain, explorerTx, fetchAllStreams, fetchParams } from "@/lib/chain";
import { errorMessage } from "@/lib/errors";
import { formatAmount, formatBps, formatTime, percentOf, shorten } from "@/lib/format";
import { useChain, useLoad } from "@/lib/hooks";
import { signChange } from "@/lib/sign";
import type { AccountRecord, AdvanceRecord } from "@/lib/types";
import { type ConnectedWallet, useWallet } from "@/lib/wallet";

import { LenderClaim } from "./claim";
import { ConnectCard } from "./connect";
import { CaretDown } from "./icons";
import { Badge, Banner, ErrorLine, Line, Mono, Notice, PageHead, Progress, Skeleton, Stat, TxLink } from "./ui";

/** Every registered account as the chain has it now, reading the vesting address once. */
async function fetchViews(chain: Chain, accounts: AccountRecord[]): Promise<Map<string, AccountView>> {
  const [streams, now] = await Promise.all([fetchAllStreams(chain), chain.adelanto.now()]);
  const byAccount = new Map<string, Stream[]>();
  for (const s of streams) {
    if (s.datum.beneficiary.kind !== "script") continue;
    const list = byAccount.get(s.datum.beneficiary.hash) ?? [];
    list.push(s);
    byAccount.set(s.datum.beneficiary.hash, list);
  }
  const views = new Map<string, AccountView>();
  // A few at a time, to stay within the provider's rate limit.
  for (let i = 0; i < accounts.length; i += 4) {
    await Promise.all(
      accounts.slice(i, i + 4).map(async (account) => {
        const scripts = chain.adelanto.account(asParams(account.params));
        const state = await chain.adelanto.fetchState(asParams(account.params)).catch(() => null);
        views.set(account.id, {
          hash: scripts.hash,
          stateAddress: scripts.stateAddress,
          state: state?.state ?? null,
          stateUtxo: state?.utxo ?? null,
          streams: byAccount.get(scripts.hash) ?? [],
          now,
        });
      }),
    );
  }
  return views;
}

export function LenderView() {
  const { chain, error: chainError } = useChain();
  const { wallet, balance, refreshBalance } = useWallet();
  const accounts = useLoad(() => listAccounts(), []);
  const advances = useLoad(() => listAdvances(), []);
  const params = useLoad(chain ? () => fetchParams(chain) : null, [chain]);
  const views = useLoad(
    chain && accounts.data ? () => fetchViews(chain, accounts.data!) : null,
    [chain, accounts.data],
  );

  useEffect(() => {
    const timer = setInterval(advances.reload, 15_000);
    return () => clearInterval(timer);
  }, [advances.reload]);

  const byId = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);
  const list = advances.data ?? [];
  const open = list.filter((a) => a.status === "requested");
  const offered = list.filter((a) => a.status === "offered");
  const done = list.filter((a) => a.status === "completed");
  const liens = (accounts.data ?? []).flatMap((a) => {
    const v = views.data?.get(a.id);
    return v?.state?.lien ? [{ account: a, view: v }] : [];
  });

  const reloadAll = () => {
    advances.reload();
    views.reload();
    void refreshBalance();
  };

  const myDone = wallet ? done.filter((a) => a.offer?.lenderAddress === wallet.address) : [];
  const funded = myDone.reduce((sum, a) => sum + BigInt(a.principal), 0n);
  const fees = myDone.reduce((sum, a) => sum + (a.offer ? BigInt(a.offer.debt) - BigInt(a.principal) : 0n), 0n);
  const owed = wallet
    ? liens.filter(({ view }) => view.state?.lien?.lenderKey === wallet.keyHash).reduce((sum, { view }) => sum + view.state!.lien!.debt, 0n)
    : 0n;

  return (
    <>
      {params.data?.paused && <Banner>New advances are paused. Open advances keep being repaid from withdrawals.</Banner>}
      <div className="page">
        <PageHead
          eyebrow="Lending"
          title="Advances backed by real pay"
          lead="Fund a worker's request against pay that has not been earned yet. The account records what is owed to you, and every withdrawal repays you first. While you are owed money you can trigger a withdrawal yourself."
        />
        <ErrorLine message={chainError} />
        <ErrorLine message={params.error && `Could not read the protocol settings: ${params.error}`} />
        {!wallet && <ConnectCard why="Connect your wallet to fund requests or collect repayments." />}

        <div className="stat-grid">
          {wallet && (
            <>
              <Stat label="Available to lend" value={balance ? `${formatAmount(balance.tusd)} tUSD` : "…"} hint="tUSD in this wallet" />
              <Stat label="Owed to you" value={views.data ? `${formatAmount(owed)} tUSD` : "…"} hint="on chain, across your advances" />
              <Stat label="Funded by you" value={`${formatAmount(funded)} tUSD`} hint={`${myDone.length} advance${myDone.length === 1 ? "" : "s"} through this app`} />
              <Stat label="Fees on those" value={`${formatAmount(fees)} tUSD`} hint="included in what you are owed" />
            </>
          )}
          {params.data && (
            <Stat
              label="Terms"
              value={`${formatBps(params.data.maxAdvanceBps)} · ${formatBps(params.data.feeBps)}`}
              hint={
                <>
                  max advance · fee ·{" "}
                  {params.data.paused ? <Badge tone="warn">Paused</Badge> : <Badge tone="good">Open</Badge>}
                </>
              }
            />
          )}
        </div>

        <div className="grid-employer">
          <section className="card" aria-labelledby="open-requests">
            <header className="card-head">
              <h2 id="open-requests">Open requests</h2>
              <span className="row-icon">
                <span className="muted small">{open.length}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={reloadAll} disabled={advances.loading}>
                  {advances.loading ? "Loading…" : "Refresh"}
                </button>
              </span>
            </header>
            <ErrorLine message={advances.error} />
            {advances.data && open.length === 0 && (
              <div className="empty">
                <strong>No open requests</strong>
                <span className="muted">When a worker asks for an advance, it shows up here.</span>
              </div>
            )}
            {!advances.data && !advances.error && (
              <div className="card-body">
                <Skeleton lines={3} />
              </div>
            )}
            {chain &&
              params.data &&
              open.map((r) => (
                <RequestRow
                  key={r.id}
                  chain={chain}
                  wallet={wallet}
                  params={params.data!}
                  request={r}
                  account={byId.get(r.accountId)}
                  tusd={balance?.tusd ?? null}
                  onChange={reloadAll}
                />
              ))}
            {offered.length > 0 && (
              <div className="subsection">
                <h3>Funded, waiting for the worker to approve</h3>
                {offered.map((r) => (
                  <OfferedRow key={r.id} wallet={wallet} request={r} account={byId.get(r.accountId)} onChange={reloadAll} />
                ))}
              </div>
            )}
          </section>

          <section className="card" aria-labelledby="active-advances">
            <header className="card-head">
              <h2 id="active-advances">Active advances</h2>
              <span className="muted small">{liens.length}</span>
            </header>
            <ErrorLine message={views.error} />
            {views.loading && !views.data && (
              <div className="card-body">
                <Skeleton lines={3} />
              </div>
            )}
            {views.data && liens.length === 0 && (
              <div className="empty">
                <strong>Nothing active yet</strong>
                <span className="muted">Advances you fund show their repayment here.</span>
              </div>
            )}
            {chain &&
              params.data &&
              liens.map(({ account, view }) => (
                <LienRow
                  key={account.id}
                  chain={chain}
                  wallet={wallet}
                  params={params.data!}
                  account={account}
                  view={view}
                  advance={done.find(
                    (a) => a.accountId === account.id && a.offer?.lenderAddress === view.state?.lien?.lenderAddress,
                  )}
                  onChange={reloadAll}
                />
              ))}
          </section>
        </div>

        {done.length > 0 && chain && (
          <details className="card disclosure">
            <summary>
              <strong>Completed advances ({done.length})</strong>
              <CaretDown size={16} aria-hidden="true" className="muted" />
            </summary>
            <ul className="item-list">
              {done.map((a) => (
                <li key={a.id} className="item item-compact">
                  <div className="item-main">
                    <div className="item-row">
                      <strong>{byId.get(a.accountId)?.label ?? <Mono value={a.accountId} />}</strong>
                      <span className="num">
                        {formatAmount(BigInt(a.principal))} tUSD
                        {a.offer && <span className="muted"> → owed {formatAmount(BigInt(a.offer.debt))}</span>}
                      </span>
                    </div>
                    <div className="item-row small muted">
                      <span>{formatTime(a.updatedAt)}</span>
                      {a.txHash && <TxLink url={explorerTx(chain.config, a.txHash)} hash={a.txHash} />}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </>
  );
}

function RequestRow({
  chain,
  wallet,
  params,
  request,
  account,
  tusd,
  onChange,
}: {
  chain: Chain;
  wallet: ConnectedWallet | null;
  params: Params;
  request: AdvanceRecord;
  account: AccountRecord | undefined;
  tusd: bigint | null;
  onChange: () => void;
}) {
  const quote = useLoad(account ? () => chain.adelanto.quoteAdvance(asParams(account.params)) : null, [account?.id]);
  const [stage, setStage] = useState<"idle" | "building" | "wallet" | "message" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const principal = BigInt(request.principal);
  const debt = chain.offchain.advanceDebt(principal, params.feeBps);
  const overLimit = quote.data !== null && principal > quote.data.limit;
  const ownRequest = wallet !== null && account?.params.owner === wallet.keyHash;
  const insufficient = tusd !== null && tusd < principal;
  const busy = stage !== "idle";

  async function fund() {
    if (!wallet || !account) return;
    setStage("building");
    setError(null);
    try {
      // Build with the lender as payer and sign as the lender; the worker signs next.
      const { built, plan } = await chain.adelanto.advance(wallet.api, asParams(account.params), principal);
      setStage("wallet");
      await built.sign({ signers: wallet.api });
      // Then sign the offer itself (a message, over the signed transaction) for the app.
      setStage("message");
      const offer = await signChange(
        wallet,
        advanceAction(request.id, {
          action: "offer",
          tx: built.toJSON(),
          lenderAddress: wallet.address,
          debt: plan.debt.toString(),
        }),
      );
      setStage("saving");
      await send(offer);
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStage("idle");
    }
  }

  const label =
    stage === "building"
      ? "Preparing the transaction…"
      : stage === "wallet"
        ? "Approve in your wallet…"
        : stage === "message"
          ? "Sign the message in your wallet…"
          : stage === "saving"
          ? "Sending the offer…"
          : `Fund and sign · ${formatAmount(principal)} tUSD`;

  return (
    <div className="request">
      <div className="row-between">
        <span className="stack-xxs">
          <strong className="title-sm">{account?.label ?? "Unknown account"}</strong>
          <span className="mono small muted">
            {shorten(request.accountId, 8, 4)} · {formatTime(request.createdAt)}
          </span>
        </span>
        <strong className="figure-md num">{formatAmount(principal)} tUSD</strong>
      </div>
      <div className="receipt receipt-flat">
        <Line label="Backed by unearned pay">
          <strong className="num">
            {quote.data ? `${formatAmount(quote.data.collateral)} tUSD` : (quote.error ?? "reading…")}
          </strong>
        </Line>
        <Line label="Account limit now">
          <strong className="num">{quote.data ? `${formatAmount(quote.data.limit)} tUSD` : "…"}</strong>
        </Line>
        <Line label="Fee to you">
          <strong className="num good">+{formatAmount(debt - principal)} tUSD</strong>
        </Line>
        <Line label="Repaid from">
          <strong>the worker&apos;s next withdrawals</strong>
        </Line>
      </div>
      {overLimit && (
        <Notice tone="warn">The request is above the account&apos;s current limit; the transaction would be refused.</Notice>
      )}
      {insufficient && <Notice tone="warn">Not enough tUSD in your wallet to fund this request ({formatAmount(tusd!)} tUSD).</Notice>}
      {ownRequest && <Notice tone="warn">This is your own account: a lender must use another wallet.</Notice>}
      <button
        type="button"
        className="btn btn-primary btn-lg btn-block"
        onClick={fund}
        disabled={!wallet || !account || busy || overLimit || ownRequest || params.paused}
      >
        {label}
      </button>
      <span className="muted small">
        You sign first; the transaction is kept here until the worker approves and submits it. Funds only move then.
      </span>
      <ErrorLine message={error} />
    </div>
  );
}

function OfferedRow({
  wallet,
  request,
  account,
  onChange,
}: {
  wallet: ConnectedWallet | null;
  request: AdvanceRecord;
  account: AccountRecord | undefined;
  onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const mine = wallet !== null && request.offer?.lenderAddress === wallet.address;

  async function withdraw() {
    if (!wallet) return;
    setError(null);
    setWithdrawing(true);
    try {
      await send(await signChange(wallet, advanceAction(request.id, { action: "withdraw" })));
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setWithdrawing(false);
    }
  }

  return (
    <div className={mine ? "offered offered-mine" : "offered"}>
      <div className="row-between">
        <span>
          <strong>{account?.label ?? <Mono value={request.accountId} />}</strong> ·{" "}
          <span className="num">{formatAmount(BigInt(request.principal))} tUSD</span>
        </span>
        {mine && <Badge tone="info">Your offer</Badge>}
      </div>
      {mine && (
        <span className="small">
          You signed first. Funds move as soon as the worker approves.{" "}
          <button type="button" className="btn-link" onClick={withdraw} disabled={withdrawing}>
            {withdrawing ? "Confirm in your wallet…" : "Withdraw offer"}
          </button>
        </span>
      )}
      {request.offer && (
        <span className="small muted">
          Transaction <Mono value={request.offer.txHash} />
        </span>
      )}
      <ErrorLine message={error} />
    </div>
  );
}

function LienRow({
  chain,
  wallet,
  params,
  account,
  view,
  advance,
  onChange,
}: {
  chain: Chain;
  wallet: ConnectedWallet | null;
  params: Params;
  account: AccountRecord;
  view: AccountView;
  advance: AdvanceRecord | undefined;
  onChange: () => void;
}) {
  const lien = view.state!.lien!;
  const original = advance?.offer ? BigInt(advance.offer.debt) : null;
  const repaid = original !== null && original >= lien.debt ? original - lien.debt : null;
  const isLender = wallet !== null && wallet.keyHash === lien.lenderKey;

  return (
    <div className="request">
      <div className="row-between">
        <strong>{account.label}</strong>
        {isLender ? <Badge tone="info">You are the lender</Badge> : <Mono value={lien.lenderAddress} />}
      </div>
      {original !== null && repaid !== null ? (
        <>
          <div className="row-between">
            <span className="muted">Repaid</span>
            <span className="num">
              {formatAmount(repaid)} <span className="muted">of {formatAmount(original)} tUSD</span>
            </span>
          </div>
          <Progress tone="coral" value={percentOf(repaid, original)} label={`${account.label}: share repaid`} />
        </>
      ) : (
        <p className="muted small">Opened outside this app: the original debt is not known here.</p>
      )}
      <Line label="Still owed">
        <strong className="num coral">{formatAmount(lien.debt)} tUSD</strong>
      </Line>
      {isLender && wallet ? (
        <LenderClaim chain={chain} account={account} view={view} params={params} wallet={wallet} onDone={onChange} />
      ) : (
        <p className="muted small">Only the worker or this advance&apos;s lender can trigger a withdrawal.</p>
      )}
    </div>
  );
}
