import { maxPrincipal } from "adelanto-off-chain";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FUNDING_WINDOW_MS, fundableLimit, type LimitMath, offerOutOfDate, resolverFrom, spentInputError } from "./advance";
import { sendWithRetry } from "./api";
import { type AccountView, chainTimeAt } from "./chain";
import { txBusy, waitForTx } from "./hooks";

const params = { maxAdvanceBps: 5_000, feeBps: 200, streamPolicyId: "aa", streamAssetName: "bb" };

describe("fundableLimit", () => {
  // One stream of 1000 over an hour: what is still to vest at `now`.
  const HOUR = 3_600_000;
  const collateralOf = vi.fn((_s: unknown, _o: string, _p: string, _a: string, now: number) =>
    BigInt(Math.max(0, Math.ceil(1000 * (1 - Math.min(1, now / HOUR))))),
  );
  const math: LimitMath = { collateralOf, maxPrincipal };

  it("caps a request at the limit a funding window ahead, below the limit now", () => {
    const tenMinutes = 10 * 60_000;
    const now = maxPrincipal(collateralOf([], "", "", "", tenMinutes), params);
    const fundable = fundableLimit(math, [], "owner", params, tenMinutes);
    expect(collateralOf).toHaveBeenLastCalledWith([], "owner", "aa", "bb", tenMinutes + FUNDING_WINDOW_MS);
    // 15 minutes ahead (25 minutes in), 1000 × 35/60 is still to vest.
    expect(FUNDING_WINDOW_MS).toBe(15 * 60_000);
    expect(fundable).toBe(maxPrincipal(584n, params));
    expect(fundable).toBeLessThan(now);
    // The demo case that went stale: Max at 10 minutes was refused 20 seconds later.
    expect(fundable).toBeLessThanOrEqual(maxPrincipal(collateralOf([], "", "", "", tenMinutes + 20_000), params));
  });

  it("is zero when the streams end within the window", () => {
    expect(fundableLimit(math, [], "owner", params, HOUR - 60_000)).toBe(0n);
  });
});

describe("offerOutOfDate", () => {
  const vesting = "addr_test1vesting";
  const stateAddress = "addr_test1state";
  const utxo = (txHash: string, outputIndex: number, address: string) => ({
    input: { txHash, outputIndex },
    output: { address, amount: [] },
  });
  const view = (state: string, streams: string[]) =>
    ({
      stateAddress,
      stateUtxo: utxo(state, 0, stateAddress),
      streams: streams.map((h) => ({ utxo: utxo(h, 0, vesting), datum: {} })),
    }) as unknown as Pick<AccountView, "stateAddress" | "stateUtxo" | "streams">;
  const offer = {
    inputs: [
      { txHash: "s1", outputIndex: 0, address: stateAddress },
      { txHash: "lender", outputIndex: 1, address: "addr_test1lender" },
    ],
    referenceInputs: [
      { txHash: "settings", outputIndex: 0, address: "addr_test1settings" },
      { txHash: "v1", outputIndex: 0, address: vesting },
    ],
  };

  it("accepts an offer built on the account as it is", () => {
    expect(offerOutOfDate(offer, view("s1", ["v1"]), vesting)).toBeNull();
  });

  it("accepts an offer when a new stream arrived since", () => {
    expect(offerOutOfDate(offer, view("s1", ["v1", "v2"]), vesting)).toBeNull();
  });

  it("refuses an offer whose state input was spent (a withdrawal)", () => {
    expect(offerOutOfDate(offer, view("s2", ["v1"]), vesting)).toMatch(/Pay Account changed/);
  });

  it("refuses an offer that reads a stream no longer there", () => {
    expect(offerOutOfDate(offer, view("s1", ["v3"]), vesting)).toMatch(/pay streams changed/);
  });

  it("knows a submit error about a spent input", () => {
    expect(spentInputError("SUBMIT_FAILED: BadInputsUTxO")).toBe(true);
    expect(spentInputError("Failed to fetch")).toBe(false);
  });
});

describe("chain time for a withdrawal preview", () => {
  it("moves the view's block time on with the local clock, never past it", () => {
    const view = { now: 1_000_000, readAt: 1_015_000 };
    expect(chainTimeAt(view, 1_020_000)).toBe(1_005_000);
    expect(chainTimeAt({ now: 2_000_000, readAt: 1_000_000 }, 1_000_500)).toBe(1_000_500);
  });
});

describe("following a transaction", () => {
  const url = "https://explorer/tx";

  it("stays busy from building until confirmed and the page has reloaded", () => {
    expect(txBusy({ phase: "working", label: "Withdraw" }, false)).toBe(true);
    expect(txBusy({ phase: "submitted", label: "Withdraw", txHash: "ab", url }, false)).toBe(true);
    expect(txBusy({ phase: "confirmed", label: "Withdraw", txHash: "ab", url }, true)).toBe(true);
    expect(txBusy({ phase: "confirmed", label: "Withdraw", txHash: "ab", url }, false)).toBe(false);
    expect(txBusy({ phase: "unseen", label: "Withdraw", txHash: "ab", url }, false)).toBe(false);
    expect(txBusy({ phase: "error", label: "Withdraw", message: "x" }, false)).toBe(false);
  });

  it("gives up after its deadline, and stops at the first sighting", async () => {
    const never = vi.fn(async () => {
      throw new Error("not found");
    });
    expect(await waitForTx(never, "ab", { pollMs: 5, giveUpMs: 30 })).toBe(false);
    expect(never).toHaveBeenCalled();
    let looks = 0;
    const second = vi.fn(async () => {
      if (++looks < 2) throw new Error("not yet");
      return {};
    });
    expect(await waitForTx(second, "ab", { pollMs: 1, giveUpMs: 5_000 })).toBe(true);
    expect(second).toHaveBeenCalledTimes(2);
  });
});

describe("sendWithRetry", () => {
  afterEach(() => vi.unstubAllGlobals());
  const change = { action: "complete", path: "/api/advances/x", body: {}, read: (a: unknown) => a, auth: {} as never };

  it("sends again after a network failure", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expect(await sendWithRetry(change, [0, 0])).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not send again after a refusal", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "This advance is requested" }), { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    await expect(sendWithRetry(change, [0, 0])).rejects.toThrow(/This advance is requested/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("resolverFrom", () => {
  const out = (txHash: string, outputIndex: number) => ({
    input: { txHash, outputIndex },
    output: { address: "addr_test1x", amount: [{ unit: "lovelace", quantity: "1" }] },
  });

  it("reads each reference, keeping only the output asked for", async () => {
    // A provider may answer every output of the transaction.
    const fetchUTxOs = vi.fn(async (txHash: string) => [out(txHash, 0), out(txHash, 1)]);
    const resolve = resolverFrom({ fetchUTxOs });
    expect(await resolve([{ txHash: "aa", outputIndex: 1 }])).toEqual([out("aa", 1)]);
    expect(fetchUTxOs).toHaveBeenCalledWith("aa", 1);
  });

  it("leaves out what the chain does not have, and throws on a failed read", async () => {
    expect(await resolverFrom({ fetchUTxOs: async () => [] })([{ txHash: "aa", outputIndex: 0 }])).toEqual([]);
    const down = resolverFrom({
      fetchUTxOs: async () => {
        throw new Error("502");
      },
    });
    await expect(down([{ txHash: "aa", outputIndex: 0 }])).rejects.toThrow(/502/);
  });
});
