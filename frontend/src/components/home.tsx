"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useState } from "react";

import { fetchParams } from "@/lib/chain";
import { formatAmount, formatBps } from "@/lib/format";
import { useChain, useLoad } from "@/lib/hooks";

import { Check } from "./icons";
import { formatDecimal, useTick } from "./ticker";

// The landing page. Its protocol terms are read live from Settings; the hero
// ticker and the screens in "How it works" are labelled examples.

const EXAMPLE_TOTAL = 1000;
const EXAMPLE_DAYS = 30;
const EXAMPLE_ELAPSED_DAYS = 12.37;

const NETWORK_NAMES = { preprod: "Preprod", preview: "Preview", mainnet: "Mainnet" } as const;

function useScrolled(threshold: number): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > threshold);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [threshold]);
  return scrolled;
}

function ExampleTicker() {
  const [start] = useState(() => Date.now() - EXAMPLE_ELAPSED_DAYS * 86_400_000);
  const now = useTick(120);
  const days = (now - start) / 86_400_000;
  const earned = Math.min(EXAMPLE_TOTAL, (days / EXAMPLE_DAYS) * EXAMPLE_TOTAL);
  return (
    <div className="hero-card" role="timer" aria-live="off" aria-label={`Example stream: about ${Math.floor(earned)} of ${EXAMPLE_TOTAL} tUSD earned`}>
      <span className="hero-card-top">
        <span>EXAMPLE STREAM · LIVE</span>
        <span className="row-icon">
          <span className="live-dot pulse" aria-hidden="true" />
          DAY {Math.min(EXAMPLE_DAYS, Math.floor(days) + 1)} / {EXAMPLE_DAYS}
        </span>
      </span>
      <span className="hero-card-value num" aria-hidden="true">
        {formatDecimal(earned, 4)} <span className="unit">tUSD</span>
      </span>
      <span className="hero-card-bar" aria-hidden="true">
        <span style={{ width: `${(earned / EXAMPLE_TOTAL) * 100}%` }} />
      </span>
      <span className="hero-card-note">An illustration: 1,000 tUSD paid over 30 days</span>
    </div>
  );
}

type Who = "Worker" | "Employer" | "Lender";

function RoleTag({ who }: { who: Who }) {
  return <span className={`role-tag role-${who.toLowerCase()}`}>{who}</span>;
}

function Chapter({
  k,
  coral,
  title,
  text,
  roles,
  screen,
}: {
  k: string;
  coral?: boolean;
  title: string;
  text: ReactNode;
  roles: [Who, string][];
  screen: ReactNode;
}) {
  return (
    <article className="chapter">
      <div className="chapter-text">
        <span className={coral ? "kicker kicker-coral" : "kicker"}>{k}</span>
        <h3>{title}</h3>
        <p>{text}</p>
        <ul className="chapter-roles">
          {roles.map(([who, what]) => (
            <li key={who}>
              <RoleTag who={who} />
              <span>{what}</span>
            </li>
          ))}
        </ul>
      </div>
      <figure className="mock" aria-label={`Example screen: ${title}`}>
        {screen}
        <figcaption>Example screen</figcaption>
      </figure>
    </article>
  );
}

function MockRow({ label, value, tone }: { label: string; value: ReactNode; tone?: "coral" | "good" }) {
  return (
    <div className="mock-row">
      <span>{label}</span>
      <strong className={tone}>{value}</strong>
    </div>
  );
}

