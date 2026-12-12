"use client";

import type { Params, Stream } from "adelanto-off-chain";
import { useEffect, useMemo, useState } from "react";

import { advanceAction, getAdvance, listAccounts, listAdvances, send, sendWithRetry } from "@/lib/api";
import { type AccountView, asParams, type Chain, explorerTx, fetchAllStreams } from "@/lib/chain";
import { errorMessage } from "@/lib/errors";
import { formatAmount, formatBps, formatTime, percentOf, shorten } from "@/lib/format";
import { useChain, useLoad, useSettings } from "@/lib/hooks";
import { signChange } from "@/lib/sign";
import type { AccountRecord, AdvanceRecord } from "@/lib/types";
import { type ConnectedWallet, useWallet } from "@/lib/wallet";

import { LenderClaim } from "./claim";
import { ConnectCard } from "./connect";
import { CaretDown } from "./icons";
import { Badge, Banner, ErrorLine, Line, Mono, Notice, PageHead, Progress, Skeleton, Stat, TxLink } from "./ui";

type Views = {
  byId: Map<string, AccountView>;
  /** Accounts whose state could not be read: left out, and said so, rather than shown as having no advance. */
  failed: { account: AccountRecord; error: string }[];
};

/** Every registered account as the chain has it now, reading the vesting address once. */
async function fetchViews(chain: Chain, accounts: AccountRecord[]): Promise<Views> {
  const [streams, now, asset] = await Promise.all([
    fetchAllStreams(chain),
    chain.adelanto.now(),
    chain.adelanto.streamAsset(),
  ]);
  const byAccount = new Map<string, Stream[]>();
  for (const s of streams) {
    if (s.datum.beneficiary.kind !== "script") continue;
    // As the client's fetchStreams does: a UTxO that does not count as a stream is left out of every figure.
    if (!chain.offchain.countsAsStream(s, asset, now)) continue;
    const list = byAccount.get(s.datum.beneficiary.hash) ?? [];
    list.push(s);
    byAccount.set(s.datum.beneficiary.hash, list);
  }
  const views = new Map<string, AccountView>();
  const failed: Views["failed"] = [];
  // A few at a time, to stay within the provider's rate limit.
  for (let i = 0; i < accounts.length; i += 4) {
    await Promise.all(
      accounts.slice(i, i + 4).map(async (account) => {
        const scripts = chain.adelanto.account(asParams(account.params));
        let state;
        try {
          state = await chain.adelanto.fetchState(asParams(account.params));
        } catch (error) {
          // Only a missing state means "no state"; a failed read is not an empty account (as in fetchAccount).
          if (!/No state UTxO/.test(errorMessage(error))) {
            failed.push({ account, error: errorMessage(error) });
            return;
          }
          state = null;
        }
        views.set(account.id, {
          hash: scripts.hash,
          stateAddress: scripts.stateAddress,
          state: state?.state ?? null,
          stateUtxo: state?.utxo ?? null,
          streams: byAccount.get(scripts.hash) ?? [],
          now,
          readAt: Date.now(),
        });
      }),
    );
  }
  return { byId: views, failed };
}

/** Shown when a request closed before this lender could fund it. Nothing was sent. */
const REQUEST_CLOSED =
  "This request was cancelled or already funded before your offer reached it. Nothing was sent; the list is refreshed.";

/** How often the page reads the accounts and their advances on chain again. */
const VIEWS_POLL_MS = 30_000;

