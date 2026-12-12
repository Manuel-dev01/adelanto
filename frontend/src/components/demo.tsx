"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useState } from "react";

import type { Stream } from "adelanto-off-chain";

import { type Change, demoFund, demoLend, type DemoSent, demoStream, getConfig, listAccounts, listAdvances, send } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { formatAmount } from "@/lib/format";
import { useLoad } from "@/lib/hooks";
import { signChange } from "@/lib/sign";
import type { AccountRecord } from "@/lib/types";
import { useWallet } from "@/lib/wallet";

import { ArrowRight, ArrowUpRight, HandCoins, Lightning, WaveSine } from "./icons";
import { TxProgress, useTxFlow } from "./tx";
import { Badge, ErrorLine, Notice, PageHead } from "./ui";

// The demo wallet, from the browser: a test wallet this app's server holds
// (lib/server/demo.ts), so someone with one fresh wallet can try everything.
// "Get test money", "Start a demo pay stream" and "Ask the demo lender" are
// each a request the visitor signs with their wallet (a message, no fee);
// the demo wallet then pays. Shown only when the server has a demo wallet
// (config.demo). Amounts match the server's (DEMO in lib/server/demo.ts).

const FUND = { tusd: 1_000n, ada: 25 };
const STREAM = { tusd: 300n, minutes: 30 };
const LEND_MAX = 300n;
/** Below this much ada, a wallet cannot open a Pay Account or set collateral. */
const LOW_ADA = 10_000_000n;

/** Whether this app's server has a demo wallet; false until known. */
export function useDemo(): boolean {
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    let live = true;
    getConfig().then(
      (c) => live && setDemo(c.demo === true),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return demo;
}

type Phase = "idle" | "message" | "sending";

/**
 * One demo request: sign it, send it, then follow the transaction the demo
 * wallet submitted (when `track`). A refusal (a cap, a busy wallet) is shown
 * as it is, in plain words, apart from transaction failures.
 */
function useDemoRequest(onConfirmed?: () => unknown) {
  const { wallet } = useWallet();
  const flow = useTxFlow(onConfirmed);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);

  async function run<T extends DemoSent>(label: string, change: Change<T>, track = true): Promise<T | null> {
    if (!wallet) return null;
    setError(null);
    flow.reset();
    setPhase("message");
    let answer: T;
    try {
      const signed = await signChange(wallet, change);
      setPhase("sending");
      answer = await send(signed);
    } catch (e) {
      setError(errorMessage(e));
      return null;
    } finally {
      setPhase("idle");
    }
    if (track) void flow.run(label, async () => answer.txHash);
    return answer;
  }

  const busy = phase !== "idle" || flow.busy;
  const used = busy || error !== null || flow.state.phase !== "idle";
  /** The demo wallet sent it: the button has done its job. */
  const sent = flow.state.phase === "submitted" || flow.state.phase === "confirmed" || flow.state.phase === "unseen";
  const status = (
    <>
      {phase === "message" && (
        <p className="tx-note" role="status">
          Sign the message in your wallet. It confirms the request, moves no funds and has no fee.
        </p>
      )}
      {phase === "sending" && (
        <p className="tx-note" role="status">
          The demo wallet is preparing it. This takes a few seconds.
        </p>
      )}
      <ErrorLine message={error} />
      <TxProgress flow={flow} />
    </>
  );
  return { run, busy, used, sent, status, wallet };
}

function DemoCard({
  icon,
  title,
  children,
  action,
  status,
  bare = false,
}: {
  /** Without the card around it, inside another card. */
  bare?: boolean;
  icon: ReactNode;
  title: string;
  children: ReactNode;
  /** Left out once it has been used. */
  action: ReactNode | null;
  status: ReactNode;
}) {
  return (
    <section className={bare ? "demo-card demo-card-bare" : "card demo-card"} aria-label={title}>
      <div className={bare ? "stack-sm" : "card-body stack-sm"}>
        <div className="feature">
          <span className="tile tile-info" aria-hidden="true">
            {icon}
          </span>
          <div className="stack-xs">
            <div className="row-between">
              <strong>{title}</strong>
              <Badge tone="info">Demo wallet · test money</Badge>
            </div>
            <span className="muted">{children}</span>
            {action && <div className="btn-row">{action}</div>}
          </div>
        </div>
        {status}
      </div>
    </section>
  );
}

/**
 * "Get test money": shown when the connected wallet has no tUSD or little
 * tADA (always, with `always`), on a server with a demo wallet.
 */
export function DemoFund({ always = false }: { always?: boolean }) {
  const demo = useDemo();
  const { balance } = useWallet();
  const request = useDemoRequest();
  const { wallet } = request;
  const short = balance !== null && (balance.tusd === 0n || balance.lovelace < LOW_ADA);
  if (!demo || !wallet || !(always || short || request.used)) return null;
  return (
    <DemoCard
      bare={always}
      icon={<HandCoins size={22} />}
      title="Get test money"
      action={
        !request.sent && (
        <button
          type="button"
          className="btn btn-accent"
          disabled={request.busy}
          onClick={() =>
            void request.run(`Test money: ${formatAmount(FUND.tusd)} tUSD and ${FUND.ada} tADA`, demoFund(wallet.address))
          }
        >
          Get test money
        </button>
        )
      }
      status={request.status}
    >
      A demo wallet run by this app sends your wallet {formatAmount(FUND.tusd)} tUSD and {FUND.ada} tADA on the test
      network, once a day. It is test money with no value: enough to open a Pay Account, pay network fees and set
      collateral.
    </DemoCard>
  );
}

