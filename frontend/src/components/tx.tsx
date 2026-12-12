"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { isDeclined } from "@/lib/errors";
import { formatAda, shorten } from "@/lib/format";
import { type TxState, txTiming, useTx } from "@/lib/hooks";
import { useWallet } from "@/lib/wallet";

import { ArrowUpRight, Check, DotsThree, Warning, X } from "./icons";

// Transaction progress, the same everywhere: preparing, approve in the
// wallet, submitted, confirmed (with an explorer link), or failed with the
// reason and what to do next. `useTxFlow` wraps the app's `useTx` and adds
// the steps between building and signing, which the action reports: signing
// a message that confirms a change to the app's records (when the action
// makes one), then approving the transaction.

export type TxStep = "building" | "message" | "wallet";

/**
 * What an action passes to `signing` when the wallet is about to be asked:
 * the built transaction (for its fee) and, if it has one, a summary of what
 * that transaction moves, which replaces the one shown before building.
 */
type Signing = (built?: { fee: bigint }, summary?: string) => void;

export type TxAction = (ctx: {
  signing: Signing;
  /** The wallet is about to be asked to sign a message (see lib/sign.ts). */
  confirming: () => void;
}) => Promise<string>;

export type TxFlow = ReturnType<typeof useTxFlow>;

/** The provider can lag the block it just reported; read the balance again after this. */
const BALANCE_RECHECK_MS = 8_000;

export function useTxFlow(onConfirmed?: () => unknown) {
  const { refreshBalance } = useWallet();
  const refresh = useRef(refreshBalance);
  refresh.current = refreshBalance;
  // Every confirmed transaction changes the wallet, so its balance is read
  // here rather than by each caller: once now and once a little later. The
  // action stays busy until the caller's reload (a promise, when it gives
  // one) and this read have settled.
  const tx = useTx(() => {
    setTimeout(() => void refresh.current(), BALANCE_RECHECK_MS);
    return Promise.all([onConfirmed?.(), refresh.current()]);
  });
  const [step, setStep] = useState<TxStep>("building");
  const [fee, setFee] = useState<bigint | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const last = useRef<{ label: string; action: TxAction } | null>(null);
  const { run: runTx } = tx;

  const run = useCallback(
    async (label: string, action: TxAction, detail?: string) => {
      last.current = { label, action };
      setStep("building");
      setFee(null);
      setSummary(detail ?? null);
      await runTx(label, () =>
        action({
          signing: (built, rebuilt) => {
            setStep("wallet");
            if (built) setFee(built.fee);
            if (rebuilt !== undefined) setSummary(rebuilt);
          },
          confirming: () => setStep("message"),
        }),
      );
    },
    [runTx],
  );

  // A retry rebuilds from the chain as it is now, so the amounts can differ:
  // the earlier summary is dropped and the rebuilt transaction reports its own.
  const retry = useCallback(() => {
    const previous = last.current;
    if (previous) void run(previous.label, previous.action);
  }, [run]);

  return { ...tx, run, retry, step, fee, summary };
}

const SEGMENTS = ["Prepare", "Wallet", "Network", "Done"] as const;

function segmentIndex(state: TxState, step: TxStep): number {
  switch (state.phase) {
    case "working":
      return step === "building" ? 0 : 1;
    case "submitted":
    case "unseen":
      return 2;
    case "confirmed":
      return 4;
    default:
      return 0;
  }
}

/**
 * The segment a failed action stopped at: Prepare while building, Wallet for
 * a declined or failed prompt, Network when the transaction was signed and
 * then refused on submit (the step is still "wallet" then).
 */
export function failedSegment(step: TxStep, message: string): number {
  if (step === "building") return 0;
  if (step === "message" || isDeclined(message) || /wallet|sign/i.test(message.slice(0, 60))) return 1;
  return 2;
}

