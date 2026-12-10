"use client";

import type { BuiltTx } from "@meshsdk/core";
import type { Params } from "adelanto-off-chain";
import { type FormEvent, useEffect, useState } from "react";

import { advanceAction, getAdvance, listAccounts, listAdvances, registerAccount, requestAdvance } from "@/lib/api";
import { type AccountView, asParams, type Chain, explorerTx, fetchAccount, fetchParams } from "@/lib/chain";
import { errorMessage } from "@/lib/errors";
import { formatAmount, formatBps, formatTime, parseAmount } from "@/lib/format";
import { useChain, useLoad, useTx } from "@/lib/hooks";
import type { AccountParamsJson, AccountRecord, AdvanceRecord } from "@/lib/types";
import { type ConnectedWallet, useWallet } from "@/lib/wallet";

import { ClaimPanel } from "./claim";
import { EarnedTicker, StreamTable } from "./streams";
import { Badge, Card, ErrorLine, Mono, Notice, Stat, TxLink, TxStatus } from "./ui";

export function WorkerView() {
  const { chain, error: chainError } = useChain();
  const { wallet } = useWallet();
  const accounts = useLoad(wallet ? () => listAccounts(wallet.keyHash) : null, [wallet?.keyHash]);
  const params = useLoad(chain ? () => fetchParams(chain) : null, [chain]);
  const [selected, setSelected] = useState<string>("");

  const mine = accounts.data ?? [];
  const account = mine.find((a) => a.id === selected) ?? mine[0];

  return (
    <>
      <h1>Worker</h1>
      <p className="lead">
        Your Pay Account receives your pay streams. Claim what has vested at any time, or ask a lender to advance part of
        what has not vested yet.
      </p>
      <ErrorLine message={chainError} />
      <ErrorLine message={params.error && `Could not read Settings: ${params.error}`} />
      {!wallet && <Notice>Connect your wallet to see or open your Pay Account.</Notice>}
      <ErrorLine message={accounts.error} />

      {wallet && chain && mine.length > 1 && (
        <div className="field" style={{ marginBottom: "1rem", maxWidth: 420 }}>
          <label htmlFor="account">Pay Account</label>
          <select id="account" value={account?.id ?? ""} onChange={(e) => setSelected(e.target.value)}>
            {mine.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label} · {a.id.slice(0, 10)}…
              </option>
            ))}
          </select>
        </div>
      )}

      {wallet && chain && account && params.data && (
        <AccountPanel key={account.id} chain={chain} wallet={wallet} account={account} params={params.data} />
      )}

      {wallet && chain && accounts.data && (
        <OpenAccount chain={chain} wallet={wallet} first={mine.length === 0} onOpened={accounts.reload} />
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
  const tx = useTx(onOpened);

  async function register(params: AccountParamsJson, txHash: string) {
    try {
      await registerAccount({ params, label, openTxHash: txHash });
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
    await tx.run("Open Pay Account", async () => {
      const { built, params } = await chain.adelanto.openAccount(wallet.api);
      await built.sign();
      await built.submit();
      // The parameters are what employers and lenders need to find the account.
      await register(params, built.txHash);
      return built.txHash;
    });
  }

  return (
    <Card title={first ? "Open your Pay Account" : "Open another Pay Account"}>
      {first && (
        <p className="muted">
          A Pay Account is a script owned by your key. Employers stream pay to it; claims and advances go through it. It
          is opened once, which costs a few tADA (the minimum ada of its state output and the deposit that registers
          its stake credential), and registered here so employers and lenders can find it.
        </p>
      )}
      <form className="row" onSubmit={open}>
        <div className="field">
          <label htmlFor="label">Name</label>
          <input id="label" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <button className={first ? "button" : "button ghost"} type="submit" disabled={tx.busy || label.trim() === ""}>
          Open Pay Account
        </button>
      </form>
      <TxStatus state={tx.state} onDismiss={tx.reset} />
      {unregistered && (
        <Notice tone="warn">
          The account was opened but could not be registered: {registerError}{" "}
          <button className="link-button" onClick={() => void register(unregistered.params, unregistered.txHash)}>
            Register again
          </button>
        </Notice>
      )}
    </Card>
  );
}

function AccountPanel({
  chain,
  wallet,
  account,
  params,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  account: AccountRecord;
  params: Params;
}) {
  const view = useLoad(() => fetchAccount(chain, account.params), [account.id]);
  const { refreshBalance } = useWallet();
  const reload = () => {
    view.reload();
    void refreshBalance();
  };
  // The chain moves on its own (lender claims, new streams): re-read every 30 s.
  useEffect(() => {
    const timer = setInterval(view.reload, 30_000);
    return () => clearInterval(timer);
  }, [view.reload]);

  const v = view.data;
  const asset = { policyId: params.streamPolicyId, assetName: params.streamAssetName };
  const lien = v?.state?.lien ?? null;

  return (
    <>
      <Card
        title={
          <>
            {account.label}{" "}
            {v?.state === null ? (
              <Badge tone="warn">Not on chain yet</Badge>
            ) : lien ? (
              <Badge tone="warn">Lien open</Badge>
            ) : v ? (
              <Badge tone="good">No lien</Badge>
            ) : null}
          </>
        }
        actions={
          <button className="button small ghost" onClick={view.reload} disabled={view.loading}>
            {view.loading ? "Loading…" : "Refresh"}
          </button>
        }
      >
        <dl className="kv">
          <dt>Account id</dt>
          <dd>
            <Mono value={account.id} short={false} />
          </dd>
          {v && (
            <>
              <dt>State address</dt>
              <dd>
                <Mono value={v.stateAddress} />
              </dd>
            </>
          )}
          {account.openTxHash && (
            <>
              <dt>Opened in</dt>
              <dd>
                <TxLink url={explorerTx(chain.config, account.openTxHash)} hash={account.openTxHash} />
              </dd>
            </>
          )}
          {lien && (
            <>
              <dt>Debt</dt>
              <dd>
                <strong>{formatAmount(lien.debt)} tUSD</strong> to <Mono value={lien.lenderAddress} />, repaid first from
                every claim
              </dd>
            </>
          )}
        </dl>
        <ErrorLine message={view.error} />
        {v?.state === null && (
          <Notice tone="warn">
            The account&apos;s state output is not on chain yet. If you just opened it, wait for the transaction to be
            included; this page refreshes every 30 seconds.
          </Notice>
        )}
        {v && v.streams.length > 0 && <EarnedTicker chain={chain} streams={v.streams} asset={asset} />}
      </Card>

      {v && v.state && (
        <Card title="Claim">
          <ClaimPanel chain={chain} account={account} view={v} params={params} wallet={wallet} role="owner" onDone={reload} />
        </Card>
      )}

      {v && (
        <Card title="Streams">
          <StreamTable chain={chain} streams={v.streams} asset={asset} />
        </Card>
      )}

      {v && v.state && (
        <AdvancePanel chain={chain} wallet={wallet} account={account} view={v} params={params} onDone={reload} />
      )}
    </>
  );
}

function AdvancePanel({
  chain,
  wallet,
  account,
  view,
  params,
  onDone,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  account: AccountRecord;
  view: AccountView;
  params: Params;
  onDone: () => void;
}) {
  const quote = useLoad(() => chain.adelanto.quoteAdvance(asParams(account.params)), [account.id, view]);
  const requests = useLoad(() => listAdvances(account.id), [account.id]);
  const [principal, setPrincipal] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setInterval(requests.reload, 15_000);
    return () => clearInterval(timer);
  }, [requests.reload]);

  const lien = view.state?.lien ?? null;
  const amount = parseAmount(principal);
  const limit = quote.data?.limit ?? 0n;
  const debt = amount !== null ? chain.offchain.advanceDebt(amount, params.feeBps) : null;
  const open = (requests.data ?? []).find((r) => r.status === "requested" || r.status === "offered");

  async function request(event: FormEvent) {
    event.preventDefault();
    if (amount === null) return;
    setBusy(true);
    setError(null);
    try {
      await requestAdvance(account.id, amount);
      setPrincipal("");
      requests.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Advance"
      actions={
        <button className="button small ghost" onClick={() => (quote.reload(), requests.reload())}>
          Refresh
        </button>
      }
    >
      <ErrorLine message={quote.error && `Quote: ${quote.error}`} />
      {quote.data && (
        <div className="stats">
          <Stat label="Unvested collateral" value={`${formatAmount(quote.data.collateral)} tUSD`} hint="from streams by other lockers" />
          <Stat label="You can borrow up to" value={`${formatAmount(quote.data.limit)} tUSD`} hint={`debt ≤ ${formatBps(quote.data.params.maxAdvanceBps)} of collateral`} />
          <Stat label="Fee" value={formatBps(quote.data.params.feeBps)} hint="added to the debt" />
        </div>
      )}

      {params.paused && <Notice tone="warn">New advances are paused in Settings. Claims still work.</Notice>}
      {lien && (
        <Notice>
          You have an open advance ({formatAmount(lien.debt)} tUSD left to repay). One advance at a time: it closes when
          claims have repaid it.
        </Notice>
      )}

      {!lien && !open && !params.paused && (
        <form className="form" onSubmit={request}>
          <div className="row">
            <div className="field">
              <label htmlFor="principal">Amount to receive now (tUSD)</label>
              <input id="principal" inputMode="numeric" value={principal} onChange={(e) => setPrincipal(e.target.value)} placeholder={limit > 0n ? `up to ${formatAmount(limit)}` : "0"} />
            </div>
            <button className="button" type="submit" disabled={busy || amount === null || amount > limit}>
              Request advance
            </button>
          </div>
          {amount !== null && debt !== null && (
            <p className={amount > limit ? "error-text" : "muted"}>
              {amount > limit
                ? `Over your limit of ${formatAmount(limit)} tUSD.`
                : `You receive ${formatAmount(amount)} tUSD now and owe ${formatAmount(debt)} tUSD (fee ${formatAmount(debt - amount)}), repaid from your next claims.`}
            </p>
          )}
          {limit === 0n && quote.data && (
            <p className="muted small-text">Nothing to borrow against yet: an employer has to stream pay to this account first.</p>
          )}
          <ErrorLine message={error} />
        </form>
      )}

      <h3>Your requests</h3>
      <ErrorLine message={requests.error} />
      {(requests.data ?? []).length === 0 && <p className="muted">No requests yet.</p>}
      {(requests.data ?? []).map((r) => (
        <RequestItem
          key={`${r.id}-${r.status}`}
          chain={chain}
          wallet={wallet}
          account={account}
          view={view}
          params={params}
          request={r}
          onChange={() => {
            requests.reload();
            onDone();
          }}
        />
      ))}
    </Card>
  );
}

/** What an offered transaction really does, read from its outputs (not from the server's record). */
type OfferTerms = {
  principalToYou: bigint;
  debt: bigint | null;
  lenderAddress: string | null;
  stateKept: boolean;
  missing: string[];
};

function readTerms(chain: Chain, built: BuiltTx, view: AccountView, params: Params): OfferTerms {
  const unit = chain.offchain.unitOf(params.streamPolicyId, params.streamAssetName);
  const owner = view.state?.ownerAddress ?? "";
  let principalToYou = 0n;
  let debt: bigint | null = null;
  let lenderAddress: string | null = null;
  let stateKept = false;
  for (const output of built.outputs) {
    if (output.address === owner) principalToYou += output.value[unit] ?? 0n;
    if (output.address === view.stateAddress && output.datum?.type === "inline") {
      try {
        const next = chain.offchain.decodeAccountState(output.datum.data.content, chain.config.networkId);
        stateKept = next.ownerAddress === owner;
        debt = next.lien?.debt ?? null;
        lenderAddress = next.lien?.lenderAddress ?? null;
      } catch {
        stateKept = false;
      }
    }
  }
  return { principalToYou, debt, lenderAddress, stateKept, missing: built.missing.map((k) => k.keyHash) };
}

function RequestItem({
  chain,
  wallet,
  account,
  view,
  params,
  request,
  onChange,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  account: AccountRecord;
  view: AccountView;
  params: Params;
  request: AdvanceRecord;
  onChange: () => void;
}) {
  const offer = useLoad(
    request.status === "offered"
      ? async () => {
          const { offerTx } = await getAdvance(request.id);
          if (offerTx === null) throw new Error("The offer has no transaction");
          const built = await chain.adelanto.builder.restore(offerTx as never);
          return { built, terms: readTerms(chain, built, view, params) };
        }
      : null,
    [request.id, request.status],
  );
  const tx = useTx(onChange);
  const [error, setError] = useState<string | null>(null);
  const principal = BigInt(request.principal);
  const t = offer.data?.terms;
  const termsOk =
    t !== undefined && t.stateKept && t.principalToYou >= principal && t.debt !== null && t.missing.every((k) => k === account.params.owner);

  async function accept() {
    if (!offer.data) return;
    const { built } = offer.data;
    await tx.run("Accept advance", async () => {
      await built.sign({ signers: wallet.api, partial: false });
      await built.submit();
      await advanceAction(request.id, { action: "complete", txHash: built.txHash }).catch(() => undefined);
      return built.txHash;
    });
  }

  async function cancel() {
    setError(null);
    try {
      await advanceAction(request.id, { action: "cancel" });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const tone = { requested: "info", offered: "warn", completed: "good", cancelled: "neutral" } as const;
  return (
    <div className="card" style={{ boxShadow: "none" }}>
      <div className="split">
        <span>
          <strong>{formatAmount(principal)} tUSD</strong> <Badge tone={tone[request.status]}>{request.status}</Badge>
        </span>
        <span className="muted small-text">{formatTime(request.createdAt)}</span>
      </div>
      {request.status === "requested" && (
        <p className="muted small-text">
          Waiting for a lender to fund it.{" "}
          <button className="link-button" onClick={cancel}>
            Cancel request
          </button>
        </p>
      )}
      {request.status === "offered" && (
        <>
          <ErrorLine message={offer.error && `Could not read the offer: ${offer.error}`} />
          {t && (
            <dl className="kv">
              <dt>You receive</dt>
              <dd>{formatAmount(t.principalToYou)} tUSD</dd>
              <dt>Debt recorded</dt>
              <dd>{t.debt === null ? "none (invalid offer)" : `${formatAmount(t.debt)} tUSD`}</dd>
              <dt>Lender</dt>
              <dd>{t.lenderAddress ? <Mono value={t.lenderAddress} /> : "unknown"}</dd>
              <dt>Transaction</dt>
              <dd>
                <Mono value={offer.data!.built.txHash} />
              </dd>
            </dl>
          )}
          {t && !termsOk && (
            <Notice tone="bad">
              This transaction does not match your request (it pays you less than {formatAmount(principal)} tUSD, records
              no lien, or needs other signatures). Do not sign it.
            </Notice>
          )}
          <div className="row">
            <button className="button" onClick={accept} disabled={!termsOk || tx.busy}>
              Sign and submit
            </button>
            <button className="button ghost" onClick={cancel} disabled={tx.busy}>
              Decline
            </button>
          </div>
        </>
      )}
      {request.status === "completed" && request.txHash && (
        <p className="small-text">
          Advanced in <TxLink url={explorerTx(chain.config, request.txHash)} hash={request.txHash} />
        </p>
      )}
      <TxStatus state={tx.state} onDismiss={tx.reset} />
      <ErrorLine message={error} />
    </div>
  );
}