/** "Start a demo pay stream": on a Pay Account of the connected wallet with no stream still running. */
export function DemoStream({
  account,
  streams,
  onDone,
}: {
  account: AccountRecord;
  streams: Stream[];
  onDone: () => unknown;
}) {
  const demo = useDemo();
  const request = useDemoRequest(onDone);
  const running = streams.some((s) => s.datum.endTime > Date.now());
  if (!demo || !request.wallet || request.wallet.keyHash !== account.params.owner || (running && !request.used)) {
    return null;
  }
  return (
    <DemoCard
      icon={<WaveSine size={22} />}
      title="Start a demo pay stream"
      action={
        !request.sent && (
        <button
          type="button"
          className="btn btn-accent"
          disabled={request.busy}
          onClick={() =>
            void request.run(`Demo pay stream: ${formatAmount(STREAM.tusd)} tUSD to ${account.label}`, demoStream(account.id))
          }
        >
          Start a demo pay stream
        </button>
        )
      }
      status={request.status}
    >
      No employer yet? The demo wallet acts as one and streams {formatAmount(STREAM.tusd)} tUSD of test pay to this Pay
      Account over {STREAM.minutes} minutes. Watch it arrive here, and withdraw whenever you like.
    </DemoCard>
  );
}

/**
 * "Ask the demo lender": on an advance request of the connected wallet's
 * account still waiting for a lender, while the account has no advance open.
 * The demo wallet funds it as a lender would; the worker approves the offer
 * in the advance card, as any other.
 */
export function DemoLender({ account, lien }: { account: AccountRecord; lien: boolean }) {
  const demo = useDemo();
  const requests = useLoad(demo ? () => listAdvances(account.id) : null, [account.id, demo]);
  const request = useDemoRequest();
  const [offered, setOffered] = useState<{ id: string; principal: string; debt: string } | null>(null);
  useEffect(() => {
    if (!demo) return;
    const timer = setInterval(requests.reload, 15_000);
    return () => clearInterval(timer);
  }, [demo, requests.reload]);

  const open = (requests.data ?? []).find((r) => r.status === "requested");
  if (!demo || !request.wallet || request.wallet.keyHash !== account.params.owner) return null;
  // The notice stays until the worker has approved or declined the offer.
  const settled =
    offered !== null &&
    (requests.data ?? []).some((r) => r.id === offered.id && r.status !== "offered" && r.status !== "requested");
  if (offered && !settled) {
    return (
      <Notice tone="good">
        The demo lender offered {formatAmount(BigInt(offered.principal))} tUSD; you would repay{" "}
        {formatAmount(BigInt(offered.debt))} tUSD from your next withdrawals. The offer shows in your advance card within
        15 seconds: review it there and approve to receive the money.
      </Notice>
    );
  }
  if (!open || lien) return request.used ? <>{request.status}</> : null;
  const tooMuch = BigInt(open.principal) > LEND_MAX;

  async function ask() {
    if (!open) return;
    const answer = await request.run("Ask the demo lender", demoLend(open.id), false);
    if (answer) {
      const { id, principal, offer } = answer.advance;
      setOffered({ id, principal, debt: offer?.debt ?? principal });
      void requests.reload();
    }
  }

  return (
    <DemoCard
      icon={<Lightning size={22} />}
      title="Ask the demo lender"
      action={
        <button type="button" className="btn btn-accent" disabled={request.busy || tooMuch} onClick={() => void ask()}>
          Ask the demo lender
        </button>
      }
      status={request.status}
    >
      {tooMuch
        ? `The demo lender funds up to ${formatAmount(LEND_MAX)} tUSD. Cancel this request and ask for less to try it.`
        : `No lender around? The demo wallet can fund your request for ${formatAmount(BigInt(open.principal))} tUSD as a lender would. You still review and approve the offer, and it is repaid first from your withdrawals.`}
    </DemoCard>
  );
}

// The /try guide -------------------------------------------------------------------

type GuideStep = { title: string; body: ReactNode; done?: boolean; extra?: ReactNode };

function GoTo({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="btn btn-ghost btn-sm demo-go">
      {children} <ArrowRight size={14} aria-hidden="true" />
    </Link>
  );
}

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="ext-link">
      {children}
      <ArrowUpRight size={13} aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** "Try it with one wallet": every part of Adelanto, step by step, with a fresh Lace wallet. */
