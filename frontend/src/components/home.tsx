"use client";

import Link from "next/link";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";

import { formatAmount, formatBps } from "@/lib/format";
import { useChain, useSettings } from "@/lib/hooks";

import { ArrowRight, Buildings, Check, HandCoins, UserCircle } from "./icons";
import {
  CapDiagram,
  EmployerVisual,
  LenderVisual,
  PauseDiagram,
  SplitDiagram,
  TryVisual,
  useReveal,
  WorkerVisual,
} from "./landing-visuals";
import { ThemeToggle } from "./theme";
import { formatDecimal, useTick } from "./ticker";

// The landing page. Its protocol terms are read live from Settings; the hero
// ticker and the screens in "How it works" are labelled examples.

const EXAMPLE_TOTAL = 1000;
const EXAMPLE_DAYS = 30;
const EXAMPLE_ELAPSED_DAYS = 12.37;

const NETWORK_NAMES = { preprod: "Preprod", preview: "Preview", mainnet: "Mainnet" } as const;

/** A reveal delay for one staggered item, read by the landing CSS as `--d`. */
const delay = (ms: number) => ({ "--d": `${ms}ms` }) as CSSProperties;

/** The example stream behind the hero card and the first "How it works" screen: one clock for both. */
function useExampleStream(): { earned: number; days: number } {
  const [start] = useState(() => Date.now() - EXAMPLE_ELAPSED_DAYS * 86_400_000);
  const now = useTick(120);
  const days = (now - start) / 86_400_000;
  return { earned: Math.min(EXAMPLE_TOTAL, (days / EXAMPLE_DAYS) * EXAMPLE_TOTAL), days };
}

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
  const { earned, days } = useExampleStream();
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

const ROLE_ICONS = { Worker: UserCircle, Employer: Buildings, Lender: HandCoins } as const;

function RoleTag({ who }: { who: Who }) {
  const Icon = ROLE_ICONS[who];
  return (
    <span className={`role-tag role-${who.toLowerCase()}`}>
      <Icon size={13} weight="bold" aria-hidden="true" />
      {who}
    </span>
  );
}

function Chapter({
  n,
  k,
  coral,
  title,
  text,
  roles,
  device,
  screen,
}: {
  n: string;
  k: string;
  coral?: boolean;
  title: string;
  text: ReactNode;
  roles: [Who, string][];
  /** The worker uses a phone; the employer and lender use the web. */
  device: "phone" | "web";
  screen: ReactNode;
}) {
  return (
    <article className={coral ? "chapter chapter-coral" : "chapter"} data-reveal>
      <div className="chapter-rail" aria-hidden="true">
        <span className="chapter-node">{n}</span>
      </div>
      <div className="chapter-text">
        <span className={coral ? "kicker kicker-coral" : "kicker"}>
          <span className="sr-only">Step {Number(n)}: </span>
          {k}
        </span>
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
        <div className={`mock-card mock-${device}`}>
          <span className={`mock-chrome mock-chrome-${device}`} aria-hidden="true">
            {device === "web" && (
              <>
                <i />
                <i />
                <i />
              </>
            )}
          </span>
          {screen}
        </div>
        <figcaption>Example screen</figcaption>
      </figure>
    </article>
  );
}

