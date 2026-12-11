"use client";

import type { BuiltTx } from "@meshsdk/core";
import type { Params } from "adelanto-off-chain";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";

import { advanceAction, getAdvance, listAdvances, requestAdvance, send } from "@/lib/api";
import { type AccountView, asParams, type Chain } from "@/lib/chain";
import { errorMessage } from "@/lib/errors";
import { formatAmount, formatBps, formatDuration, parseAmount, shorten } from "@/lib/format";
import { useLoad } from "@/lib/hooks";
import { signChange } from "@/lib/sign";
import type { AccountRecord, AdvanceRecord } from "@/lib/types";
import type { ConnectedWallet } from "@/lib/wallet";

import { SplitBar } from "./claim";
import { ArrowLeft, ArrowRight, ArrowsClockwise, CheckCircle, HandCoins, Info, Lightning, PaperPlaneTilt, Pause } from "./icons";
import { TxProgress, useTxFlow } from "./tx";
import { Badge, Dialog, ErrorLine, Line, Mono, Notice, Segments, Skeleton, Steps } from "./ui";

// The worker's side of an advance: ask for an amount, wait for a lender to
// build and sign the transaction, then check it and approve it. The terms
// shown before approving are read from the transaction itself, not from the
// server's record.

/** What an offered transaction really does, read from its outputs. */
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

type Wizard = 0 | 1 | 2 | 3;

