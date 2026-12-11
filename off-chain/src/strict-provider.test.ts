import { describe, expect, it } from "vitest";

import { ProviderReadError, strictUtxoReads } from "./strict-provider.js";

const utxo = (txHash: string, unit = "lovelace") => ({
  input: { txHash, outputIndex: 0 },
  output: { address: "addr", amount: [{ unit, quantity: "1" }] },
});

function fake(answers: Array<{ status: number; data: unknown } | Error>) {
  const calls: string[] = [];
  const next = async (url: string) => {
    calls.push(url);
    const a = answers.shift();
    if (a === undefined) throw new Error("no more answers");
    if (a instanceof Error) throw a;
    return a;
  };
  const provider = {
    _axiosInstance: { get: next, post: (url: string) => next(url) },
    toUTxO: (u: { tx_hash?: string; h?: string; unit?: string }, txHash: string) => utxo(u.tx_hash ?? u.h ?? txHash, u.unit),
    fetchAddressUTxOs: async () => [] as unknown[],
  };
  return { provider, calls };
}

describe("strictUtxoReads, Blockfrost", () => {
  it("pages until an empty page", async () => {
    const { provider, calls } = fake([
      { status: 200, data: [{ tx_hash: "a" }, { tx_hash: "b" }] },
      { status: 200, data: [{ tx_hash: "c" }] },
      { status: 200, data: [] },
    ]);
    const out = await strictUtxoReads(provider, "blockfrost").fetchAddressUTxOs("addr1");
    expect(out.map((u) => (u as ReturnType<typeof utxo>).input.txHash)).toEqual(["a", "b", "c"]);
    expect(calls).toEqual(["addresses/addr1/utxos?page=1", "addresses/addr1/utxos?page=2", "addresses/addr1/utxos?page=3"]);
  });

  it("reads an unseen address (404) as empty", async () => {
    const { provider } = fake([{ status: 404, data: { message: "not found" } }]);
    expect(await strictUtxoReads(provider, "blockfrost").fetchAddressUTxOs("addr1")).toEqual([]);
  });

  it("throws on a server error instead of answering empty", async () => {
    const { provider } = fake([{ status: 502, data: { error: "bad gateway" } }]);
    await expect(strictUtxoReads(provider, "blockfrost").fetchAddressUTxOs("addr1")).rejects.toBeInstanceOf(
      ProviderReadError,
    );
  });

  it("throws when the request fails", async () => {
    const { provider } = fake([new Error("connect ETIMEDOUT")]);
    await expect(strictUtxoReads(provider, "blockfrost").fetchAddressUTxOs("addr1")).rejects.toThrow(/ETIMEDOUT/);
  });
});

describe("strictUtxoReads, Koios", () => {
  it("reads utxo_set and filters by asset", async () => {
    const { provider, calls } = fake([
      { status: 200, data: [{ utxo_set: [{ h: "a", unit: "tok" }, { h: "b" }] }] },
    ]);
    const out = await strictUtxoReads(provider, "koios").fetchAddressUTxOs("addr1", "tok");
    expect(out.map((u) => (u as ReturnType<typeof utxo>).input.txHash)).toEqual(["a"]);
    expect(calls).toEqual(["address_info"]);
  });

  it("reads an address with no entry as empty", async () => {
    const { provider } = fake([{ status: 200, data: [] }]);
    expect(await strictUtxoReads(provider, "koios").fetchAddressUTxOs("addr1")).toEqual([]);
  });

  it("throws on a rate limit instead of answering empty", async () => {
    const { provider } = fake([{ status: 429, data: "Too Many Requests" }]);
    await expect(strictUtxoReads(provider, "koios").fetchAddressUTxOs("addr1")).rejects.toThrow(/429/);
  });
});
