"use client";

import type { Params } from "adelanto-off-chain";

import { type AccountView, asParams, type Chain } from "@/lib/chain";
import { formatAmount } from "@/lib/format";
import { useNow, useTx } from "@/lib/hooks";
import type { AccountRecord } from "@/lib/types";
import type { ConnectedWallet } from "@/lib/wallet";

import { Stat, TxStatus } from "./ui";

// A claim from a Pay Account, with its split shown live before signing: the
// same `planClaim` the transaction is built from (what leaves the streams,
// what goes to the lender, what the worker gets).

export function ClaimPanel({
  chain,
  account,
  view,
  params,
  wallet,
  role,
  onDone,
}: {
  chain: Chain;
  account: AccountRecord;
  view: AccountView;
  params: Params;
  wallet: ConnectedWallet;
  role: "owner" | "lender";
  onDone: () => void;
}) {
  const now = useNow(1000);
  const tx = useTx(onDone);
  if (view.state === null) return null;
  const asset = { policyId: params.streamPolicyId, assetName: params.streamAssetName };
  const plan = chain.offchain.planClaim(view.state, view.streams, now, asset);
  const lien = view.state.lien;
  const released = plan.claimed > 0n ? plan.claimed : 0n;

  async function claim() {
    await tx.run(role === "owner" ? "Claim" : "Claim for repayment", async () => {
      const { built } = await chain.adelanto.claim(wallet.api, asParams(account.params), params, role);
      await built.sign();
      await built.submit();
      return built.txHash;
    });
  }

  return (
    <div>
      <div className="stats">
        <Stat label="Claimable now" value={`${formatAmount(released)} tUSD`} />
        <Stat label="To the lender" value={`${formatAmount(plan.repay)} tUSD`} hint={lien ? "repaid first" : "no lien"} />
        <Stat label={role === "owner" ? "To you" : "To the worker"} value={`${formatAmount(plan.ownerShare)} tUSD`} />
        {lien && (
          <Stat
            label="Debt after"
            value={`${formatAmount(plan.next.lien?.debt ?? 0n)} tUSD`}
            hint={plan.next.lien ? "lien stays open" : "lien cleared"}
          />
        )}
      </div>
      <div className="row">
        <button className="button" onClick={claim} disabled={tx.busy || view.streams.length === 0 || released === 0n}>
          {role === "owner" ? "Claim" : "Claim for repayment"}
        </button>
        <span className="muted small-text">
          {view.streams.length === 0
            ? "No streams to claim from."
            : "Figures update every second; the transaction uses the chain's time when you click."}
        </span>
      </div>
      <TxStatus state={tx.state} onDismiss={tx.reset} />
    </div>
  );
}
