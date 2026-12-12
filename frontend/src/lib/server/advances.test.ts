// @vitest-environment node
import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type Actor, applyAction, checkOffer, createRequest, publicAdvance, resolveOnChain } from "./advances";
import { LIMITS, RequestError, type StoreData } from "./store";

const ACCOUNT = "ab".repeat(28);
// Key hashes of the account's owner (the worker), the lender and someone else.
const WORKER = "01".repeat(28);
const LENDER_KEY = "02".repeat(28);
const STRANGER = "03".repeat(28);
const LENDER = serializeAddressObj(pubKeyAddress(LENDER_KEY), 0);
const SCRIPT_LENDER = "addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq";
const as = (signer: string): Actor => ({ signer, owner: WORKER });
const TX = { kind: "BuiltTx", version: 1, txHash: "cd".repeat(32), built: {} };

const empty = (): StoreData => ({ version: 1, accounts: [], advances: [] });

function refused(run: () => unknown): RequestError {
  try {
    run();
  } catch (error) {
    if (error instanceof RequestError) return error;
    throw error;
  }
  throw new Error("expected a RequestError");
}

describe("advance hand-off", () => {
  it("goes requested -> offered -> completed", () => {
    const data = empty();
    const a = createRequest(data, ACCOUNT, "100", 1);
    expect(a.status).toBe("requested");

    applyAction(data, a.id, { action: "offer", tx: TX, lenderAddress: LENDER, debt: "102" }, 2, as(LENDER_KEY));
    expect(a.status).toBe("offered");
    expect(a.offer).toEqual({ lenderAddress: LENDER, txHash: TX.txHash, debt: "102", offeredAt: 2 });
    expect(publicAdvance(a)).not.toHaveProperty("offerTx");

    applyAction(data, a.id, { action: "complete", txHash: TX.txHash }, 3, as(WORKER));
    expect(a.status).toBe("completed");
    expect(a.txHash).toBe(TX.txHash);
    expect(a.offerTx).toBeUndefined();
  });

  it("allows one open request per account", () => {
    const data = empty();
    createRequest(data, ACCOUNT, "100", 1);
    expect(refused(() => createRequest(data, ACCOUNT, "50", 2)).status).toBe(409);
  });

  it("refuses a completion with another transaction, and a debt below the principal", () => {
    const data = empty();
    const a = createRequest(data, ACCOUNT, "100", 1);
    const offer = { action: "offer", tx: TX, lenderAddress: LENDER };
    expect(refused(() => applyAction(data, a.id, { ...offer, debt: "99" }, 2, as(LENDER_KEY))).status).toBe(400);
    applyAction(data, a.id, { ...offer, debt: "102" }, 2, as(LENDER_KEY));
    const other = { action: "complete", txHash: "ef".repeat(32) };
    expect(refused(() => applyAction(data, a.id, other, 3, as(WORKER))).status).toBe(400);
  });

  it("withdraws an offer back to requested, and cancels", () => {
    const data = empty();
    const a = createRequest(data, ACCOUNT, "100", 1);
    const offer = { action: "offer", tx: TX, lenderAddress: LENDER, debt: "102" };
    applyAction(data, a.id, offer, 2, as(LENDER_KEY));
    applyAction(data, a.id, { action: "withdraw" }, 3, as(LENDER_KEY));
    expect(a.status).toBe("requested");
    expect(a.offer).toBeUndefined();
    applyAction(data, a.id, { action: "cancel" }, 4, as(WORKER));
    expect(a.status).toBe("cancelled");
    expect(refused(() => applyAction(data, a.id, offer, 5, as(LENDER_KEY))).status).toBe(409);
  });

  it("refuses unknown actions and ids", () => {
    const data = empty();
    const a = createRequest(data, ACCOUNT, "100", 1);
    expect(refused(() => applyAction(data, a.id, { action: "delete" }, 2, as(WORKER))).status).toBe(400);
    expect(refused(() => applyAction(data, "nope", { action: "cancel" }, 2, as(WORKER))).status).toBe(404);
  });
});

describe("who may move an advance", () => {
  const offer = { action: "offer", tx: TX, lenderAddress: LENDER, debt: "102" };
  const offered = () => {
    const data = empty();
    const a = createRequest(data, ACCOUNT, "100", 1);
    applyAction(data, a.id, offer, 2, as(LENDER_KEY));
    return { data, a };
  };

  it("takes an offer only from the key of its lenderAddress", () => {
    const data = empty();
    const a = createRequest(data, ACCOUNT, "100", 1);
    expect(refused(() => applyAction(data, a.id, offer, 2, as(STRANGER))).status).toBe(403);
    expect(refused(() => applyAction(data, a.id, { ...offer, lenderAddress: SCRIPT_LENDER }, 2, as(LENDER_KEY))).status).toBe(403);
    expect(a.status).toBe("requested");
  });

  it("lets only the offer's lender withdraw it", () => {
    const { data, a } = offered();
    expect(refused(() => applyAction(data, a.id, { action: "withdraw" }, 3, as(WORKER))).status).toBe(403);
    expect(refused(() => applyAction(data, a.id, { action: "withdraw" }, 3, as(STRANGER))).status).toBe(403);
    expect(a.status).toBe("offered");
  });

  it("lets only the worker cancel", () => {
    const { data, a } = offered();
    expect(refused(() => applyAction(data, a.id, { action: "cancel" }, 3, as(LENDER_KEY))).status).toBe(403);
    expect(a.status).toBe("offered");
  });

  it("lets the worker or the lender mark it completed, no one else", () => {
    const complete = { action: "complete", txHash: TX.txHash };
    const first = offered();
    expect(refused(() => applyAction(first.data, first.a.id, complete, 3, as(STRANGER))).status).toBe(403);
    applyAction(first.data, first.a.id, complete, 3, as(LENDER_KEY));
    expect(first.a.status).toBe("completed");
    const second = offered();
    applyAction(second.data, second.a.id, complete, 3, as(WORKER));
    expect(second.a.status).toBe("completed");
  });
});

