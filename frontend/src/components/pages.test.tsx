import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WalletProvider } from "@/lib/wallet";

import { Header } from "./header";
import { Home } from "./home";
import { TreasuryView } from "./treasury";
import { WorkerView } from "./worker";

// Smoke renders, offline and without a wallet: every request fails, as it
// would with no server, and the pages must still render and say why.

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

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
});

describe("landing page", () => {
  it("explains the flow and links to the three views", async () => {
    render(<Home />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/Get paid as you work/);
    expect(screen.getByRole("link", { name: /Employer/ }).getAttribute("href")).toBe("/employer");
    expect(screen.getByRole("link", { name: /Worker/ }).getAttribute("href")).toBe("/worker");
    expect(screen.getByRole("link", { name: /Lender/ }).getAttribute("href")).toBe("/lender");
    expect(await screen.findByText(/Could not load the configuration/)).toBeTruthy();
  });
});

describe("header", () => {
  it("offers to connect a wallet", () => {
    render(
      <WalletProvider>
        <Header />
      </WalletProvider>,
    );
    expect(screen.getByRole("button", { name: "Connect wallet" })).toBeTruthy();
  });
});

describe("worker view", () => {
  it("asks for a wallet", () => {
    render(
      <WalletProvider>
        <WorkerView />
      </WalletProvider>,
    );
    expect(screen.getByText(/Connect your wallet to see or open your Pay Account/)).toBeTruthy();
  });
});

describe("treasury view", () => {
  it("asks for a wallet", () => {
    render(
      <WalletProvider>
        <TreasuryView />
      </WalletProvider>,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Treasury");
    expect(screen.getByText(/Connect your wallet to see or create your treasury/)).toBeTruthy();
  });
});