export function AdvanceCard({
  chain,
  wallet,
  account,
  view,
  params,
  rate,
  onDone,
}: {
  chain: Chain;
  wallet: ConnectedWallet;
  account: AccountRecord;
  view: AccountView;
  params: Params;
  /** tUSD per second across vesting streams, for the repayment estimate. */
  rate: number;
  onDone: () => void;
}) {
  const quote = useLoad(() => chain.adelanto.quoteAdvance(asParams(account.params)), [account.id, view]);
  const requests = useLoad(() => listAdvances(account.id), [account.id]);
  const [wizard, setWizard] = useState<Wizard>(0);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const timer = setInterval(requests.reload, 15_000);
    return () => clearInterval(timer);
  }, [requests.reload]);

  const open = (requests.data ?? []).find((r) => r.status === "requested" || r.status === "offered");
  const offer = useLoad(
    open?.status === "offered"
      ? async () => {
          const { offerTx } = await getAdvance(open.id);
          if (offerTx === null) throw new Error("The offer has no transaction");
          const built = await chain.adelanto.builder.restore(offerTx as never);
          return { built, terms: readTerms(chain, built, view, params) };
        }
      : null,
    [open?.id, open?.status],
  );
  const flow = useTxFlow(() => {
    requests.reload();
    onDone();
  });

  const lien = view.state?.lien ?? null;
  const limit = quote.data?.limit ?? 0n;

  async function approve() {
    if (!offer.data || !open) return;
    const { built } = offer.data;
    const principal = BigInt(open.principal);
    await flow.run(
      `Approve advance · receive ${formatAmount(principal)} tUSD`,
      async ({ signing, confirming }) => {
        // Marking the advance completed is signed before the transaction, so
        // the record follows once it is submitted without another prompt.
        confirming();
        const completed = await signChange(wallet, advanceAction(open.id, { action: "complete", txHash: built.txHash }));
        // The lender pays the fee, so none is shown to the worker.
        signing();
        await built.sign({ signers: wallet.api, partial: false });
        await built.submit();
        await send(completed).catch(() => undefined);
        return built.txHash;
      },
    );
  }

  async function cancel() {
    if (!open) return;
    setCancelError(null);
    setCancelling(true);
    try {
      await send(await signChange(wallet, advanceAction(open.id, { action: "cancel" })));
      requests.reload();
    } catch (e) {
      setCancelError(errorMessage(e));
    } finally {
      setCancelling(false);
    }
  }

  const review = open?.status === "offered" && (
    <OfferReview
      principal={BigInt(open.principal)}
      offer={offer.data}
      error={offer.error}
      owner={account.params.owner}
      busy={flow.busy || cancelling}
      onApprove={approve}
      onDecline={cancel}
    />
  );

  let body;
  if (lien) {
    body = (
      <div className="callout">
        <Info size={20} aria-hidden="true" className="muted" />
        <span className="muted">One advance at a time. Once this one is repaid you can request another.</span>
      </div>
    );
  } else if (open) {
    const offered = open.status === "offered";
    body = (
      <div className={offered ? "flow flow-ready" : "flow"}>
        <div className="flow-head">
          <strong>
            {offered
              ? `Your advance is ready. Approve to receive ${formatAmount(BigInt(open.principal))} tUSD`
              : "Waiting for a lender"}
          </strong>
          <Badge tone={offered ? "info" : "good"}>{offered ? "Step 3 of 3" : "Step 2 of 3"}</Badge>
        </div>
        <Segments total={3} done={offered ? 2 : 1} label={offered ? "Step 3 of 3" : "Step 2 of 3"} />
        {offered ? (
          review
        ) : (
          <p className="muted small">
            You asked for {formatAmount(BigInt(open.principal))} tUSD. Your request is listed on the Lender page; this
            page checks for an offer every 15 seconds.
          </p>
        )}
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={() => setWizard(3)}>
            View progress
          </button>
          {!offered && (
            <button type="button" className="btn btn-link" onClick={cancel} disabled={cancelling}>
              {cancelling ? "Confirm in your wallet…" : "Cancel request"}
            </button>
          )}
        </div>
        <ErrorLine message={cancelError} />
      </div>
    );
  } else if (params.paused) {
    body = (
      <div className="feature">
        <span className="tile tile-muted" aria-hidden="true">
          <Pause size={22} />
        </span>
        <div className="stack-xs">
          <strong>Advances are paused</strong>
          <span className="muted">
            You can&apos;t request a new advance right now. Your pay keeps arriving and withdrawals always work.
          </span>
        </div>
      </div>
    );
  } else if (quote.error) {
    body = <ErrorLine message={`Could not work out your advance limit: ${quote.error}`} />;
  } else if (!quote.data) {
    body = <Skeleton lines={3} />;
  } else if (limit === 0n) {
    body = (
      <div className="feature">
        <span className="tile tile-muted" aria-hidden="true">
          <Lightning size={22} />
        </span>
        <div className="stack-xs">
          <strong>Nothing to borrow against yet</strong>
          <span className="muted">
            An advance is backed by pay you have not earned yet, in streams from an employer. Once a stream is running
            you can borrow up to {formatBps(quote.data.params.maxAdvanceBps)} of it, fee included.
          </span>
        </div>
      </div>
    );
  } else {
    body = (
      <div className="feature">
        <span className="tile tile-info" aria-hidden="true">
          <Lightning size={24} weight="fill" />
        </span>
        <div className="stack-xs">
          <strong className="title-md">Need money before payday?</strong>
          <span className="muted">
            Borrow up to <strong className="num ink">{formatAmount(limit)} tUSD</strong> today. A{" "}
            {formatBps(params.feeBps)} fee, repaid automatically from your next withdrawals.
          </span>
          <button type="button" className="btn btn-accent" onClick={() => setWizard(1)}>
            Get an advance <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <section className="card" aria-labelledby="advance-title">
      <h2 id="advance-title" className="sr-only">
        Advance
      </h2>
      <div className="card-body">
        {body}
        {wizard !== 3 && <TxProgress flow={flow} />}
      </div>
      <AdvanceWizard
        step={wizard}
        setStep={setWizard}
        chain={chain}
        wallet={wallet}
        account={account}
        params={params}
        limit={limit}
        rate={rate}
        open={open}
        lien={lien !== null}
        review={review}
        onRequested={requests.reload}
        onCancel={cancel}
        progress={<TxProgress flow={flow} />}
      />
    </section>
  );
}