describe("per-party caps", () => {
  it("keeps an account's history bounded, dropping its oldest cancelled requests", () => {
    const data = empty();
    for (let i = 0; i < LIMITS.advancesPerAccount; i++) {
      const a = createRequest(data, ACCOUNT, "100", i);
      applyAction(data, a.id, { action: "cancel" }, i, as(WORKER));
    }
    const first = data.advances[0]!.id;
    createRequest(data, ACCOUNT, "100", 1_000);
    expect(data.advances).toHaveLength(LIMITS.advancesPerAccount);
    expect(data.advances.some((a) => a.id === first)).toBe(false);
  });

  it("limits the open offers of one lender", () => {
    const data = empty();
    const offer = { action: "offer", tx: TX, lenderAddress: LENDER, debt: "102" };
    for (let i = 0; i < LIMITS.offersPerLender; i++) {
      const a = createRequest(data, `${i}`.padStart(56, "0"), "100", 1);
      applyAction(data, a.id, offer, 2, as(LENDER_KEY));
    }
    const next = createRequest(data, "ff".repeat(28), "100", 1);
    expect(refused(() => applyAction(data, next.id, offer, 2, as(LENDER_KEY))).status).toBe(429);
  });
});

describe("reading an offer's inputs from the chain", () => {
  const saved = { ...process.env };
  const config = {
    CARDANO_NETWORK: "preprod",
    ADELANTO_SETTINGS_SEED_TX: "00".repeat(32),
    ADELANTO_SETTINGS_SEED_INDEX: "0",
    ADELANTO_SETTINGS_AUTH_KEY_HASH: "00".repeat(28),
    ADELANTO_TUSD_UNIT: `${"07".repeat(28)}74555344`,
  };
  const HASH = "aa".repeat(32);
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
  });

  it("reads Koios utxo_info, keeping only the outputs asked for", async () => {
    Object.assign(process.env, config, { BLOCKFROST_PROJECT_ID: "", KOIOS_URL: "https://koios.example/api/v1" });
    const fetch = vi.fn(async () =>
      Response.json([
        { tx_hash: HASH, tx_index: 1, address: LENDER, value: "5000000", asset_list: [{ policy_id: "07".repeat(28), asset_name: "74555344", quantity: "9" }] },
        { tx_hash: HASH, tx_index: 7, address: LENDER, value: "1", asset_list: null },
      ]),
    );
    vi.stubGlobal("fetch", fetch);
    const found = await resolveOnChain([{ txHash: HASH, outputIndex: 1 }]);
    expect(found).toEqual([
      {
        input: { txHash: HASH, outputIndex: 1 },
        output: {
          address: LENDER,
          amount: [
            { unit: "lovelace", quantity: "5000000" },
            { unit: `${"07".repeat(28)}74555344`, quantity: "9" },
          ],
        },
      },
    ]);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://koios.example/api/v1/utxo_info");
    expect(JSON.parse(String(init.body))).toEqual({ _utxo_refs: [`${HASH}#1`], _extended: true });
  });

  it("reads Blockfrost outputs per transaction, leaving out an unknown one", async () => {
    Object.assign(process.env, config, { BLOCKFROST_PROJECT_ID: "preprodKey", BLOCKFROST_URL: "" });
    const other = "bb".repeat(32);
    const fetch = vi.fn(async (url: string) =>
      url.includes(other)
        ? new Response("not found", { status: 404 })
        : Response.json({ outputs: [{ address: LENDER, output_index: 0, amount: [{ unit: "lovelace", quantity: "3" }] }] }),
    );
    vi.stubGlobal("fetch", fetch);
    const found = await resolveOnChain([
      { txHash: HASH, outputIndex: 0 },
      { txHash: other, outputIndex: 0 },
    ]);
    expect(found).toEqual([
      { input: { txHash: HASH, outputIndex: 0 }, output: { address: LENDER, amount: [{ unit: "lovelace", quantity: "3" }] } },
    ]);
    expect(fetch.mock.calls[0]![0]).toBe(`https://cardano-preprod.blockfrost.io/api/v0/txs/${HASH}/utxos`);
  });

  it("throws when the provider fails, so the offer is not judged on a partial read", async () => {
    Object.assign(process.env, config, { BLOCKFROST_PROJECT_ID: "" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("busy", { status: 502 })));
    await expect(resolveOnChain([{ txHash: HASH, outputIndex: 0 }])).rejects.toThrow(/answered 502/);
  });

  it("answers 400 for junk before reading the chain", async () => {
    Object.assign(process.env, config);
    const resolve = vi.fn(async () => []);
    const advance = { id: "x", accountId: ACCOUNT, principal: "100", status: "requested" as const, createdAt: 0, updatedAt: 0 };
    const account = {
      id: ACCOUNT,
      label: "Test",
      createdAt: 0,
      params: {
        owner: WORKER,
        seed: { txHash: "00".repeat(32), outputIndex: 0 },
        settingsPolicyId: "00".repeat(28),
        settingsTokenName: "",
        vestingHash: "00".repeat(28),
      },
    };
    const error = await checkOffer(advance, account as never, { tx: TX, lenderAddress: LENDER, debt: "102" }, resolve).catch((e) => e);
    expect(error).toBeInstanceOf(RequestError);
    expect(error.status).toBe(400);
    expect(resolve).not.toHaveBeenCalled();
  });
});
