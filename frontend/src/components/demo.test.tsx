import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The /try guide, offline and without a wallet: it lists every step with a
// way to it, and offers the demo wallet only when the server has one.

vi.mock("next/navigation", () => ({ usePathname: () => "/try" }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function serve(demo: boolean | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (demo === null || !String(url).endsWith("/api/config")) throw new TypeError("network unavailable in tests");
      return new Response(JSON.stringify({ network: "preprod", networkId: 0, demo }), { status: 200 });
    }),
  );
}

// Loaded afresh each time: the app keeps the configuration it read once.
async function guide() {
  vi.resetModules();
  const { WalletProvider } = await import("@/lib/wallet");
  const { TryGuide } = await import("./demo");
  return render(
    <WalletProvider>
      <TryGuide />
    </WalletProvider>,
  );
}

describe("Try it with one wallet", () => {
  it("lists the eight steps, each with a way to the right page", async () => {
    serve(null);
    await guide();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Try Adelanto with one wallet");
    const steps = screen.getAllByRole("listitem");
    expect(steps.length).toBe(8);
    expect(steps[0]!.textContent).toMatch(/Lace/);
    expect(steps[0]!.textContent).toMatch(/Preprod/);
    expect(steps[2]!.textContent).toMatch(/Collateral/);
    expect(screen.getAllByRole("link", { name: /Worker page/ }).every((l) => l.getAttribute("href") === "/worker")).toBe(
      true,
    );
    expect(screen.getAllByRole("link", { name: /Worker page/ }).length).toBe(5);
  });

  it("says so when the server has no demo wallet", async () => {
    serve(false);
    await guide();
    expect(await screen.findByText(/has no demo wallet, so the test-money/)).toBeTruthy();
  });

  it("offers the demo wallet's test money, pay stream and lender when the server has one", async () => {
    serve(true);
    await guide();
    expect(await screen.findByText(/ask the demo wallet for 1,000 tUSD and 25 tADA/)).toBeTruthy();
    const steps = screen.getAllByRole("listitem");
    expect(steps[4]!.textContent).toMatch(/press Start a demo pay stream/);
    expect(steps[6]!.textContent).toMatch(/press Ask the demo lender/);
    expect(screen.queryByText(/has no demo wallet/)).toBeNull();
  });
});