export function TryGuide() {
  const demo = useDemo();
  const { wallet, balance, available, connecting, connect } = useWallet();
  const accounts = useLoad(wallet ? () => listAccounts(wallet.keyHash) : null, [wallet?.keyHash]);
  const funded = balance !== null && balance.tusd > 0n && balance.lovelace >= LOW_ADA;
  const hasAccount = (accounts.data ?? []).length > 0;

  const steps: GuideStep[] = [
    {
      title: "Install Lace and switch it to the test network",
      body: (
        <>
          Install the <External href="https://www.lace.io">Lace wallet</External> and create a wallet. In Lace, open
          Settings, then Network, and choose <strong>Preprod</strong>.
        </>
      ),
      done: wallet !== null,
    },
    {
      title: "Connect and get test money",
      body: demo ? (
        <>
          Connect Lace to this app, then ask the demo wallet for {formatAmount(FUND.tusd)} tUSD and {FUND.ada} tADA. You
          sign a message, which costs nothing; the money arrives within a minute.
        </>
      ) : (
        <>
          Connect Lace to this app. This copy of Adelanto has no demo wallet, so get tADA from the{" "}
          <External href="https://docs.cardano.org/cardano-testnets/tools/faucet">testnet faucet</External>; tUSD comes
          from whoever runs it.
        </>
      ),
      done: funded,
      extra: !wallet ? (
        available.length > 0 ? (
          <div className="btn-row">
            {available.map((w) => (
              <button
                key={w.id}
                type="button"
                className="btn btn-primary btn-sm"
                disabled={connecting}
                onClick={() => void connect(w.id)}
              >
                {connecting ? "Connecting…" : `Connect ${w.name}`}
              </button>
            ))}
          </div>
        ) : (
          <span className="muted small">No wallet found in this browser yet. Install Lace, then reload this page.</span>
        )
      ) : (
        <DemoFund always />
      ),
    },
    {
      title: "Set collateral in Lace",
      body: (
        <>
          Transactions that run smart contracts need about 5 tADA set aside as collateral. It stays yours. The first
          time this app asks for it, Lace shows a collateral prompt: approve it (if no single coin fits, Lace offers a
          small transaction to set the amount aside). Other wallets, such as Eternl, have a Collateral option in their
          settings.
        </>
      ),
    },
    {
      title: "Open a Pay Account",
      body: <>On the Worker page, name your account and open it. This is where pay is streamed to you.</>,
      done: hasAccount,
      extra: <GoTo href="/worker">Worker page</GoTo>,
    },
    {
      title: "Start a demo pay stream and watch pay arrive",
      body: demo ? (
        <>
          On your Pay Account, press <strong>Start a demo pay stream</strong>. The demo wallet acts as your employer and
          streams {formatAmount(STREAM.tusd)} tUSD over {STREAM.minutes} minutes. Your earnings count up every second.
        </>
      ) : (
        <>Share your Pay Account ID with an employer, who starts a stream on the Employer page.</>
      ),
      extra: <GoTo href="/worker">Worker page</GoTo>,
    },
    {
      title: "Withdraw",
      body: <>Press Withdraw to take what you have earned so far into your wallet. You pay only the network fee.</>,
      extra: <GoTo href="/worker">Worker page</GoTo>,
    },
    {
      title: "Ask for an advance, have it funded, approve it",
      body: demo ? (
        <>
          Press <strong>Get an advance</strong> and ask for up to what is shown (at most {formatAmount(LEND_MAX)} tUSD
          from the demo lender). Then press <strong>Ask the demo lender</strong>: it funds the request as a lender would.
          Review the offer in your advance card and approve it to receive the money.
        </>
      ) : (
        <>Press Get an advance. A lender funds it on the Lender page, then you review and approve the offer.</>
      ),
      extra: <GoTo href="/worker">Worker page</GoTo>,
    },
    {
      title: "Withdraw again: the lender is paid first",
      body: (
        <>
          Wait a few minutes for more pay, then withdraw. The same transaction repays the lender first, up to what you
          owe, and sends you the rest. Once the advance is repaid, withdrawals are all yours again.
        </>
      ),
      extra: <GoTo href="/worker">Worker page</GoTo>,
    },
  ];
  const current = steps.findIndex((s) => !s.done);

  return (
    <div className="page">
      <PageHead
        eyebrow="Try it"
        title="Try Adelanto with one wallet"
        lead="About ten minutes, with a fresh Lace wallet on the Cardano test network. You play the worker; a demo wallet run by this app plays the employer and the lender. Everything uses test money with no value."
      />
      {!demo && (
        <Notice tone="info">
          This copy of Adelanto has no demo wallet, so the test-money, pay-stream and lender shortcuts below are not
          available. Every step still works with a second wallet as employer and lender.
        </Notice>
      )}
      <ol className="demo-steps">
        {steps.map((step, i) => (
          <li
            key={step.title}
            className={`card demo-step${step.done ? " demo-step-done" : ""}${i === current ? " demo-step-current" : ""}`}
            aria-current={i === current ? "step" : undefined}
          >
            <span className="demo-step-dot" aria-hidden="true">
              {i + 1}
            </span>
            <div className="demo-step-main stack-xs">
              <div className="row-between">
                <strong>{step.title}</strong>
                {step.done && <Badge tone="good">Done</Badge>}
              </div>
              <span className="muted">{step.body}</span>
              {step.extra}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