function OfferReview({
  principal,
  offer,
  error,
  owner,
  busy,
  onApprove,
  onDecline,
}: {
  principal: bigint;
  offer: { built: BuiltTx; terms: OfferTerms } | null;
  error: string | null;
  owner: string;
  busy: boolean;
  onApprove: () => void;
  onDecline: () => void;
}) {
  if (error) return <ErrorLine message={`Could not read the offer: ${error}`} />;
  if (!offer) return <Skeleton lines={2} />;
  const t = offer.terms;
  const ok = t.stateKept && t.principalToYou >= principal && t.debt !== null && t.missing.every((k) => k === owner);
  return (
    <div className="stack-sm">
      <div className="receipt">
        <Line label="You receive">
          <strong className="num">{formatAmount(t.principalToYou)} tUSD</strong>
        </Line>
        <Line label="Total you'll owe" total>
          <strong className="num coral">{t.debt === null ? "none (invalid offer)" : `${formatAmount(t.debt)} tUSD`}</strong>
        </Line>
      </div>
      <details className="disclosure-inline">
        <summary>Offer details</summary>
        <div className="stack-xs small">
          <span>
            Lender {t.lenderAddress ? <Mono value={t.lenderAddress} /> : "unknown"}
          </span>
          <span>
            Transaction <Mono value={offer.built.txHash} />
          </span>
        </div>
      </details>
      {!ok && (
        <Notice tone="bad">
          This transaction does not match your request: it pays you less than {formatAmount(principal)} tUSD, records no
          debt, or needs other signatures. Do not sign it; decline it instead.
        </Notice>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={onApprove} disabled={!ok || busy}>
          Approve and receive {formatAmount(t.principalToYou)} tUSD
        </button>
        <button type="button" className="btn btn-ghost" onClick={onDecline} disabled={busy}>
          Decline
        </button>
      </div>
    </div>
  );
}

function AdvanceWizard({
  step,
  setStep,
  chain,
  wallet,
  account,
  params,
  limit,
  rate,
  open,
  lien,
  review,
  onRequested,
  onCancel,
  progress,
}: {
  step: Wizard;
  setStep: (step: Wizard) => void;
  chain: Chain;
  wallet: ConnectedWallet;
  account: AccountRecord;
  params: Params;
  limit: bigint;
  rate: number;
  open: AdvanceRecord | undefined;
  lien: boolean;
  review: ReactNode;
  onRequested: () => void;
  onCancel: () => void;
  progress: ReactNode;
}) {
  const [text, setText] = useState("");
  const [agree, setAgree] = useState(false);
  // The request is signed by the account's owner (a message, no transaction), then sent.
  const [stage, setStage] = useState<"idle" | "signing" | "sending">("idle");
  const busy = stage !== "idle";
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (step === 1) {
      setAgree(false);
      setError(null);
      setText((t) => (t === "" && limit > 0n ? (limit / 2n > 0n ? limit / 2n : limit).toString() : t));
    }
  }, [step, limit]);

  const amount = parseAmount(text);
  const valid = amount !== null && amount <= limit;
  const debt = amount !== null ? chain.offchain.advanceDebt(amount, params.feeBps) : null;
  const close = () => setStep(0);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!valid || amount === null || !agree) return;
    setStage("signing");
    setError(null);
    try {
      const signed = await signChange(wallet, requestAdvance(account.id, amount));
      setStage("sending");
      await send(signed);
      onRequested();
      setStep(3);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStage("idle");
    }
  }

  const presets = [
    { label: "25%", value: (limit * 25n) / 100n },
    { label: "50%", value: limit / 2n },
    { label: "Max", value: limit },
  ].filter((p) => p.value > 0n);

  const repayTime = debt !== null && rate > 0 ? formatDuration((Number(debt) / rate) * 1000) : null;
  const offered = open?.status === "offered";

  let content;
  let footer;
  if (step === 1) {
    content = (
      <>
        <h3 className="display-sm">How much do you need?</h3>
        <div className="amount-hero">
          <span className="figure-xxl num">{amount !== null ? formatAmount(amount) : "0"}</span>
          <span className="muted small">
            tUSD · limit {formatAmount(limit)} ({formatBps(params.maxAdvanceBps)} of your unearned pay, fee included)
          </span>
        </div>
        <input
          type="range"
          min={1}
          max={Number(limit)}
          step={1}
          value={amount !== null ? Math.min(Number(amount), Number(limit)) : 1}
          onChange={(e) => setText(e.target.value)}
          aria-label="Advance amount"
          aria-valuetext={`${amount !== null ? formatAmount(amount) : 0} tUSD`}
        />
        <div className="presets">
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              className="btn btn-ghost"
              aria-pressed={amount === p.value}
              onClick={() => setText(p.value.toString())}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="field">
          <label htmlFor="advance-amount">Amount (tUSD, whole units)</label>
          <input id="advance-amount" inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        {amount !== null && amount > limit && <p className="error-text">Over your limit of {formatAmount(limit)} tUSD.</p>}
        <div className="line line-total boxed">
          <span>Total you&apos;ll owe</span>
          <strong className="num coral">{debt !== null ? `${formatAmount(debt)} tUSD` : "—"}</strong>
        </div>
      </>
    );
    footer = (
      <button type="button" className="btn btn-primary btn-lg btn-block" disabled={!valid} onClick={() => setStep(2)}>
        Continue
      </button>
    );
  } else if (step === 2 && amount !== null && debt !== null) {
    content = (
      <form id="advance-review" onSubmit={submit} className="stack">
        <h3 className="display-sm">Review your advance</h3>
        <div className="receipt">
          <Line label="You receive">
            <strong className="num">{formatAmount(amount)} tUSD</strong>
          </Line>
          <Line label={`Fee (${formatBps(params.feeBps)})`}>
            <strong className="num">{formatAmount(debt - amount)} tUSD</strong>
          </Line>
          <Line label={<strong>Total you&apos;ll owe</strong>} total>
            <strong className="num coral">{formatAmount(debt)} tUSD</strong>
          </Line>
        </div>
        <div className="note-box">
          <strong className="row-icon">
            <ArrowsClockwise size={16} aria-hidden="true" /> How you&apos;ll repay
          </strong>
          <SplitBar toLender={1n} total={2n} label="Lender first, then all yours" />
          <div className="split-legend">
            <span className="coral">Lender first</span>
            <span>then all yours</span>
          </div>
          <span>
            The first {formatAmount(debt)} tUSD you withdraw goes to your lender
            {repayTime && <>, about {repayTime} of pay at your current rate</>}. After that, it&apos;s all yours. No due
            date, no late fees.
          </span>
        </div>
        <label className="check">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>I understand my next withdrawals repay this first, and that the total I owe is fixed.</span>
        </label>
        <p className="muted small">
          No money moves yet: a lender reviews the request and signs first, then you approve it here.
        </p>
        <ErrorLine message={error} />
      </form>
    );
    footer = (
      <button type="submit" form="advance-review" className="btn btn-primary btn-lg btn-block" disabled={!agree || busy}>
        {stage === "signing"
          ? "Sign the message in your wallet…"
          : stage === "sending"
            ? "Sending…"
            : `Request ${formatAmount(amount)} tUSD`}
      </button>
    );
  } else {
    const state = lien && !open ? "done" : offered ? "ready" : open ? "waiting" : "none";
    const principal = open ? BigInt(open.principal) : null;
    const title =
      state === "done"
        ? "Advance received"
        : state === "ready"
          ? "Your advance is ready"
          : state === "waiting"
            ? "Request sent"
            : "No open request";
    const body =
      state === "done"
        ? "It repays itself from your next withdrawals."
        : state === "ready"
          ? `A lender funded and signed it. Check the terms, then approve to receive ${formatAmount(principal!)} tUSD.`
          : state === "waiting"
            ? "Your request is listed on the Lender page. This page checks for an offer every 15 seconds; you can close it and come back."
            : "";
    content = (
      <>
        <div className="result">
          <span className={state === "done" ? "result-icon result-good" : "result-icon"} aria-hidden="true">
            {state === "done" ? <CheckCircle size={30} weight="fill" /> : state === "ready" ? <HandCoins size={30} weight="fill" /> : <PaperPlaneTilt size={30} weight="fill" />}
          </span>
          <h3 className="title-lg">{title}</h3>
          {body && <p className="muted">{body}</p>}
        </div>
        <Steps
          items={[
            {
              label: principal !== null ? `You requested ${formatAmount(principal)} tUSD` : "You request an amount",
              state: open || state === "done" ? "done" : "current",
              status: open || state === "done" ? "done" : undefined,
            },
            {
              label: "A lender funds and signs",
              state: offered || state === "done" ? "done" : open ? "current" : "todo",
              status: offered || state === "done" ? "done" : open ? "waiting" : undefined,
            },
            {
              label: "You approve and receive",
              state: state === "done" ? "done" : offered ? "current" : "todo",
              status: state === "done" ? "done" : offered ? "your turn" : undefined,
            },
          ]}
        />
        {offered && review}
        {state === "waiting" && (
          <button type="button" className="btn btn-link" onClick={onCancel}>
            Cancel request
          </button>
        )}
        {progress}
      </>
    );
    footer = (
      <button type="button" className="btn btn-ghost btn-lg btn-block" onClick={close}>
        Done
      </button>
    );
  }

  return (
    <Dialog
      open={step > 0}
      onClose={close}
      title="Advance"
      subtitle={`Step ${Math.min(step, 3)} of 3`}
      leading={
        step === 2 ? (
          <button type="button" className="icon-btn" onClick={() => setStep(1)} aria-label="Back">
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
        ) : undefined
      }
      footer={footer}
    >
      <Segments total={3} done={step} label={`Step ${step} of 3`} />
      {content}
      <p className="muted small">
        Pay Account <span className="mono">{shorten(account.id, 8, 4)}</span>
      </p>
    </Dialog>
  );
}
