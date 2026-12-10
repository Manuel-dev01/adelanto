import type { AdvanceRecord, OfferTx } from "../types";
import { checkAmount, checkOfferTx, isAddress, isHex } from "../validate";
import { type Advance, LIMITS, newId, RequestError, type StoreData } from "./store";

// Advance requests and their hand-off (an OpenAdvance needs the worker's and
// the lender's signatures, from two wallets):
//
//   requested --offer--> offered --complete--> completed
//       ^                   |
//       +----withdraw-------+          requested|offered --cancel--> cancelled
//
// The worker requests; a lender builds the transaction as payer, signs it and
// stores it as the offer; the worker restores it, checks it, signs and
// submits. Pure transitions on the store's data.

const OPEN: ReadonlySet<AdvanceRecord["status"]> = new Set(["requested", "offered"]);

/** The record as listed: without the offer's transaction. */
export function publicAdvance(advance: Advance): AdvanceRecord {
  const { offerTx: _omitted, ...rest } = advance;
  return rest;
}

export function createRequest(data: StoreData, accountId: string, principal: unknown, now: number): Advance {
  const amount = checkAmount(principal, "principal");
  if (!amount.ok) throw new RequestError(amount.error);
  if (data.advances.some((a) => a.accountId === accountId && OPEN.has(a.status))) {
    throw new RequestError("This account already has an open advance request", 409);
  }
  if (data.advances.length >= LIMITS.advances) throw new RequestError("The registry is full", 507);
  const advance: Advance = {
    id: newId(),
    accountId,
    principal: amount.value.toString(),
    status: "requested",
    createdAt: now,
    updatedAt: now,
  };
  data.advances.push(advance);
  return advance;
}

export type AdvanceAction =
  | { action: "offer"; tx: unknown; lenderAddress: unknown; debt: unknown }
  | { action: "withdraw" }
  | { action: "complete"; txHash: unknown }
  | { action: "cancel" };

function requireStatus(advance: Advance, ...statuses: AdvanceRecord["status"][]) {
  if (!statuses.includes(advance.status)) {
    throw new RequestError(`This advance is ${advance.status}`, 409);
  }
}

export function applyAction(data: StoreData, id: string, body: unknown, now: number): Advance {
  const advance = data.advances.find((a) => a.id === id);
  if (advance === undefined) throw new RequestError("No such advance", 404);
  const input = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  switch (input.action) {
    case "offer": {
      requireStatus(advance, "requested");
      const tx = checkOfferTx(input.tx);
      if (!tx.ok) throw new RequestError(tx.error);
      if (!isAddress(input.lenderAddress)) throw new RequestError("lenderAddress must be a bech32 address");
      const debt = checkAmount(input.debt, "debt");
      if (!debt.ok) throw new RequestError(debt.error);
      if (debt.value < BigInt(advance.principal)) throw new RequestError("debt must be at least the principal");
      advance.status = "offered";
      advance.offer = {
        lenderAddress: input.lenderAddress,
        txHash: tx.value.txHash,
        debt: debt.value.toString(),
        offeredAt: now,
      };
      advance.offerTx = tx.value as OfferTx;
      break;
    }
    case "withdraw":
      requireStatus(advance, "offered");
      advance.status = "requested";
      delete advance.offer;
      delete advance.offerTx;
      break;
    case "complete":
      requireStatus(advance, "offered");
      if (!isHex(input.txHash, 32) || input.txHash !== advance.offer?.txHash) {
        throw new RequestError("txHash must be the hash of the offered transaction");
      }
      advance.status = "completed";
      advance.txHash = input.txHash;
      delete advance.offerTx;
      break;
    case "cancel":
      requireStatus(advance, "requested", "offered");
      advance.status = "cancelled";
      delete advance.offerTx;
      break;
    default:
      throw new RequestError('action must be "offer", "withdraw", "complete" or "cancel"');
  }
  advance.updatedAt = now;
  return advance;
}
