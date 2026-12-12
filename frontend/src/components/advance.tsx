"use client";

import type { BuiltTx } from "@meshsdk/core";
import type { Params } from "adelanto-off-chain";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { FUNDING_WINDOW_MS, fundableLimit, offerOutOfDate, resolverFrom, spentInputError } from "@/lib/advance";
import {
  advanceAction,
  getAdvance,
  listAdvances,
  requestAdvance,
  send,
  sendWithRetry,
  type SignedChange,
} from "@/lib/api";
import { type AccountView, asParams, type Chain, chainTimeAt } from "@/lib/chain";
import { errorMessage, plainError } from "@/lib/errors";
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
// server's record, and what it spends is checked against the chain.

/** What an offered transaction really does, read from its outputs. */
type OfferTerms = {
  principalToYou: bigint;
  debt: bigint | null;
  lenderAddress: string | null;
  stateKept: boolean;
  missing: string[];
  /**
   * Why the offer must not be signed, from what it spends (the off-chain
   * package's checkOfferSpends), or null when it passes.
   */
  refused?: string | null;
};

/**
 * Check what an offer spends, as the server did before storing it: nothing
 * of the worker's own, no staking or minting action, and the account keeps its
 * ada. Answers the reason to refuse it, or null.
 */
async function refusal(chain: Chain, built: BuiltTx, account: AccountRecord): Promise<string | null> {
  try {
    await chain.offchain.checkOfferSpends({
      tx: built.tx,
      partialTx: built.partialTx,
      account: chain.adelanto.account(asParams(account.params)),
      ownerKey: account.params.owner,
      resolve: resolverFrom(chain.provider),
    });
    return null;
  } catch (error) {
    return error instanceof chain.offchain.OfferError ? error.message : `Could not check this offer: ${errorMessage(error)}`;
  }
}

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
  /** Read the account again; may return a promise that settles once it is read. */
  onDone: () => unknown;
}) {
  const quote = useLoad(() => chain.adelanto.quoteAdvance(asParams(account.params)), [account.id, view]);
  const requests = useLoad(() => listAdvances(account.id), [account.id]);
  const [wizard, setWizard] = useState<Wizard>(0);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // An approved advance whose "completed" record could not be saved.
  const [unrecorded, setUnrecorded] = useState<{ id: string; txHash: string; error: string } | null>(null);
  const [recording, setRecording] = useState(false);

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
          const refused = await refusal(chain, built, account);
          return { built, terms: { ...readTerms(chain, built, view, params), refused } };
        }
      : null,
    [open?.id, open?.status],
  );
  const flow = useTxFlow(() => Promise.all([requests.reload(), onDone()]));

  const lien = view.state?.lien ?? null;
  /** The limit now, as a lender's transaction would check it. */
  const limit = quote.data?.limit ?? 0n;
  /** What the worker may ask for: the limit a little ahead, so it is still fundable when a lender acts. */
  const askable = quote.data
    ? min(limit, fundableLimit(chain.offchain, view.streams, account.params.owner, params, chainTimeAt(view, Date.now())))
    : 0n;
  const overLimit = open?.status === "requested" && quote.data !== null && BigInt(open.principal) > limit;
  // Checked against the account as last read, so a withdrawal since the offer shows at once.
  const outOfDate = offer.data ? offerOutOfDate(offer.data.built, view, chain.adelanto.vestingAddress) : null;

  // An offer that looks out of date may only be newer than this page's view: read the chain once more.
  const reread = useRef(onDone);
  reread.current = onDone;
  useEffect(() => {
    if (outOfDate) void reread.current();
  }, [outOfDate, offer.data?.built.txHash]);

  async function approve() {
    if (!offer.data || !open) return;
    const { built } = offer.data;
    const id = open.id;
    const principal = BigInt(open.principal);
    await flow.run(
      `Approve advance · receive ${formatAmount(principal)} tUSD`,
      async ({ signing, confirming }) => {
        // Marking the advance completed is signed before the transaction, so
        // the record follows once it is submitted without another prompt.
        confirming();
        const completed = await signChange(wallet, advanceAction(id, { action: "complete", txHash: built.txHash }));
        // The lender pays the fee, so none is shown to the worker.
        signing();
        await built.sign({ signers: wallet.api, partial: false });
        try {
          await built.submit();
        } catch (error) {
          // The worker adds no coins, so a spent input is the offer's own.
          if (spentInputError(errorMessage(error))) {
            throw new Error(
              `This offer is out of date: something it spends was spent after the lender signed. ${errorMessage(error)}`,
            );
          }
          throw error;
        }
        // The advance is sent; saving the record must not hide that.
        void record(id, built.txHash, completed);
        return built.txHash;
      },
    );
  }

  /**
   * Record an approved advance as completed: with the change signed before
   * the transaction, or with a new signature after checking that the offered
   * transaction is on chain. A failure is shown, with a way to try again.
   */
  async function record(id: string, txHash: string, signed?: SignedChange<AdvanceRecord>) {
    setRecording(true);
    try {
      let change = signed;
      if (change === undefined) {
        await chain.provider.fetchTxInfo(txHash).catch(() => {
          throw new Error("The offered transaction was not found on chain, so it was not recorded. Refresh and check again.");
        });
        change = await signChange(wallet, advanceAction(id, { action: "complete", txHash }));
      }
      await sendWithRetry(change);
      setUnrecorded(null);
    } catch (e) {
      const message = errorMessage(e);
      // Recorded already, by an earlier try or by the lender.
      if (/This advance is completed/.test(message)) setUnrecorded(null);
      else setUnrecorded({ id, txHash, error: message });
    } finally {
      setRecording(false);
      void requests.reload();
    }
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
      outOfDate={outOfDate}
      owner={account.params.owner}
      busy={flow.busy || cancelling}
      onApprove={approve}
      onDecline={cancel}
    />
  );

  const overLimitNotice = overLimit && (
    <Notice tone="warn">
      Your request is now above your limit of {formatAmount(limit)} tUSD. The limit shrinks as you earn, so a lender
      can&apos;t fund it any more. Cancel it and ask for less.
    </Notice>
  );

  // An advance this app still lists as offered while one from the same lender is open on chain:
  // most likely approved here, with its record not saved.
  const approvedNotRecorded =
    lien !== null && open?.status === "offered" && open.offer?.lenderAddress === lien.lenderAddress ? open : null;

  let body;
  if (lien) {
    body = (
      <div className="stack-sm">
        <div className="callout">
          <Info size={20} aria-hidden="true" className="muted" />
          <span className="muted">One advance at a time. Once this one is repaid you can request another.</span>
        </div>
        {approvedNotRecorded ? (
          unrecorded === null && (
            <Notice tone="warn">
              Your advance is open on chain, but this app still lists it as waiting for you to approve.{" "}
              <button
                type="button"
                className="btn-link"
                disabled={recording}
                onClick={() => void record(approvedNotRecorded.id, approvedNotRecorded.offer!.txHash)}
              >
                {recording ? "Confirm in your wallet…" : "Record it as received"}
              </button>
            </Notice>
          )
        ) : (
          open && (
            <div className="stack-xs">
              <span className="muted small">
                You also have a request for {formatAmount(BigInt(open.principal))} tUSD open. No lender can fund it while
                this advance is being repaid.
              </span>
              <button type="button" className="btn btn-link self-start" onClick={cancel} disabled={cancelling}>
                {cancelling ? "Confirm in your wallet…" : "Cancel request"}
              </button>
              <ErrorLine message={cancelError} />
            </div>
          )
        )}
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
          <>
            <p className="muted small">
              You asked for {formatAmount(BigInt(open.principal))} tUSD. Your request is listed on the Lender page; this
              page checks for an offer every 15 seconds.
            </p>
            {overLimitNotice}
          </>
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
  } else if (askable === 0n) {
    body = (
      <div className="feature">
        <span className="tile tile-muted" aria-hidden="true">
          <Lightning size={22} />
        </span>
        <div className="stack-xs">
          <strong>Too little left to borrow against</strong>
          <span className="muted">
            Your streams finish soon. Your limit shrinks as you earn, and a request has to stay within it until a lender
            funds it, so there is not enough unearned pay left for one.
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
            Borrow up to <strong className="num ink">{formatAmount(askable)} tUSD</strong> today. A{" "}
            {formatBps(params.feeBps)} fee (rounded up to whole tUSD), repaid automatically from your next withdrawals.
          </span>
          <button type="button" className="btn btn-accent" onClick={() => setWizard(1)} disabled={flow.busy}>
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
        {unrecorded && (
          <Notice tone="warn">
            Your advance was sent, but this app could not record it: {plainError(unrecorded.error).text}{" "}
            <button
              type="button"
              className="btn-link"
              disabled={recording}
              onClick={() => void record(unrecorded.id, unrecorded.txHash)}
            >
              {recording ? "Confirm in your wallet…" : "Record it again"}
            </button>
          </Notice>
        )}
        {wizard !== 3 && <TxProgress flow={flow} />}
      </div>
      <AdvanceWizard
        step={wizard}
        setStep={setWizard}
        chain={chain}
        wallet={wallet}
        account={account}
        params={params}
        limit={askable}
        rate={rate}
        open={open}
        lien={lien !== null}
        review={review}
        warning={overLimitNotice}
        onRequested={requests.reload}
        onCancel={cancel}
        cancelling={cancelling}
        cancelError={cancelError}
        progress={<TxProgress flow={flow} />}
      />
    </section>
  );
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

export function OfferReview({
  principal,
  offer,
  error,
  outOfDate,
  owner,
  busy,
  onApprove,
  onDecline,
}: {
  principal: bigint;
  offer: { built: BuiltTx; terms: OfferTerms } | null;
  error: string | null;
  /** Why the offer can no longer go through (see offerOutOfDate), or null. */
  outOfDate: string | null;
  owner: string;
  busy: boolean;
  onApprove: () => void;
  onDecline: () => void;
}) {
  // Declining is always possible: an offer that can't be read or used must not block the next request.
  const decline = (
    <button type="button" className="btn btn-ghost" onClick={onDecline} disabled={busy}>
      Decline
    </button>
  );
  if (error || !offer) {
    return (
      <div className="stack-sm">
        {error ? (
          <ErrorLine message={`Could not read the offer, so it can't be approved. Decline it and ask again. (${error})`} />
        ) : (
          <Skeleton lines={2} />
        )}
        <div className="btn-row">{decline}</div>
      </div>
    );
  }
  const t = offer.terms;
  const matches = t.stateKept && t.principalToYou >= principal && t.debt !== null && t.missing.every((k) => k === owner);
  const ok = matches && !t.refused;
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
      {matches && t.refused && (
        <Notice tone="bad">
          {t.refused}
          {/decline/i.test(t.refused) ? "" : " Do not sign it; decline it instead."}
        </Notice>
      )}
      {!matches && (
        <Notice tone="bad">
          This transaction does not match your request: it pays you less than {formatAmount(principal)} tUSD, records no
          debt, or needs other signatures. Do not sign it; decline it instead.
        </Notice>
      )}
      {ok && outOfDate && (
        <Notice tone="warn">
          This offer is out of date: {outOfDate}, so it can no longer go through. Decline it and ask again.
        </Notice>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={onApprove} disabled={!ok || outOfDate !== null || busy}>
          Approve and receive {formatAmount(t.principalToYou)} tUSD
        </button>
        {decline}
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
  warning,
  onRequested,
  onCancel,
  cancelling,
  cancelError,
  progress,
}: {
  step: Wizard;
  setStep: (step: Wizard) => void;
  chain: Chain;
  wallet: ConnectedWallet;
  account: AccountRecord;
  params: Params;
  /** The most the worker may ask for (see fundableLimit). */
  limit: bigint;
  rate: number;
  open: AdvanceRecord | undefined;
  lien: boolean;
  review: ReactNode;
  /** Shown with a request that is waiting, e.g. when it went over the limit. */
  warning: ReactNode;
  onRequested: () => void;
  onCancel: () => void;
  cancelling: boolean;
  cancelError: string | null;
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
            tUSD · up to {formatAmount(limit)} ({formatBps(params.maxAdvanceBps)} of your unearned pay, fee included)
          </span>
        </div>
        <p className="muted small">
          Your limit shrinks as you earn. You can ask for up to what it will be in{" "}
          {formatDuration(FUNDING_WINDOW_MS)}, so a lender has time to fund your request.
        </p>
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
          <Line label={`Fee (${formatBps(params.feeBps)}, rounded up to whole tUSD)`}>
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
          <>
            {warning}
            <button type="button" className="btn btn-link" onClick={onCancel} disabled={cancelling}>
              {cancelling ? "Confirm in your wallet…" : "Cancel request"}
            </button>
          </>
        )}
        {/* The card's own error line is behind this dialog. */}
        <ErrorLine message={cancelError} />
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
