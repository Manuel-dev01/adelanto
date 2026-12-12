import { accountScripts, type AccountParams, OfferError, verifyOffer } from "adelanto-off-chain";

import type { AccountRecord, AdvanceRecord, OfferTx } from "../types";
import { checkAmount, checkOfferTx, isAddress, isHex } from "../validate";
import { publicConfig } from "./config";
import { paymentKeyHash, requireSigner } from "./signed";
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
//
// Each move is signed (see signed.ts) by the party it belongs to: the worker
// (the account's owner) requests, cancels and completes; the lender offers
// (with the key of lenderAddress) and withdraws their own offer. A lender may
// also mark their offer completed: both signed the transaction, and the
// worker's browser may not have recorded it.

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
  // Each account keeps a bounded history: the oldest cancelled requests make
  // room, and an account full of other records cannot ask again.
  const mine = data.advances.filter((a) => a.accountId === accountId);
  if (mine.length >= LIMITS.advancesPerAccount) {
    const oldest = mine.filter((a) => a.status === "cancelled").sort((a, b) => a.updatedAt - b.updatedAt)[0];
    if (oldest === undefined) {
      throw new RequestError("This account has too many advance records; ask the app's operator", 429);
    }
    data.advances.splice(data.advances.indexOf(oldest), 1);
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

/** Who moves an advance: the request's signer, and the owner of the advance's account. */
export type Actor = { signer: string; owner: string };

export function applyAction(data: StoreData, id: string, body: unknown, now: number, actor: Actor): Advance {
  const advance = data.advances.find((a) => a.id === id);
  if (advance === undefined) throw new RequestError("No such advance", 404);
  const input = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const lender = advance.offer ? paymentKeyHash(advance.offer.lenderAddress) : "";
  switch (input.action) {
    case "offer": {
      requireStatus(advance, "requested");
      const tx = checkOfferTx(input.tx);
      if (!tx.ok) throw new RequestError(tx.error);
      if (!isAddress(input.lenderAddress)) throw new RequestError("lenderAddress must be a bech32 address");
      requireSigner(
        actor.signer,
        [paymentKeyHash(input.lenderAddress)],
        "An offer must be signed by the wallet that pays it (the key of lenderAddress)",
      );
      const debt = checkAmount(input.debt, "debt");
      if (!debt.ok) throw new RequestError(debt.error);
      if (debt.value < BigInt(advance.principal)) throw new RequestError("debt must be at least the principal");
      const lenderKey = paymentKeyHash(input.lenderAddress);
      const open = data.advances.filter(
        (a) => a.status === "offered" && a.offer !== undefined && paymentKeyHash(a.offer.lenderAddress) === lenderKey,
      );
      if (open.length >= LIMITS.offersPerLender) {
        throw new RequestError(`A lender can have at most ${LIMITS.offersPerLender} open offers`, 429);
      }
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
      requireSigner(actor.signer, [lender], "Only the lender who made this offer can withdraw it");
      advance.status = "requested";
      delete advance.offer;
      delete advance.offerTx;
      break;
    case "complete":
      requireStatus(advance, "offered");
      requireSigner(actor.signer, [actor.owner, lender], "Only the worker or this offer's lender can mark it completed");
      if (!isHex(input.txHash, 32) || input.txHash !== advance.offer?.txHash) {
        throw new RequestError("txHash must be the hash of the offered transaction");
      }
      advance.status = "completed";
      advance.txHash = input.txHash;
      delete advance.offerTx;
      break;
    case "cancel":
      requireStatus(advance, "requested", "offered");
      requireSigner(actor.signer, [actor.owner], "Only the worker who asked for this advance can cancel it");
      advance.status = "cancelled";
      delete advance.offerTx;
      break;
    default:
      throw new RequestError('action must be "offer", "withdraw", "complete" or "cancel"');
  }
  advance.updatedAt = now;
  return advance;
}

/**
 * Largest offer JSON taken: a real OpenAdvance (the account script, Settings
 * and a few streams as reference inputs) is a few tens of kilobytes.
 */
export const MAX_OFFER_JSON = 200_000;

/**
 * Check an offer's transaction before it is stored, without the chain: it
 * must read back as a transaction signed by the key of `lenderAddress`, keep
 * this account's state with a lien for `debt` to that lender in tUSD, and pay
 * the worker the request's principal (see adelanto-off-chain's verifyOffer).
 * Anything else answers 400. Run before `applyAction`, which checks the rest.
 */
export async function checkOffer(advance: AdvanceRecord, account: AccountRecord, body: unknown): Promise<void> {
  const input = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (JSON.stringify(input.tx ?? null).length > MAX_OFFER_JSON) throw new RequestError("tx is too large");
  if (!isAddress(input.lenderAddress)) throw new RequestError("lenderAddress must be a bech32 address");
  const debt = checkAmount(input.debt, "debt");
  if (!debt.ok) throw new RequestError(debt.error);
  const config = publicConfig();
  try {
    await verifyOffer({
      json: input.tx,
      network: config.network,
      account: accountScripts(account.params as AccountParams, config.networkId),
      ownerKey: account.params.owner,
      principal: BigInt(advance.principal),
      debt: debt.value,
      lenderAddress: input.lenderAddress,
      asset: { policyId: config.tusdUnit.slice(0, 56), assetName: config.tusdUnit.slice(56) },
    });
  } catch (error) {
    if (error instanceof OfferError) throw new RequestError(error.message);
    throw new RequestError("The offer is not a transaction this app can read");
  }
}
