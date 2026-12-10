"use client";

import Link from "next/link";

import { fetchParams } from "@/lib/chain";
import { formatBps } from "@/lib/format";
import { useChain, useLoad } from "@/lib/hooks";

import { Badge, Card, ErrorLine, Mono, Stat } from "./ui";

export function Home() {
  const { chain, error: chainError } = useChain();
  const params = useLoad(chain ? () => fetchParams(chain) : null, [chain]);
  const p = params.data;

  return (
    <>
      <h1>Get paid as you work. Borrow against what is coming.</h1>
      <p className="lead">
        An employer streams pay in a test stablecoin (tUSD) to a worker&apos;s <strong>Pay Account</strong>, a Cardano
        script. The worker can claim what has vested at any moment. A lender can advance part of the pay that has not
        vested yet; from then on every claim repays the lender first, and the chain enforces that order.
      </p>

      <div className="role-links">
        <Link href="/employer" className="role-link">
          <strong>Employer →</strong>
          Stream pay to a registered Pay Account and follow each stream&apos;s progress.
        </Link>
        <Link href="/worker" className="role-link">
          <strong>Worker →</strong>
          Open a Pay Account, watch your pay accrue by the second, claim it, or ask for an advance.
        </Link>
        <Link href="/lender" className="role-link">
          <strong>Lender →</strong>
          Fund advance requests against unvested pay and collect repayments from claims.
        </Link>
      </div>

      <div className="grid" style={{ marginTop: "1rem" }}>
        <Card title="How it works">
          <ol className="steps">
            <li>
              The worker opens a Pay Account. Its parameters are registered here so employers and lenders can find it.
            </li>
            <li>
              The employer locks tUSD in a linear vesting stream whose beneficiary is the Pay Account. Pay vests
              continuously between the start and end time.
            </li>
            <li>The worker claims vested pay through the account at any time.</li>
            <li>
              A lender advances part of the unvested pay. The account takes a lien for the principal plus a fee, and the
              worker and lender both sign.
            </li>
            <li>
              While the lien is open, every claim, by the worker or the lender, pays the lender first until the debt is
              repaid.
            </li>
          </ol>
        </Card>

        <Card title="Protocol parameters" actions={p && <Badge tone={p.paused ? "warn" : "good"}>{p.paused ? "Advances paused" : "Live"}</Badge>}>
          {chainError && <ErrorLine message={`Could not load the configuration: ${chainError}`} />}
          {params.error && <ErrorLine message={`Could not read Settings: ${params.error}`} />}
          {!p && !params.error && !chainError && <p className="muted">Reading Settings from the chain…</p>}
          {p && chain && (
            <>
              <div className="stats">
                <Stat label="Max advance" value={formatBps(p.maxAdvanceBps)} hint="of unvested pay" />
                <Stat label="Fee" value={formatBps(p.feeBps)} hint="added to the principal" />
              </div>
              <dl className="kv">
                <dt>Network</dt>
                <dd>{chain.config.network}</dd>
                <dt>Stream asset</dt>
                <dd>
                  {p.streamPolicyId === "" ? "ada" : <Mono value={p.streamPolicyId + p.streamAssetName} />}
                  {p.streamPolicyId + p.streamAssetName === chain.config.tusdUnit && " (tUSD)"}
                </dd>
                <dt>Settings NFT</dt>
                <dd>
                  <a href={`${chain.config.explorer}/tokenPolicy/${chain.settings.policyId}`} target="_blank" rel="noreferrer">
                    <Mono value={chain.settings.policyId} />
                  </a>
                </dd>
              </dl>
              <p className="muted small-text">
                Parameters change only through the Settings contract&apos;s propose-then-apply flow; a pause stops new
                advances but never blocks a claim.
              </p>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