export function LenderView() {
  const { chain, error: chainError } = useChain();
  const { wallet, balance, refreshBalance } = useWallet();
  const accounts = useLoad(() => listAccounts(), []);
  const advances = useLoad(() => listAdvances(), []);
  const params = useSettings(chain);
  // Read the chain again when the set of accounts changes, not on every re-read of the same list.
  const accountIds = (accounts.data ?? []).map((a) => a.id).join(",");
  const views = useLoad(
    chain && accounts.data ? () => fetchViews(chain, accounts.data!) : null,
    [chain, accounts.data !== null, accountIds],
  );
  // Bumped on every re-read, so each request's limit is quoted again.
  const [round, setRound] = useState(0);
  // A request that closed while this lender was funding it (the row is gone by then).
  const [closedNotice, setClosedNotice] = useState<string | null>(null);

  // Requests change often; accounts, advances on chain and limits less so.
  useEffect(() => {
    const requests = setInterval(advances.reload, 15_000);
    const chainState = setInterval(() => {
      void accounts.reload();
      void views.reload();
      setRound((r) => r + 1);
    }, VIEWS_POLL_MS);
    return () => {
      clearInterval(requests);
      clearInterval(chainState);
    };
  }, [advances.reload, accounts.reload, views.reload]);

  // The balance decides whether a request can be funded: read it fresh here.
  useEffect(() => {
    void refreshBalance();
  }, [refreshBalance]);

  const byId = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);
  const list = advances.data ?? [];
  const open = list.filter((a) => a.status === "requested");
  const offered = list.filter((a) => a.status === "offered");
  const done = list.filter((a) => a.status === "completed");
  const liens = (accounts.data ?? []).flatMap((a) => {
    const v = views.data?.byId.get(a.id);
    return v?.state?.lien ? [{ account: a, view: v }] : [];
  });
  const failed = views.data?.failed ?? [];

  const reloadAll = () => {
    setRound((r) => r + 1);
    return Promise.all([accounts.reload(), advances.reload(), views.reload(), refreshBalance(), params.reload()]);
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
        {closedNotice && (
          <Notice tone="warn">
            {closedNotice}{" "}
            <button type="button" className="btn-link" onClick={() => setClosedNotice(null)}>
              Dismiss
            </button>
          </Notice>
        )}
        <ErrorLine
          message={params.error && `Could not read the protocol settings: ${params.error}`}
          onRetry={() => void params.reload()}
        />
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
                  view={views.data?.byId.get(r.accountId)}
                  round={round}
                  tusd={balance?.tusd ?? null}
                  onChange={reloadAll}
                  onClosed={setClosedNotice}
                />
              ))}
            {offered.length > 0 && chain && (
              <div className="subsection">
                <h3>Funded, waiting for the worker to approve</h3>
                {offered.map((r) => (
                  <OfferedRow
                    key={r.id}
                    chain={chain}
                    wallet={wallet}
                    request={r}
                    account={byId.get(r.accountId)}
                    view={views.data?.byId.get(r.accountId)}
                    onChange={reloadAll}
                  />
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
            <ErrorLine
              message={
                failed.length > 0
                  ? `Could not read ${failed.map((f) => f.account.label).join(", ")} on chain (${failed[0]!.error}). Their advances are left out of this list and of "Owed to you"; press Refresh to try again.`
                  : null
              }
            />
            {views.loading && !views.data && (
              <div className="card-body">
                <Skeleton lines={3} />
              </div>
            )}
            {views.data && liens.length === 0 && failed.length === 0 && (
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
  view,
  round,
  tusd,
  onChange,
  onClosed,
}: {
  chain: Chain;
  wallet: ConnectedWallet | null;
  params: Params;
  request: AdvanceRecord;
  account: AccountRecord | undefined;
  /** The account on chain, once read: it may still be repaying an advance. */
  view: AccountView | undefined;
  /** Changes whenever the page reads the chain again: quote the limit again then. */
  round: number;
  tusd: bigint | null;
  onChange: () => unknown;
  /** The request closed before it could be funded: say so on the page. */
  onClosed: (message: string) => void;
}) {
  // The limit shrinks as the worker earns, so it is quoted again on every refresh.
  const quote = useLoad(
    account ? () => chain.adelanto.quoteAdvance(asParams(account.params)) : null,
    [account?.id, round],
  );
  const [stage, setStage] = useState<"idle" | "building" | "wallet" | "message" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const principal = BigInt(request.principal);
  const debt = chain.offchain.advanceDebt(principal, params.feeBps);
  // One advance at a time: the quote ignores an open one, so check the account itself.
  const repaying = view?.state?.lien != null;
  const overLimit = !repaying && quote.data !== null && principal > quote.data.limit;
  const ownRequest = wallet !== null && account?.params.owner === wallet.keyHash;
  const insufficient = tusd !== null && tusd < principal;
  const busy = stage !== "idle";

  async function fund() {
    if (!wallet || !account) return;
    setStage("building");
    setError(null);
    try {
      // The list is polled; check this request is still open before asking the wallet anything.
      const { advance } = await getAdvance(request.id);
      if (advance.status !== "requested") throw new Error(REQUEST_CLOSED);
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
      const message = errorMessage(e);
      if (message === REQUEST_CLOSED || /This advance is (cancelled|offered|completed)/.test(message)) {
        // The row goes with the next refresh, so the page says it.
        onClosed(REQUEST_CLOSED);
        void onChange();
      } else {
        setError(message);
      }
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
          <strong className="num">
            {repaying ? "none while repaying" : quote.data ? `${formatAmount(quote.data.limit)} tUSD` : "…"}
          </strong>
        </Line>
        <Line label={`Fee to you (${formatBps(params.feeBps)}, rounded up to whole tUSD)`}>
          <strong className="num good">+{formatAmount(debt - principal)} tUSD</strong>
        </Line>
        <Line label="Repaid from">
          <strong>the worker&apos;s next withdrawals</strong>
        </Line>
      </div>
      {repaying && (
        <Notice tone="warn">
          This account is still repaying an advance. It can&apos;t take another until that one is repaid.
        </Notice>
      )}
      {overLimit && (
        <Notice tone="warn">
          The request is now above the account&apos;s limit, which shrinks as the worker earns, so it can&apos;t be
          funded. The worker needs to cancel it and ask for less.
        </Notice>
      )}
      {insufficient && (
        <Notice tone="warn">
          Not enough tUSD in your wallet to fund this request: you hold {formatAmount(tusd!)} tUSD. Press Refresh after
          topping up.
        </Notice>
      )}
      {ownRequest && <Notice tone="warn">This is your own account: a lender must use another wallet.</Notice>}
      {!account && (
        <Notice tone="warn">This request&apos;s account is not listed here yet. Press Refresh.</Notice>
      )}
      <button
        type="button"
        className="btn btn-primary btn-lg btn-block"
        onClick={fund}
        disabled={!wallet || !account || busy || repaying || overLimit || insufficient || ownRequest || params.paused}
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
  chain,
  wallet,
  request,
  account,
  view,
  onChange,
}: {
  chain: Chain;
  wallet: ConnectedWallet | null;
  request: AdvanceRecord;
  account: AccountRecord | undefined;
  view: AccountView | undefined;
  onChange: () => unknown;
}) {
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"idle" | "withdraw" | "complete">("idle");
  const mine = wallet !== null && request.offer?.lenderAddress === wallet.address;
  // The account owes this lender on chain while the record still says "offered": the worker
  // approved, and their browser did not record it.
  const lien = view?.state?.lien ?? null;
  const openedOnChain = mine && lien !== null && lien.lenderKey === wallet!.keyHash;

  async function change(action: "withdraw" | "complete") {
    if (!wallet || !request.offer) return;
    setError(null);
    setStage(action);
    try {
      if (action === "complete") {
        const txHash = request.offer.txHash;
        await chain.provider.fetchTxInfo(txHash).catch(() => {
          throw new Error("Your offered transaction was not found on chain, so it can't be marked completed.");
        });
        await sendWithRetry(await signChange(wallet, advanceAction(request.id, { action: "complete", txHash })));
      } else {
        await send(await signChange(wallet, advanceAction(request.id, { action: "withdraw" })));
      }
      void onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStage("idle");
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
      {openedOnChain ? (
        <span className="small">
          The account owes you on chain, so the worker most likely approved this, but it was not recorded here.{" "}
          <button type="button" className="btn-link" onClick={() => void change("complete")} disabled={stage !== "idle"}>
            {stage === "complete" ? "Confirm in your wallet…" : "Mark as completed"}
          </button>
        </span>
      ) : (
        mine && (
          <span className="small">
            You signed first. Funds move as soon as the worker approves.{" "}
            <button type="button" className="btn-link" onClick={() => void change("withdraw")} disabled={stage !== "idle"}>
              {stage === "withdraw" ? "Confirm in your wallet…" : "Withdraw offer"}
            </button>
            <span className="muted">
              {" "}
              Withdrawing takes the offer off this page, but the transaction you signed stays valid until one of the
              coins it spends is spent: a worker who already loaded it can still approve it.
            </span>
          </span>
        )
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
