"use client";

import type { Params, Stream } from "adelanto-off-chain";
import { useEffect, useMemo, useState } from "react";

import { advanceAction, listAccounts, listAdvances } from "@/lib/api";
import { type AccountView, asParams, type Chain, explorerTx, fetchAllStreams, fetchParams } from "@/lib/chain";
import { errorMessage } from "@/lib/errors";
import { formatAmount, formatBps, formatTime, percentOf } from "@/lib/format";
import { useChain, useLoad } from "@/lib/hooks";
import type { AccountRecord, AdvanceRecord } from "@/lib/types";
import { type ConnectedWallet, useWallet } from "@/lib/wallet";

import { ClaimPanel } from "./claim";
import { Badge, Card, ErrorLine, Mono, Notice, Progress, Stat, TxLink } from "./ui";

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

  return (
    <>
      <h1>Lender</h1>
      <p className="lead">
        Fund a worker&apos;s request against pay that has not vested yet. The account takes a lien for the principal plus
        the fee, and every claim repays you first. You can trigger a claim yourself while you are owed money.
      </p>
      <ErrorLine message={chainError} />
      <ErrorLine message={params.error && `Could not read Settings: ${params.error}`} />
      {!wallet && <Notice>Connect your wallet to fund requests or claim repayments.</Notice>}
      {params.data && (
        <div className="stats">
          <Stat label="Max advance" value={formatBps(params.data.maxAdvanceBps)} hint="of unvested pay" />
          <Stat label="Fee" value={formatBps(params.data.feeBps)} hint="your return per advance" />
          {wallet && balance && <Stat label="Your tUSD" value={formatAmount(balance.tusd)} />}
          <Stat label="Advances" value={params.data.paused ? <Badge tone="warn">Paused</Badge> : <Badge tone="good">Open</Badge>} />
        </div>
      )}

      <Card
        title="Open requests"
        actions={
          <button className="button small ghost" onClick={reloadAll} disabled={advances.loading}>
            {advances.loading ? "Loading…" : "Refresh"}
          </button>
        }
      >
        <ErrorLine message={advances.error} />
        {open.length === 0 && <p className="muted">No open requests.</p>}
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
      </Card>

      {offered.length > 0 && (
        <Card title="Waiting for the worker's signature">
          {offered.map((r) => (
            <OfferedRow key={r.id} chain={chain} wallet={wallet} request={r} account={byId.get(r.accountId)} onChange={reloadAll} />
          ))}
        </Card>
      )}

      <Card title="Active liens">
        <ErrorLine message={views.error} />
        {views.loading && !views.data && <p className="muted">Reading accounts from the chain…</p>}
        {views.data && liens.length === 0 && <p className="muted">No account has an open lien.</p>}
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
              advance={done.find((a) => a.accountId === account.id && a.offer?.lenderAddress === view.state?.lien?.lenderAddress)}
              onChange={reloadAll}
            />
          ))}
      </Card>

      {done.length > 0 && chain && (
        <Card title="Completed advances">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num">Principal</th>
                  <th className="num">Debt</th>
                  <th>Date</th>
                  <th>Transaction</th>
                </tr>
              </thead>
              <tbody>
                {done.map((a) => (
                  <tr key={a.id}>
                    <td>{byId.get(a.accountId)?.label ?? <Mono value={a.accountId} />}</td>
                    <td className="num">{formatAmount(BigInt(a.principal))}</td>
                    <td className="num">{a.offer ? formatAmount(BigInt(a.offer.debt)) : "–"}</td>
                    <td className="small-text">{formatTime(a.updatedAt)}</td>
                    <td>{a.txHash && <TxLink url={explorerTx(chain.config, a.txHash)} hash={a.txHash} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const principal = BigInt(request.principal);
  const debt = chain.offchain.advanceDebt(principal, params.feeBps);
  const overLimit = quote.data !== null && principal > quote.data.limit;
  const ownRequest = wallet !== null && account?.params.owner === wallet.keyHash;

  async function fund() {
    if (!wallet || !account) return;
    setBusy(true);
    setError(null);
    try {
      // Build with the lender as payer and sign as the lender; the worker signs next.
      const { built, plan } = await chain.adelanto.advance(wallet.api, asParams(account.params), principal);
      await built.sign({ signers: wallet.api });
      await advanceAction(request.id, {
        action: "offer",
        tx: built.toJSON(),
        lenderAddress: wallet.address,
        debt: plan.debt.toString(),
      });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" style={{ boxShadow: "none" }}>
      <div className="split">
        <span>
          <strong>{account?.label ?? "Unknown account"}</strong> asks for <strong>{formatAmount(principal)} tUSD</strong>
        </span>
        <span className="muted small-text">{formatTime(request.createdAt)}</span>
      </div>
      <dl className="kv">
        <dt>Account</dt>
        <dd>
          <Mono value={request.accountId} />
        </dd>
        <dt>Debt if funded</dt>
        <dd>
          {formatAmount(debt)} tUSD (fee {formatAmount(debt - principal)})
        </dd>
        <dt>Collateral now</dt>
        <dd>
          {quote.data
            ? `${formatAmount(quote.data.collateral)} tUSD unvested; limit ${formatAmount(quote.data.limit)} tUSD`
            : quote.error ?? "reading…"}
        </dd>
      </dl>
      {overLimit && (
        <Notice tone="warn">The request is above the account&apos;s current limit; the transaction would be refused.</Notice>
      )}
      {tusd !== null && tusd < principal && (
        <Notice tone="warn">Your wallet holds {formatAmount(tusd)} tUSD, less than the principal.</Notice>
      )}
      {ownRequest && <Notice tone="warn">This is your own account: a lender must use another wallet.</Notice>}
      <div className="row">
        <button className="button" onClick={fund} disabled={!wallet || !account || busy || overLimit || ownRequest || params.paused}>
          {busy ? "Building and signing…" : "Fund and sign"}
        </button>
        <span className="muted small-text">
          You sign first; the transaction is stored here until the worker signs and submits it.
        </span>
      </div>
      <ErrorLine message={error} />
    </div>
  );
}

function OfferedRow({
  chain,
  wallet,
  request,
  account,
  onChange,
}: {
  chain: Chain | null;
  wallet: ConnectedWallet | null;
  request: AdvanceRecord;
  account: AccountRecord | undefined;
  onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const mine = wallet !== null && request.offer?.lenderAddress === wallet.address;

  async function withdraw() {
    setError(null);
    try {
      await advanceAction(request.id, { action: "withdraw" });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="split" style={{ padding: "0.4rem 0", borderBottom: "1px solid var(--border)" }}>
      <span>
        {account?.label ?? <Mono value={request.accountId} />}: {formatAmount(BigInt(request.principal))} tUSD
        {mine && <Badge tone="info">your offer</Badge>}
      </span>
      <span className="small-text">
        {request.offer && chain && <Mono value={request.offer.txHash} />}{" "}
        {mine && (
          <button className="link-button" onClick={withdraw}>
            Withdraw offer
          </button>
        )}
      </span>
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
    <div className="card" style={{ boxShadow: "none" }}>
      <div className="split">
        <strong>{account.label}</strong>
        {isLender ? <Badge tone="info">You are the lender</Badge> : <Mono value={lien.lenderAddress} />}
      </div>
      <div className="stats">
        <Stat label="Debt left" value={`${formatAmount(lien.debt)} tUSD`} />
        {original !== null && <Stat label="Original debt" value={`${formatAmount(original)} tUSD`} />}
        {repaid !== null && <Stat label="Repaid" value={`${formatAmount(repaid)} tUSD`} />}
      </div>
      {original !== null && repaid !== null && <Progress value={percentOf(repaid, original)} label="Repaid" />}
      {original === null && <p className="muted small-text">Opened outside this app: the original debt is not known here.</p>}
      {isLender && wallet ? (
        <ClaimPanel chain={chain} account={account} view={view} params={params} wallet={wallet} role="lender" onDone={onChange} />
      ) : (
        <p className="muted small-text">Only the worker or this lien&apos;s lender can trigger a claim.</p>
      )}
    </div>
  );
}