/** What to do after a failure, read from the error text. */
export function nextStep(message: string): { text: string; faucet?: boolean } {
  const m = message.toLowerCase();
  if (isDeclined(m)) {
    return { text: "You declined in your wallet, so nothing was sent. Try again when you are ready." };
  }
  // A signed message the app's server refused (lib/server/signed.ts).
  if (/signed message|wallet signature|payment key of your wallet|connect the wallet that|must be signed with/.test(m)) {
    return {
      text: "Adelanto did not accept the signed message. Check that the right wallet is connected and that your computer's clock is correct, then try again.",
    };
  }
  // A lender's offer whose coins (or the account's state) were spent since it
  // was signed: approving it again can never work (see advance.tsx).
  if (/offer is out of date/.test(m)) {
    return { text: "This offer can no longer go through, and nothing was sent. Decline it and ask again." };
  }
  // The ledger names a spent input first; the collateral errors that follow it
  // come from the same missing coin, so this is checked before low funds.
  if (/badinputsutxo|already been spent|unknown (input|utxo)|inputs? (do not|does not|don't) exist/.test(m)) {
    return {
      text: "Your wallet offered a coin that was already spent: it had not caught up with the chain yet. Nothing was sent. Wait a minute, then try again.",
    };
  }
  if (/insufficient|not enough|balance|collateral|utxo.*(fully )?depleted|no utxos/.test(m)) {
    return {
      text: "Your wallet needs more test ada (tADA) for the fee or the collateral. Get some from the testnet faucet, then try again.",
      faucet: true,
    };
  }
  if (/fetch|network|timeout|timed out|unreachable|50[234]|429|rate limit/.test(m)) {
    return { text: "The chain provider did not answer. Wait a moment, then try again." };
  }
  return { text: "Nothing was sent. Refresh to read the latest state from the chain, then try again." };
}

function useElapsed(running: boolean): number {
  const [start, setStart] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) {
      setStart(null);
      return;
    }
    setStart(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return start === null ? 0 : Math.max(0, Math.floor((now - start) / 1000));
}

const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";

export function TxProgress({ flow, floating = false }: { flow: TxFlow; floating?: boolean }) {
  const { state, step, fee, summary, reset, retry } = flow;
  const elapsed = useElapsed(state.phase === "submitted");
  if (state.phase === "idle") return null;

  const failed = state.phase === "error";
  // A failure marks red the segment it stopped at; those before it were done.
  const badAt = state.phase === "error" ? failedSegment(step, state.message) : -1;
  const at = failed ? badAt : segmentIndex(state, step);
  const title =
    state.phase === "working"
      ? step === "building"
        ? "Preparing the transaction"
        : step === "message"
          ? "Sign a message in your wallet"
          : "Approve in your wallet"
      : state.phase === "submitted"
        ? "Submitted"
        : state.phase === "confirmed"
          ? "Confirmed"
          : state.phase === "unseen"
            ? "Not seen yet"
            : "Transaction failed";
  const icon =
    state.phase === "confirmed" ? (
      <Check size={14} weight="bold" />
    ) : failed || state.phase === "unseen" ? (
      <Warning size={14} weight="fill" />
    ) : (
      <DotsThree size={16} weight="bold" />
    );
  const help = failed ? nextStep(state.message) : null;

  return (
    <div
      className={`tx ${floating ? "tx-floating" : ""} tx-${state.phase}`}
      role="status"
      aria-live="polite"
    >
      <div className="tx-head">
        <span className="tx-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="tx-title">
          <strong>{title}</strong>
          <span className="tx-label">{state.label}</span>
        </span>
        {(state.phase === "confirmed" || state.phase === "unseen" || failed) && (
          <button type="button" className="icon-btn icon-btn-sm" onClick={reset} aria-label="Dismiss">
            <X size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {summary && <p className="tx-summary">{summary}</p>}
      <div className="tx-steps" aria-hidden="true">
        {SEGMENTS.map((name, i) => {
          const cls = failed && i === badAt ? "bad" : i < at ? "done" : i === at && !failed ? "current" : "";
          return (
            <span key={name} className={`tx-seg ${cls}`}>
              <span className="tx-seg-bar" />
              {name}
            </span>
          );
        })}
      </div>
      {state.phase === "working" && step === "message" && (
        <p className="tx-note">
          This confirms the change to Adelanto&apos;s records. It moves no funds and has no fee; the transaction comes
          next.
        </p>
      )}
      {state.phase === "working" && step === "wallet" && (
        <p className="tx-note">
          Check the amounts in your wallet before you sign.
          {fee !== null && <> Network fee: {formatAda(fee)} tADA.</>}
        </p>
      )}
      {state.phase === "submitted" && (
        <p className="tx-note">
          Waiting for a block · {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}. A block comes about
          every 20 seconds; you can leave this page.
        </p>
      )}
      {state.phase === "unseen" && (
        <p className="tx-note tx-next">
          Not seen on chain after {Math.round(txTiming.giveUpMs / 60_000)} minutes, so this page stopped waiting and read
          the chain again. It may still go through, or it may have been dropped: check the explorer before you try again.
        </p>
      )}
      {(state.phase === "submitted" || state.phase === "confirmed" || state.phase === "unseen") && (
        <a className="ext-link tx-link" href={state.url} target="_blank" rel="noreferrer">
          View {shorten(state.txHash, 8, 6)} on the explorer <ArrowUpRight size={13} aria-hidden="true" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
      {failed && help && (
        <>
          <p className="tx-note tx-next">
            {help.text}
            {help.faucet && (
              <>
                {" "}
                <a href={FAUCET} target="_blank" rel="noreferrer">
                  Testnet faucet
                </a>
              </>
            )}
          </p>
          <details className="tx-details">
            <summary>Details</summary>
            <code>{state.message}</code>
          </details>
          <button type="button" className="btn btn-primary" onClick={retry}>
            Try again
          </button>
        </>
      )}
    </div>
  );
}
