import { describe, expect, it } from "vitest";

import { applyAction, createRequest, publicAdvance } from "./advances";
import { RequestError, type StoreData } from "./store";

const ACCOUNT = "ab".repeat(28);
const LENDER = "addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq";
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

    applyAction(data, a.id, { action: "offer", tx: TX, lenderAddress: LENDER, debt: "102" }, 2);
    expect(a.status).toBe("offered");
    expect(a.offer).toEqual({ lenderAddress: LENDER, txHash: TX.txHash, debt: "102", offeredAt: 2 });
    expect(publicAdvance(a)).not.toHaveProperty("offerTx");

    applyAction(data, a.id, { action: "complete", txHash: TX.txHash }, 3);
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
    expect(refused(() => applyAction(data, a.id, { action: "offer", tx: TX, lenderAddress: LENDER, debt: "99" }, 2)).status).toBe(400);
    applyAction(data, a.id, { action: "offer", tx: TX, lenderAddress: LENDER, debt: "102" }, 2);
    expect(refused(() => applyAction(data, a.id, { action: "complete", txHash: "ef".repeat(32) }, 3)).status).toBe(400);
  });

  it("withdraws an offer back to requested, and cancels", () => {
    const data = empty();
    const a = createRequest(data, ACCOUNT, "100", 1);
    applyAction(data, a.id, { action: "offer", tx: TX, lenderAddress: LENDER, debt: "102" }, 2);
    applyAction(data, a.id, { action: "withdraw" }, 3);
    expect(a.status).toBe("requested");
    expect(a.offer).toBeUndefined();
    applyAction(data, a.id, { action: "cancel" }, 4);
    expect(a.status).toBe("cancelled");
    expect(refused(() => applyAction(data, a.id, { action: "offer", tx: TX, lenderAddress: LENDER, debt: "102" }, 5)).status).toBe(409);
  });

  it("refuses unknown actions and ids", () => {
    const data = empty();
    const a = createRequest(data, ACCOUNT, "100", 1);
    expect(refused(() => applyAction(data, a.id, { action: "delete" }, 2)).status).toBe(400);
    expect(refused(() => applyAction(data, "nope", { action: "cancel" }, 2)).status).toBe(404);
  });
});