/** The employer's stream, running: the same example clock as the hero card. */
function StreamLive() {
  const { earned, days } = useExampleStream();
  return (
    <div className="mock-live" aria-hidden="true">
      <span className="mock-live-top">
        <span className="row-icon">
          <span className="live-dot" /> Paid so far · day {Math.min(EXAMPLE_DAYS, Math.floor(days) + 1)}
        </span>
        <strong className="num">{formatDecimal(earned, 4)}</strong>
      </span>
      <span className="mock-live-bar">
        <span style={{ width: `${(earned / EXAMPLE_TOTAL) * 100}%` }} />
      </span>
    </div>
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
  const params = useSettings(chain);
  const p = params.data;
  const scrolled = useScrolled(80);
  const root = useRef<HTMLDivElement>(null);
  useReveal(root);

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
    <div className="landing" ref={root}>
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
        <ThemeToggle />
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

      <section id="how" className="section section-light how">
        <div className="section-glow" aria-hidden="true" />
        <div className="section-head" data-reveal>
          <span className="kicker">HOW IT WORKS</span>
          <h2>Four moments. Three people. One app.</h2>
          <p>What the worker sees on their phone, and what the employer or lender sees on the web.</p>
        </div>
        <div className="chapters">
          <Chapter
            n="01"
            k="STREAM"
            title="Your employer sets it up once."
            text="An amount and a duration. 1,000 tUSD over 30 days runs at about 33.33 a day, second by second, into your Pay Account."
            roles={[
              ["Employer", "Starts the stream and signs once."],
              ["Worker", "Nothing to do. Pay starts arriving."],
            ]}
            device="web"
            screen={
              <>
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
                <StreamLive />
              </>
            }
          />
          <Chapter
            n="02"
            k="WITHDRAW"
            title="Take what you've earned. Anytime."
            text="Rent due on the 12th? Withdraw twelve days of pay. No request, no approval. It arrives with the next block or two."
            roles={[
              ["Worker", "Taps Withdraw and approves in their wallet."],
              ["Employer", "Nothing. It shows in the stream list."],
            ]}
            device="phone"
            screen={
              <>
                <span className="mock-kicker">WORKER · WITHDRAW</span>
                <strong className="mock-figure">400 tUSD</strong>
                <ul className="mock-steps">
                  {["Approved in wallet", "Submitted", "Confirmed"].map((step, i) => (
                    <li key={step} style={{ ["--i" as string]: i }}>
                      <Check size={12} aria-hidden="true" /> {step}
                    </li>
                  ))}
                </ul>
                <span className="mock-good">400 tUSD received</span>
              </>
            }
          />
          <Chapter
            n="03"
            k="ADVANCE"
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
            device="phone"
            screen={
              <>
                <span className="mock-kicker">WORKER · ADVANCE · STEP 3 OF 3</span>
                <strong className="mock-title">Your advance is ready</strong>
                <div className="mock-rows">
                  <MockRow label="You receive" value="300 tUSD" />
                  {owe !== null && <MockRow label={`Fee (${fee})`} value={`${formatAmount(owe - 300n)} tUSD`} />}
                  {owe !== null && <MockRow label="You'll owe" value={`${formatAmount(owe)} tUSD`} tone="coral" />}
                </div>
                <span className="mock-btn mock-btn-shine">Approve · receive 300 tUSD</span>
              </>
            }
          />
          <Chapter
            n="04"
            k="AUTO-REPAY"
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
            device="phone"
            screen={
              <>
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
              </>
            }
          />
        </div>
      </section>

      <section id="who" className="section section-white who">
        <div className="section-head" data-reveal>
          <span className="kicker">WHO IT&apos;S FOR</span>
          <h2>Built for remote teams in Latin America and Africa.</h2>
        </div>
        <div className="who-grid">
          <article className="who-card who-card-worker" data-reveal style={delay(0)}>
            <div className="who-top">
              <span className="who-icon">
                <UserCircle size={26} aria-hidden="true" />
              </span>
              <RoleTag who="Worker" />
            </div>
            <WorkerVisual />
            <h3>Stop waiting for payday.</h3>
            <p>
              See your pay arrive live on your phone. Withdraw whenever you need it. Advances up to {max ?? "a set share"} of
              what you haven&apos;t earned yet.
            </p>
            <Link href="/worker" className="who-link">
              Open your Pay Account <ArrowRight size={16} weight="bold" aria-hidden="true" />
            </Link>
          </article>
          <article className="who-card who-card-employer" data-reveal style={delay(120)}>
            <div className="who-top">
              <span className="who-icon">
                <Buildings size={26} aria-hidden="true" />
              </span>
              <RoleTag who="Employer" />
            </div>
            <EmployerVisual />
            <h3>Set it once. Pay flows.</h3>
            <p>
              Pick a worker&apos;s Pay Account, an amount and a duration. No payroll runs, no cross-border wires, no advance
              requests to handle.
            </p>
            <Link href="/employer" className="who-link">
              Start a pay stream <ArrowRight size={16} weight="bold" aria-hidden="true" />
            </Link>
          </article>
          <article className="who-card who-card-lender" data-reveal style={delay(240)}>
            <div className="who-top">
              <span className="who-icon">
                <HandCoins size={26} aria-hidden="true" />
              </span>
              <RoleTag who="Lender" />
            </div>
            <LenderVisual />
            <h3>Short loans backed by real income.</h3>
            <p>
              Fund advances against pay that&apos;s already scheduled. Repaid first from withdrawals, and you can trigger
              one yourself.
            </p>
            <Link href="/lender" className="who-link">
              Browse requests <ArrowRight size={16} weight="bold" aria-hidden="true" />
            </Link>
          </article>
        </div>
      </section>

      <section id="safe" className="section section-night safe">
        <div className="safe-grid-bg" aria-hidden="true" />
        <div className="section-head" data-reveal>
          <span className="kicker kicker-sky">WHY IT&apos;S SAFE</span>
          <h2>The rules are built in, not promised.</h2>
        </div>
        <div className="safe-grid">
          <article className="safe-item" data-reveal style={delay(0)}>
            <SplitDiagram />
            <span className="kicker kicker-sky">01</span>
            <h3>Repayment is enforced</h3>
            <p>
              While an advance is open, every withdrawal pays the lender first. The Pay Account&apos;s contract does it, so
              nobody can route money around it.
            </p>
          </article>
          <article className="safe-item" data-reveal style={delay(120)}>
            <PauseDiagram />
            <span className="kicker kicker-sky">02</span>
            <h3>A pause never traps your money</h3>
            <p>If advances are paused, new ones stop. Withdrawals always keep working.</p>
          </article>
          <article className="safe-item" data-reveal style={delay(240)}>
            <CapDiagram owe={owe} />
            <span className="kicker kicker-sky">03</span>
            <h3>Never more than owed</h3>
            <p>
              {owe !== null ? `Borrow 300 tUSD, repay ${formatAmount(owe)}. ` : ""}Once that&apos;s covered, the
              lender&apos;s share drops to zero.
            </p>
          </article>
        </div>
      </section>

      <section id="try" className="section try" aria-labelledby="try-title">
        <div className="try-panel" data-reveal>
          <div className="try-text">
            <span className="kicker kicker-sky">TRY IT</span>
            <h2 id="try-title">Try it with one wallet.</h2>
            <p>
              Try Adelanto on preprod, Cardano&apos;s test network, with one Lace wallet. Test money is provided, so
              nothing real is at stake.
            </p>
            <ul className="try-facts">
              <li>
                <Check size={14} weight="bold" aria-hidden="true" /> Preprod test network
              </li>
              <li>
                <Check size={14} weight="bold" aria-hidden="true" /> One Lace wallet
              </li>
              <li>
                <Check size={14} weight="bold" aria-hidden="true" /> Test money provided
              </li>
            </ul>
            <div className="btn-row">
              <Link href="/try" className="btn btn-sky btn-xl">
                Try it on preprod <ArrowRight size={18} weight="bold" aria-hidden="true" />
              </Link>
            </div>
          </div>
          <TryVisual />
        </div>
      </section>

      <section id="faq" className="section section-light faq">
        <div className="section-head faq-head" data-reveal>
          <span className="kicker">FAQ</span>
          <h2>Questions, answered.</h2>
          <p>Everything here runs on a test network with tUSD, a test dollar token.</p>
        </div>
        <div className="faq-list" data-reveal>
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
                <span aria-hidden="true" className="faq-plus" />
              </summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </section>
      </main>

      <footer className="landing-footer">
        <div className="footer-top">
          <div className="footer-brand">
            <span className="brand">adelanto</span>
            <span>Adelanto runs on a test network with tUSD, a test dollar token. Balances have no real-world value.</span>
          </div>
          <nav className="footer-links" aria-label="App">
            <Link href="/worker">Worker</Link>
            <Link href="/employer">Employer</Link>
            <Link href="/lender">Lender</Link>
            <Link href="/treasury">Treasury</Link>
            <Link href="/try">Try it</Link>
          </nav>
        </div>
        <span className="small footer-credit">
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
