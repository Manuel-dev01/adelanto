"use client";

import type { ClaimPlan, Params } from "adelanto-off-chain";

import { type AccountView, asParams, type Chain, chainTimeAt } from "@/lib/chain";
import { formatAmount, percentOf } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import type { AccountRecord } from "@/lib/types";
import type { ConnectedWallet } from "@/lib/wallet";

import { ArrowDown } from "./icons";
import { type TxFlow, TxProgress, useTxFlow } from "./tx";
import { Dialog, Line } from "./ui";

// A withdrawal (a claim from the Pay Account), with its split computed live
// before signing by the same `planClaim` the transaction is built from: what
// leaves the streams, what goes to the lender, what the worker gets.

export function useClaimPlan(chain: Chain, view: AccountView, params: Params): ClaimPlan | null {
  const now = useNow(1000);
  if (view.state === null) return null;
  const asset = { policyId: params.streamPolicyId, assetName: params.streamAssetName };
  // Planned at the chain's time, as the transaction is, not the local clock.
  return chain.offchain.planClaim(view.state, view.streams, chainTimeAt(view, now), asset);
}

export function available(plan: ClaimPlan | null): bigint {
  return plan && plan.claimed > 0n ? plan.claimed : 0n;
}

/**
 * One withdrawal takes pay from a limited number of streams; what it leaves
 * comes with the next one. A sentence saying so, or null when nothing waits.
 */
export function waitingNote(plan: ClaimPlan | null, who: "you" | "the worker"): string | null {
  const waiting = plan?.waiting;
  if (!waiting || waiting.streams === 0 || waiting.amount <= 0n) return null;
  const streams = waiting.streams === 1 ? "1 more pay stream" : `${waiting.streams} more pay streams`;
  return (
    `Another ${formatAmount(waiting.amount)} tUSD, from ${streams}, comes with the next withdrawal. ` +
    `One withdrawal takes pay from a limited number of streams at a time${who === "you" ? ", so withdraw again after this one" : ""}.`
  );
}

/** Build, sign and submit a claim as the owner or as the lien's lender. */
export function runClaim(
  flow: TxFlow,
  chain: Chain,
  wallet: ConnectedWallet,
  account: AccountRecord,
  params: Params,
  role: "owner" | "lender",
  summary: string,
) {
  return flow.run(
    role === "owner" ? "Withdraw" : "Withdrawal for repayment",
    async ({ signing }) => {
      const { built, plan } = await chain.adelanto.claim(wallet.api, asParams(account.params), params, role);
      signing(built, splitSummary(plan, role));
      await built.sign();
      await built.submit();
      return built.txHash;
    },
    summary,
  );
}

export function splitSummary(plan: ClaimPlan, role: "owner" | "lender"): string {
  const total = available(plan);
  if (plan.repay === 0n) return `${formatAmount(total)} tUSD to ${role === "owner" ? "you" : "the worker"}`;
  return `${formatAmount(total)} tUSD: ${formatAmount(plan.repay)} to the lender, ${formatAmount(plan.ownerShare)} to ${
    role === "owner" ? "you" : "the worker"
  }`;
}

/** The lender/you split as a two-colour bar. */
export function SplitBar({ toLender, total, label }: { toLender: bigint; total: bigint; label: string }) {
  const pct = percentOf(toLender, total);
  return (
    <div className="split-bar" role="img" aria-label={label}>
      <span className="split-lender" style={{ width: `${pct}%` }} />
      <span className="split-you" />
    </div>
  );
}

/** The worker's "Withdraw" sheet. */
export function WithdrawDialog({
  open,
  onClose,
  plan,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  plan: ClaimPlan | null;
  onConfirm: () => void;
}) {
  const amount = available(plan);
  const repay = plan?.repay ?? 0n;
  const mine = plan?.ownerShare ?? 0n;
  const waiting = waitingNote(plan, "you");
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Withdraw"
      footer={
        <button type="button" className="btn btn-primary btn-lg btn-block" onClick={onConfirm} disabled={amount === 0n}>
          <ArrowDown size={18} aria-hidden="true" />
          {repay > 0n ? `Withdraw · you get ${formatAmount(mine)} tUSD` : `Withdraw ${formatAmount(amount)} tUSD`}
        </button>
      }
    >
      <span className="muted small">Available to withdraw</span>
      <div className="figure-xl num">
        {formatAmount(amount)} <span className="unit">tUSD</span>
      </div>
      {repay > 0n && plan && (
        <>
          <SplitBar toLender={repay} total={amount} label={`${formatAmount(repay)} to your lender, ${formatAmount(mine)} to you`} />
          <div className="receipt">
            <Line label={<span className="coral">To your lender</span>}>
              <strong className="num coral">{formatAmount(repay)} tUSD</strong>
            </Line>
            <Line label="To you">
              <strong className="num">{formatAmount(mine)} tUSD</strong>
            </Line>
            <Line label="Owed to lender after this">
              <strong className="num">{formatAmount(plan.next.lien?.debt ?? 0n)} tUSD</strong>
            </Line>
          </div>
          <p className="muted small">
            You have an open advance, so your lender is repaid first. The Pay Account enforces this and never sends more
            than you owe.
          </p>
        </>
      )}
      {waiting && <p className="muted small">{waiting}</p>}
      <p className="muted small">
        The amount is worked out again from the chain&apos;s latest block when you confirm, so the final figure can
        differ slightly, usually a little lower. The network fee is shown in your wallet before you sign.
      </p>
    </Dialog>
  );
}

/** A lender triggers a withdrawal on an account that owes them. */
export function LenderClaim({
  chain,
  account,
  view,
  params,
  wallet,
  onDone,
}: {
  chain: Chain;
  account: AccountRecord;
  view: AccountView;
  params: Params;
  wallet: ConnectedWallet;
  onDone: () => void;
}) {
  const plan = useClaimPlan(chain, view, params);
  const flow = useTxFlow(onDone);
  if (plan === null) return null;
  const amount = available(plan);
  const waiting = waitingNote(plan, "the worker");

  return (
    <div className="stack-sm">
      <Line label="Worker's available pay">
        <span className="num">{formatAmount(amount)} tUSD</span>
      </Line>
      <Line label="To you now">
        <span className="num good">{formatAmount(plan.repay)} tUSD</span>
      </Line>
      <Line label="To the worker">
        <span className="num">{formatAmount(plan.ownerShare)} tUSD</span>
      </Line>
      {waiting && <p className="muted small">{waiting}</p>}
      <button
        type="button"
        className="btn btn-ghost btn-block"
        onClick={() => void runClaim(flow, chain, wallet, account, params, "lender", splitSummary(plan, "lender"))}
        disabled={flow.busy || view.streams.length === 0 || amount === 0n}
      >
        Trigger withdrawal
      </button>
      <p className="muted small">
        Withdraws the worker&apos;s earned pay on their behalf. You receive what you are owed first and the rest goes to
        them. Never more than owed.
      </p>
      <TxProgress flow={flow} />
    </div>
  );
}
