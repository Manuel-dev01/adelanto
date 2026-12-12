import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ClaimPlan } from "adelanto-off-chain";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Chain, fetchParams, loadChain } from "@/lib/chain";
import { SETTINGS_RETRY_MS, type TxState, txTiming, useSettings } from "@/lib/hooks";
import { WalletProvider } from "@/lib/wallet";

import { OfferReview } from "./advance";
import { WithdrawDialog } from "./claim";
import { ConnectCard } from "./connect";
import { EmployerView } from "./employer";
import { BottomNav, Header } from "./header";
import { Home } from "./home";
import { LenderView } from "./lender";
import { ThemeToggle } from "./theme";
import { earnedAt, formatRate, nowMarkerLeft, ratePerSecond, RollingNumber } from "./ticker";
import { TreasuryView } from "./treasury";
import { failedSegment, nextStep, type TxAction, type TxFlow, TxProgress, useTxFlow } from "./tx";
import { Dialog, ErrorLine, Segments, Steps } from "./ui";
import { WorkerView } from "./worker";

// Smoke renders, offline and without a wallet: every request fails, as it
// would with no server, and the pages must still render and say why.

vi.mock("next/navigation", () => ({ usePathname: () => "/worker" }));

// The real chain loader, which a test can stand in for once.
vi.mock("@/lib/chain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chain")>();
  return { ...actual, loadChain: vi.fn(actual.loadChain), fetchParams: vi.fn(actual.fetchParams) };
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("network unavailable in tests");
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

const withWallet = (node: ReactNode) => render(<WalletProvider>{node}</WalletProvider>);

