import type { Cip30WalletApi } from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

import { type LiveUtxoDeps, liveUtxos, withLiveUtxos } from "./live-utxos";

// Coins are written "ref@address" here; the real parse reads CBOR.
const deps = (chain: Record<string, string[]>, fail = false): LiveUtxoDeps => ({
  parse: (c) => {
    const [ref, address] = c.split("@");
    return { ref, address };
  },
  fetchAt: async (address) => {
    if (fail) throw new Error("provider down");
    return new Map((chain[address] ?? []).map((ref) => [ref, `${ref}@${address}`]));
  },
});

describe("liveUtxos", () => {
  it("drops a coin the wallet offers but the chain has spent", async () => {
    const out = await liveUtxos(["a#0@w", "b#1@w"], ["w"], deps({ w: ["b#1"] }));
    expect(out).toEqual(["b#1@w"]);
  });

  it("uses the chain's coins when the wallet offers only spent ones", async () => {
    const out = await liveUtxos(["a#0@w"], ["w"], deps({ w: ["c#1", "d#0"] }));
    expect(out).toEqual(["c#1@w", "d#0@w"]);
  });

  it("reads the change address even when the wallet offers nothing", async () => {
    expect(await liveUtxos([], ["w"], deps({ w: ["c#1"] }))).toEqual(["c#1@w"]);
  });

  it("keeps the wallet's list when the chain cannot be read", async () => {
    expect(await liveUtxos(["a#0@w"], ["w"], deps({}, true))).toEqual(["a#0@w"]);
  });
});

describe("withLiveUtxos", () => {
  const api = (utxos: string[], collateral?: string[]) =>
    ({
      getUtxos: vi.fn(async () => utxos),
      getNetworkId: vi.fn(async () => 0),
      ...(collateral && { experimental: { getCollateral: vi.fn(async () => collateral) } }),
    }) as unknown as Cip30WalletApi;

  it("filters getUtxos and passes other calls through", async () => {
    const wrapped = withLiveUtxos(api(["a#0@w", "b#1@w"]), "w", deps({ w: ["b#1"] }));
    expect(await wrapped.getUtxos()).toEqual(["b#1@w"]);
    expect(await wrapped.getNetworkId()).toBe(0);
  });

  it("answers collateral with live coins when the wallet's choice is spent", async () => {
    const wrapped = withLiveUtxos(api(["a#0@w"], ["a#0@w"]), "w", deps({ w: ["c#1"] }));
    const getCollateral = (wrapped as unknown as { getCollateral: () => Promise<string[]> }).getCollateral;
    expect(await getCollateral()).toEqual(["c#1@w"]);
  });

  it("keeps the wallet's collateral when it is live", async () => {
    const wrapped = withLiveUtxos(api(["a#0@w", "c#1@w"], ["c#1@w"]), "w", deps({ w: ["a#0", "c#1"] }));
    const getCollateral = (wrapped as unknown as { getCollateral: () => Promise<string[]> }).getCollateral;
    expect(await getCollateral()).toEqual(["c#1@w"]);
  });
});