export function Home() {
  const { chain, error: chainError } = useChain();
  const params = useLoad(chain ? () => fetchParams(chain) : null, [chain]);
  const p = params.data;
  const scrolled = useScrolled(80);

  const fee = p ? formatBps(p.feeBps) : null;
  const max = p ? formatBps(p.maxAdvanceBps) : null;
  // The worked example of the copy, with the live fee: borrow 300, owe this.
  const owe = p && chain ? chain.offchain.advanceDebt(300n, p.feeBps) : null;
  const termsError = chainError
    ? `Could not load the configuration: ${chainError}`
    : params.error
      ? `Could not read the protocol settings: ${params.error}`
      : null;

  const term = (value: ReactNode, note: string) =>
    termsError ? <span className="term-missing">unavailable</span> : p ? (
      <>
        {value} <span className="term-note">{note}</span>
      </>
    ) : (
      <span className="term-missing">reading…</span>
    );

  return (
    <div className="landing">
      <a className="skip-link" href="#how">
        Skip to content
      </a>
      <header className={scrolled ? "landing-nav solid" : "landing-nav"}>
        <Link href="/" className="brand">
          adelanto
        </Link>
        <span className="spacer" />
        <nav className="landing-links" aria-label="Sections">
          <a href="#how">How it works</a>
          <a href="#who">Who it&apos;s for</a>
          <a href="#safe">Safety</a>
          <a href="#faq">FAQ</a>
        </nav>
        <Link href="/worker" className="btn btn-light">
          Open the app
        </Link>
      </header>

      <main>
      <section className="landing-hero">
        <div className="hero-photo" aria-hidden="true" />
        <div className="hero-tint" aria-hidden="true" />
        <div className="hero-shade hero-shade-landing" aria-hidden="true" />
        <div className="landing-hero-text">
          <h1>Your pay is moving.</h1>
          <p>Earned by the second. Withdraw any moment. Need it sooner? Take an advance that repays itself.</p>
          <div className="btn-row">
            <Link href="/worker" className="btn btn-sky btn-xl">
              Open your Pay Account
            </Link>
            <a href="#how" className="btn btn-glass btn-xl">
              See how it works
            </a>
          </div>
        </div>
        <ExampleTicker />
      </section>

      <section className="terms" aria-label="Current terms, read from the chain">
        <div className="term">
          <span className="term-label">Advance limit</span>
          <span className="term-value">{term(max, "of unearned pay, fee included")}</span>
        </div>
        <div className="term">
          <span className="term-label">Advance fee</span>
          <span className="term-value">{term(fee, "flat, shown upfront")}</span>
        </div>
        <div className="term">
          <span className="term-label">Withdrawals</span>
          <span className="term-value">
            Always on <span className="term-note">even if advances pause</span>
          </span>
        </div>
        <div className="term">
          <span className="term-label">Network</span>
          <span className="term-value">
            {chain ? (
              <>
                <span className="live-dot" aria-hidden="true" />
                {NETWORK_NAMES[chain.config.network]} · tUSD
                {p?.paused && <span className="term-note"> · advances paused</span>}
              </>
            ) : (
              <span className="term-missing">{termsError ? "unavailable" : "reading…"}</span>
            )}
          </span>
        </div>
        {termsError && <p className="terms-error">{termsError}</p>}
      </section>

      <section id="how" className="section section-light">
        <div className="section-head">
          <span className="kicker">HOW IT WORKS</span>
          <h2>Four moments. Three people. One app.</h2>
          <p>What the worker sees on their phone, and what the employer or lender sees on the web.</p>
        </div>
        <div className="chapters">
          <Chapter
            k="01 · STREAM"
            title="Your employer sets it up once."
            text="An amount and a duration. 1,000 tUSD over 30 days runs at about 33.33 a day, second by second, into your Pay Account."
            roles={[
              ["Employer", "Starts the stream and signs once."],
              ["Worker", "Nothing to do. Pay starts arriving."],
            ]}
            screen={
              <div className="mock-card">
                <span className="mock-kicker">EMPLOYER</span>
                <strong className="mock-title">Start a pay stream</strong>
                <MockRow label="Amount" value="1,000 tUSD" />
                <MockRow label="Duration" value="30 days" />
                <div className="mock-note">
                  <span>Rate</span>
                  <strong>33.33 tUSD/day</strong>
                </div>
                <span className="mock-btn">
                  <Check size={14} aria-hidden="true" /> Stream started
                </span>
              </div>
            }
          />
          <Chapter
            k="02 · WITHDRAW"
            title="Take what you've earned. Anytime."
            text="Rent due on the 12th? Withdraw twelve days of pay. No request, no approval. It arrives with the next block or two."
            roles={[
              ["Worker", "Taps Withdraw and approves in their wallet."],
              ["Employer", "Nothing. It shows in the stream list."],
            ]}
            screen={
              <div className="mock-card">
                <span className="mock-kicker">WORKER · WITHDRAW</span>
                <strong className="mock-figure">400 tUSD</strong>
                <ul className="mock-steps">
                  <li>
                    <Check size={12} aria-hidden="true" /> Approved in wallet
                  </li>
                  <li>
                    <Check size={12} aria-hidden="true" /> Submitted
                  </li>
                  <li>
                    <Check size={12} aria-hidden="true" /> Confirmed
                  </li>
                </ul>
                <span className="mock-good">400 tUSD received</span>
              </div>
            }
          />
          <Chapter
            k="03 · ADVANCE"
            coral
            title="Need it sooner? Borrow ahead."
            text={
              <>
                Up to {max ?? "a set share"} of what you haven&apos;t earned yet, fee included, for a flat{" "}
                {fee ?? "fee"}. A lender funds it and signs first. You see the total before you approve.
              </>
            }
            roles={[
              ["Worker", "Requests 300 tUSD, then approves to receive it."],
              ["Lender", "Reviews the request, funds it, signs first."],
            ]}
            screen={
              <div className="mock-card">
                <span className="mock-kicker">WORKER · ADVANCE · STEP 3 OF 3</span>
                <strong className="mock-title">Your advance is ready</strong>
                <MockRow label="You receive" value="300 tUSD" />
                {owe !== null && <MockRow label={`Fee (${fee})`} value={`${formatAmount(owe - 300n)} tUSD`} />}
                {owe !== null && <MockRow label="You'll owe" value={`${formatAmount(owe)} tUSD`} tone="coral" />}
                <span className="mock-btn">Approve · receive 300 tUSD</span>
              </div>
            }
          />
          <Chapter
            k="04 · AUTO-REPAY"
            coral
            title="It pays itself back."
            text={
              <>
                Your next withdrawal sends the lender&apos;s share first and shows you the split before you sign.
                {owe !== null && <> Once {formatAmount(owe)} tUSD is covered, it stops.</>}
              </>
            }
            roles={[
              ["Worker", "Withdraws as usual. Sees the split first."],
              ["Lender", "Is repaid first. Can trigger a withdrawal if needed."],
            ]}
            screen={
              <div className="mock-card">
                <span className="mock-kicker">WORKER · WITHDRAW</span>
                <strong className="mock-figure">400 tUSD</strong>
                <span className="mock-split" aria-hidden="true">
                  <span style={{ width: owe !== null ? `${(Number(owe) / 400) * 100}%` : "75%" }} />
                </span>
                {owe !== null && (
                  <div className="mock-row">
                    <span className="coral">{formatAmount(owe)} to your lender</span>
                    <strong>{formatAmount(400n - owe)} to you</strong>
                  </div>
                )}
                <MockRow label="Owed to lender after this" value="0 · cleared" tone="good" />
              </div>
            }
          />
        </div>
      </section>

      <section id="who" className="section section-white">
        <div className="section-head">
          <span className="kicker">WHO IT&apos;S FOR</span>
          <h2>Built for remote teams in Latin America and Africa.</h2>
        </div>
        <div className="who-grid">
          <div className="who-card">
            <RoleTag who="Worker" />
            <h3>Stop waiting for payday.</h3>
            <p>
              See your pay arrive live on your phone. Withdraw whenever you need it. Advances up to {max ?? "a set share"} of
              what you haven&apos;t earned yet.
            </p>
            <Link href="/worker">Open your Pay Account →</Link>
          </div>
          <div className="who-card">
            <RoleTag who="Employer" />
            <h3>Set it once. Pay flows.</h3>
            <p>
              Pick a worker&apos;s Pay Account, an amount and a duration. No payroll runs, no cross-border wires, no advance
              requests to handle.
            </p>
            <Link href="/employer">Start a pay stream →</Link>
          </div>
          <div className="who-card">
            <RoleTag who="Lender" />
            <h3>Short loans backed by real income.</h3>
            <p>
              Fund advances against pay that&apos;s already scheduled. Repaid first from withdrawals, and you can trigger
              one yourself.
            </p>
            <Link href="/lender">Browse requests →</Link>
          </div>
        </div>
      </section>

      <section id="safe" className="section section-night">
        <div className="section-head">
          <span className="kicker kicker-sky">WHY IT&apos;S SAFE</span>
          <h2>The rules are built in, not promised.</h2>
        </div>
        <div className="safe-grid">
          <div className="safe-item">
            <span className="kicker kicker-sky">01</span>
            <h3>Repayment is enforced</h3>
            <p>
              While an advance is open, every withdrawal pays the lender first. The Pay Account&apos;s contract does it, so
              nobody can route money around it.
            </p>
          </div>
          <div className="safe-item">
            <span className="kicker kicker-sky">02</span>
            <h3>A pause never traps your money</h3>
            <p>If advances are paused, new ones stop. Withdrawals always keep working.</p>
          </div>
          <div className="safe-item">
            <span className="kicker kicker-sky">03</span>
            <h3>Never more than owed</h3>
            <p>
              {owe !== null ? `Borrow 300 tUSD, repay ${formatAmount(owe)}. ` : ""}Once that&apos;s covered, the
              lender&apos;s share drops to zero.
            </p>
          </div>
        </div>
      </section>

      <section id="faq" className="section section-light faq">
        <div className="section-head">
          <span className="kicker">FAQ</span>
          <h2>Questions, answered.</h2>
        </div>
        <div className="faq-list">
          {[
            {
              q: "What do I need to start?",
              a: "A browser wallet such as Lace or Eternl, set to the test network. Workers open a Pay Account once, which costs a small network fee and a deposit.",
            },
            {
              q: "How much can I advance?",
              a: `Up to ${max ?? "a share set by the protocol"} of the pay you haven't earned yet, fee included. The app works out your exact limit from your streams.`,
            },
            {
              q: "What does it cost?",
              a: `A flat ${fee ?? "fee"} on the advance, added to what you owe${owe !== null ? `: borrow 300 tUSD, owe ${formatAmount(owe)}` : ""}. Withdrawals only cost the small network fee.`,
            },
            {
              q: "How do I repay?",
              a: "You don't have to do anything. Each withdrawal pays your lender first until the advance is cleared, and you see the split before you sign.",
            },
            {
              q: "What if advances are paused?",
              a: "New advances stop. Withdrawals keep working, and open advances keep repaying as normal.",
            },
            { q: "Is this real money?", a: "No. Adelanto runs on a test network with tUSD, a test dollar token." },
          ].map((f) => (
            <details key={f.q} className="faq-item">
              <summary>
                <span>{f.q}</span>
                <span aria-hidden="true" className="faq-plus">
                  +
                </span>
              </summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </section>
      </main>

      <footer className="landing-footer">
        <span className="brand">adelanto</span>
        <span>Adelanto runs on a test network with tUSD, a test dollar token. Balances have no real-world value.</span>
        <nav className="footer-links" aria-label="App">
          <Link href="/worker">Worker</Link>
          <Link href="/employer">Employer</Link>
          <Link href="/lender">Lender</Link>
          <Link href="/treasury">Treasury</Link>
        </nav>
        <span className="small">
          City photo from{" "}
          <a href="https://images.unsplash.com/photo-1477959858617-67f85cf4f1df" target="_blank" rel="noreferrer">
            Unsplash
          </a>
          .
        </span>
      </footer>
    </div>
  );
}