describe("landing page", () => {
  it("has the headline, links into the app and says why the terms are missing", async () => {
    render(<Home />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your pay is moving.");
    for (const link of screen.getAllByRole("link", { name: /Open your Pay Account/ })) {
      expect(link.getAttribute("href")).toBe("/worker");
    }
    expect(screen.getByRole("link", { name: /Start a pay stream/ }).getAttribute("href")).toBe("/employer");
    expect(screen.getByRole("link", { name: /Browse requests/ }).getAttribute("href")).toBe("/lender");
    expect(screen.getByRole("timer").getAttribute("aria-label")).toMatch(/^Example stream/);
    expect(await screen.findByText(/Could not load the configuration/)).toBeTruthy();
  });
});

describe("header", () => {
  it("offers to connect a wallet and links every role", () => {
    withWallet(
      <>
        <Header />
        <BottomNav />
      </>,
    );
    expect(screen.getByRole("button", { name: "Connect wallet" })).toBeTruthy();
    for (const name of ["Worker", "Employer", "Lender", "Treasury"]) {
      expect(screen.getAllByRole("link", { name }).length).toBe(2);
    }
    const current = screen.getAllByRole("link", { name: "Worker" });
    expect(current.every((l) => l.getAttribute("aria-current") === "page")).toBe(true);
  });

  it("opens the wallet menu, which says when no wallet is installed", () => {
    withWallet(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(screen.getByText(/No Cardano wallet found/)).toBeTruthy();
  });
});

describe("theme toggle", () => {
  it("switches between light and dark", () => {
    render(<ThemeToggle />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});

describe("app pages without a wallet", () => {
  it("worker asks for a wallet", () => {
    withWallet(<WorkerView />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your pay, as you earn it");
    expect(screen.getByText(/Connect your wallet to see or open your Pay Account/)).toBeTruthy();
  });

  it("employer asks for a wallet", () => {
    withWallet(<EmployerView />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Pay your team");
    expect(screen.getByText(/Connect your wallet to start pay streams/)).toBeTruthy();
  });

  it("lender asks for a wallet", () => {
    withWallet(<LenderView />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Advances backed by real pay");
    expect(screen.getByText(/Connect your wallet to fund requests/)).toBeTruthy();
  });

  it("treasury asks for a wallet", () => {
    withWallet(<TreasuryView />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Treasury");
    expect(screen.getByText(/Connect your wallet to see or create your treasury/)).toBeTruthy();
  });

  it("the connect card says when no wallet is installed", () => {
    withWallet(<ConnectCard why="Connect to test." />);
    expect(screen.getByRole("heading", { name: "Connect your wallet" })).toBeTruthy();
    expect(screen.getByText(/No Cardano wallet found in this browser/)).toBeTruthy();
  });
});

function fakeFlow(state: TxState, extra: Partial<TxFlow> = {}): TxFlow {
  return {
    state,
    step: "building",
    fee: null,
    summary: null,
    busy: state.phase === "working" || state.phase === "submitted",
    reset: vi.fn(),
    retry: vi.fn(),
    run: vi.fn(),
    fail: vi.fn(),
    ...extra,
  } as TxFlow;
}

describe("transaction progress", () => {
  const url = "https://preprod.cardanoscan.io/transaction/abcdef0123456789";

  it("shows nothing when idle", () => {
    const { container } = render(<TxProgress flow={fakeFlow({ phase: "idle" })} />);
    expect(container.textContent).toBe("");
  });

  it("shows preparing, then the wallet step with the fee", () => {
    render(<TxProgress flow={fakeFlow({ phase: "working", label: "Withdraw" })} />);
    expect(screen.getByText("Preparing the transaction")).toBeTruthy();
    cleanup();
    render(<TxProgress flow={fakeFlow({ phase: "working", label: "Withdraw" }, { step: "wallet", fee: 190_000n })} />);
    expect(screen.getByText("Approve in your wallet")).toBeTruthy();
    expect(screen.getByText(/Network fee: 0.19 tADA/)).toBeTruthy();
  });

  it("shows the message to sign, which moves no funds, before the transaction", () => {
    render(<TxProgress flow={fakeFlow({ phase: "working", label: "Open Pay Account" }, { step: "message" })} />);
    expect(screen.getByText("Sign a message in your wallet")).toBeTruthy();
    expect(screen.getByText(/moves no funds/)).toBeTruthy();
  });

  it("links the explorer once submitted and confirmed", () => {
    render(<TxProgress flow={fakeFlow({ phase: "submitted", label: "Withdraw", txHash: "abcdef0123456789", url })} />);
    expect(screen.getByText("Submitted")).toBeTruthy();
    expect(screen.getByRole("link").getAttribute("href")).toBe(url);
    cleanup();
    render(<TxProgress flow={fakeFlow({ phase: "confirmed", label: "Withdraw", txHash: "abcdef0123456789", url })} />);
    expect(screen.getByText("Confirmed")).toBeTruthy();
  });

  it("explains a failure and offers to try again", () => {
    const flow = fakeFlow({ phase: "error", label: "Withdraw", message: "Wallet error 2: user declined to sign" });
    render(<TxProgress flow={flow} />);
    expect(screen.getByText("Transaction failed")).toBeTruthy();
    expect(screen.getByText(/You declined in your wallet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(flow.retry).toHaveBeenCalled();
  });

  it("picks a next step from the error", () => {
    expect(nextStep("UTxO Balance Insufficient").faucet).toBe(true);
    expect(nextStep("Failed to fetch").text).toMatch(/provider/);
    expect(nextStep("Something else").text).toMatch(/Nothing was sent/);
    expect(nextStep("SUBMIT_FAILED: BadInputsUTxO ... CollateralContainsNonADA").text).toMatch(/already spent/);
    expect(nextStep("You declined to sign the message, so nothing was changed.").text).toMatch(/You declined/);
    expect(nextStep("The signed message has expired, or your computer's clock is off").text).toMatch(/clock/);
  });

  it("shows the summary of the transaction actually built, also on a retry", async () => {
    vi.mocked(loadChain).mockResolvedValue({} as Chain);
    // First attempt: built, then declined. Second: fails before building.
    // Third: built again, from a later chain state.
    const summaries = ["443 tUSD: 153 to the lender, 290 to you", null, "460 tUSD: 153 to the lender, 307 to you"];
    let attempt = 0;
    const action: TxAction = async ({ signing }) => {
      const summary = summaries[attempt++];
      if (summary === null) throw new Error("Failed to fetch");
      signing({ fee: 190_000n }, summary);
      throw new Error("Wallet error 2: user declined to sign");
    };
    function Probe() {
      const flow = useTxFlow();
      return (
        <>
          <button type="button" onClick={() => void flow.run("Withdraw", action, "440 tUSD: planned")}>
            Start
          </button>
          <TxProgress flow={flow} />
        </>
      );
    }
    try {
      withWallet(<Probe />);
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      expect(await screen.findByText(summaries[0]!)).toBeTruthy();
      expect(screen.queryByText("440 tUSD: planned")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText(/provider did not answer/)).toBeTruthy();
      expect(screen.queryByText(/443 tUSD/)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText(summaries[2]!)).toBeTruthy();
    } finally {
      vi.mocked(loadChain).mockRestore();
    }
  });
});

describe("after a transaction is submitted", () => {
  const url = "https://preprod.cardanoscan.io/transaction/abcdef0123456789";

  it("says when it was not seen, links the explorer and can be dismissed", () => {
    const flow = fakeFlow({ phase: "unseen", label: "Withdraw", txHash: "abcdef0123456789", url });
    render(<TxProgress flow={flow} />);
    expect(screen.getByText("Not seen yet")).toBeTruthy();
    expect(screen.getByText(/check the explorer before you try again/)).toBeTruthy();
    expect(screen.getByRole("link").getAttribute("href")).toBe(url);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(flow.reset).toHaveBeenCalled();
  });

  it("tells the worker to decline an offer that went out of date", () => {
    expect(nextStep("This offer is out of date: something it spends was spent. BadInputsUTxO").text).toMatch(
      /Decline it and ask again/,
    );
  });

  it("keeps the action disabled until confirmed and the page has reloaded", async () => {
    const timing = { ...txTiming };
    txTiming.pollMs = 1;
    vi.mocked(loadChain).mockResolvedValue({
      config: { explorer: "https://explorer" },
      provider: { fetchTxInfo: async () => ({}) },
    } as unknown as Chain);
    let finishReload!: () => void;
    const reloaded = new Promise<void>((resolve) => (finishReload = resolve));
    function Probe() {
      const flow = useTxFlow(() => reloaded);
      return (
        <>
          <button type="button" disabled={flow.busy} onClick={() => void flow.run("Withdraw", async () => "ab12")}>
            Withdraw
          </button>
          <TxProgress flow={flow} />
        </>
      );
    }
    try {
      withWallet(<Probe />);
      const button = screen.getByRole("button", { name: "Withdraw" }) as HTMLButtonElement;
      fireEvent.click(button);
      expect(await screen.findByText("Confirmed")).toBeTruthy();
      // Confirmed, but the page has not read the chain again yet.
      expect(button.disabled).toBe(true);
      await act(async () => finishReload());
      await waitFor(() => expect(button.disabled).toBe(false));
    } finally {
      Object.assign(txTiming, timing);
      vi.mocked(loadChain).mockRestore();
    }
  });
});

describe("where a transaction failed", () => {
  it("marks the segment that failed", () => {
    expect(failedSegment("building", "Failed to fetch")).toBe(0);
    expect(failedSegment("message", "The signed message has expired")).toBe(1);
    expect(failedSegment("wallet", "SIGN_DECLINED: user declined sign tx")).toBe(1);
    expect(failedSegment("wallet", "Wallet error -1: account changed")).toBe(1);
    expect(failedSegment("wallet", "SUBMIT_FAILED: BadInputsUTxO")).toBe(2);
  });

  it("shows the failed segment in red, not the first one", () => {
    const state: TxState = { phase: "error", label: "Fund", message: "SUBMIT_FAILED: BadInputsUTxO" };
    const { container } = render(<TxProgress flow={fakeFlow(state, { step: "wallet" })} />);
    const segments = [...container.querySelectorAll(".tx-seg")];
    expect(segments.map((el) => el.classList.contains("bad"))).toEqual([false, false, true, false]);
  });
});

describe("error lines", () => {
  it("shows a provider error in plain words, with the raw text behind Details and a Retry", () => {
    const onRetry = vi.fn();
    const raw = 'Could not read the protocol settings: {"status":502,"data":{"error":"Bad Gateway"}}';
    render(<ErrorLine message={raw} onRetry={onRetry} />);
    expect(screen.getByRole("alert").textContent).toMatch(/The chain provider didn't answer \(502\)/);
    expect(screen.getByText("Details")).toBeTruthy();
    expect(screen.getByText(raw)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe("protocol settings", () => {
  afterEach(() => vi.useRealTimers());

  it("retries a failed read, and keeps trying until it works", async () => {
    vi.useFakeTimers();
    const settings = { params: "ok" } as never;
    const read = vi.mocked(fetchParams);
    // The first read and its two quick retries fail; the next round works.
    read.mockRejectedValueOnce(new Error("The chain provider answered 502"));
    read.mockRejectedValueOnce(new Error("The chain provider answered 502"));
    read.mockRejectedValueOnce(new Error("The chain provider answered 502"));
    read.mockResolvedValue(settings);
    try {
      const chain = {} as Chain;
      const { result } = renderHook(() => useSettings(chain));
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(read).toHaveBeenCalledTimes(3);
      expect(result.current.error).toMatch(/502/);
      expect(result.current.data).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(SETTINGS_RETRY_MS));
      expect(read).toHaveBeenCalledTimes(4);
      expect(result.current.error).toBeNull();
      expect(result.current.data).toBe(settings);
      // No more reads once it has worked.
      await act(() => vi.advanceTimersByTimeAsync(SETTINGS_RETRY_MS * 2));
      expect(read).toHaveBeenCalledTimes(4);
    } finally {
      read.mockRestore();
    }
  });
});

describe("offer review", () => {
  const terms = { principalToYou: 100n, debt: 102n, lenderAddress: null, stateKept: true, missing: ["owner"] };
  const offer = { built: { txHash: "ab12" } as never, terms };
  const props = { principal: 100n, owner: "owner", busy: false, onApprove: vi.fn(), onDecline: vi.fn() };

  it("always offers Decline, also when the offer can't be read", () => {
    render(<OfferReview {...props} offer={null} error="built.signers is none" outOfDate={null} />);
    expect(screen.getByText(/Could not read the offer/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(props.onDecline).toHaveBeenCalled();
  });

  it("disables Approve on an out-of-date offer and says why", () => {
    render(<OfferReview {...props} offer={offer} error={null} outOfDate="Your Pay Account changed" />);
    expect(screen.getByText(/This offer is out of date: Your Pay Account changed/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Approve/ }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    render(<OfferReview {...props} offer={offer} error={null} outOfDate={null} />);
    expect((screen.getByRole("button", { name: /Approve/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("pieces", () => {
  it("dialog closes on Escape", () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} title="Withdraw">
        <button type="button">Inside</button>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Withdraw" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("withdraw dialog shows the lender's share first", () => {
    const plan = { claimed: 400n, repay: 306n, ownerShare: 94n, next: { lien: null } } as unknown as ClaimPlan;
    render(<WithdrawDialog open onClose={() => undefined} plan={plan} onConfirm={() => undefined} />);
    expect(screen.getByText("306 tUSD")).toBeTruthy();
    expect(screen.getByRole("button", { name: /you get 94 tUSD/ })).toBeTruthy();
  });

  it("steps and segments render their state", () => {
    render(
      <>
        <Steps
          items={[
            { label: "Requested", state: "done", status: "done" },
            { label: "Lender signs", state: "current", status: "waiting" },
          ]}
        />
        <Segments total={3} done={1} label="Step 2 of 3" />
      </>,
    );
    expect(screen.getByText("Lender signs").closest("li")?.getAttribute("aria-current")).toBe("step");
    expect(screen.getByRole("img", { name: "Step 2 of 3" })).toBeTruthy();
  });

  it("the ticker computes linear earnings and renders rolling digits", () => {
    const s = [{ total: 1000, start: 0, end: 1_000_000 }];
    expect(earnedAt(s, 500_000)).toBe(500);
    expect(earnedAt(s, 2_000_000)).toBe(1000);
    expect(ratePerSecond(s, 1)).toBe(1);
    expect(ratePerSecond(s, 2_000_000)).toBe(0);
    expect(formatRate(0.000386)).toBe("0.0003860");
    const { container } = render(<RollingNumber text="12.5" />);
    expect(container.querySelectorAll(".roll-digit").length).toBe(3);
  });

  it("puts the Now label at the time elapsed, kept inside the timeline", () => {
    expect(nowMarkerLeft(0.95)).toBe("clamp(16px, 95%, calc(100% - 16px))");
    expect(nowMarkerLeft(0.123456)).toBe("clamp(16px, 12.35%, calc(100% - 16px))");
    expect(nowMarkerLeft(-0.2)).toBe("clamp(16px, 0%, calc(100% - 16px))");
    expect(nowMarkerLeft(1.5)).toBe("clamp(16px, 100%, calc(100% - 16px))");
    expect(nowMarkerLeft(Number.NaN)).toBe("clamp(16px, 0%, calc(100% - 16px))");
  });
});
