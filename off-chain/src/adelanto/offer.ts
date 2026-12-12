import { type BuiltTxJSON, cst, deserializeAddress, deserializeDatum, type NetworkInput, signedKeyHashes, TxBuilder } from "@meshsdk/core";

import { decodeAccountState } from "./data.js";
import { unitOf } from "./parts.js";
import type { AccountScripts } from "./scripts.js";

// A check of an advance offer that a server can make without the chain: the
// lender's transaction, as `built.toJSON()` wrote it, must read back, carry
// the lender's signature, and do what the request asks of this account. It
// does not prove the inputs are unspent or the fee matches Settings: the
// worker's own review and pay_account decide that. It keeps junk out.

export type OfferExpectation = {
  /** The offer, as the lender posted it. */
  json: unknown;
  /** The network the app runs on. */
  network: NetworkInput;
  /** The account the advance is for. */
  account: AccountScripts;
  /** The account owner's key (its parameters' `owner`). */
  ownerKey: string;
  principal: bigint;
  debt: bigint;
  /** Where the lien repays the lender (bech32); its payment key must have signed. */
  lenderAddress: string;
  /** The stream asset: the lien's asset and the principal's. */
  asset: { policyId: string; assetName: string };
};

export class OfferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfferError";
  }
}

type Output = { address: string; coin: bigint; assets: Map<string, bigint>; inlineDatum?: string };

/** The outputs and required signers of a transaction, read from its bytes. */
function readBody(txCbor: string): { outputs: Output[]; requiredSigners: string[] } {
  const body = cst.Transaction.fromCbor(cst.TxCBOR(txCbor)).body();
  const outputs = body.outputs().map((o) => {
    const value = o.amount().toCore();
    const assets = new Map<string, bigint>();
    for (const [unit, q] of value.assets ?? []) assets.set(String(unit), q);
    return {
      address: o.address().toBech32(),
      coin: value.coins,
      assets,
      inlineDatum: o.datum()?.asInlineData()?.toCbor(),
    };
  });
  const requiredSigners = (body.requiredSigners()?.toCore() ?? []).map(String);
  return { outputs, requiredSigners };
}

/**
 * Check an advance offer against what was asked, without any network call.
 * Answers its transaction hash; throws OfferError saying what is wrong.
 */
export async function verifyOffer(p: OfferExpectation): Promise<{ txHash: string }> {
  const lenderKey = (() => {
    try {
      return deserializeAddress(p.lenderAddress).pubKeyHash ?? "";
    } catch {
      return "";
    }
  })();
  if (!lenderKey) throw new OfferError("lenderAddress must be an address with a payment key");

  // A builder without a provider reads and verifies: the transaction must be
  // the unsigned one, its hash the hash of its body, every witness of it.
  let tx: string;
  let partialTx: string;
  let txHash: string;
  try {
    const restored = await new TxBuilder({ network: p.network }).restore(p.json as BuiltTxJSON);
    ({ tx, partialTx, txHash } = restored);
  } catch {
    throw new OfferError("The offer is not a transaction this app can read");
  }

  // Everything below is read from the bytes, never from the record's own
  // (unverified) description of them.
  let body: ReturnType<typeof readBody>;
  let signed: string[];
  try {
    body = readBody(tx);
    signed = await signedKeyHashes(partialTx);
  } catch {
    throw new OfferError("The offer is not a transaction this app can read");
  }
  if (!signed.includes(lenderKey)) {
    throw new OfferError("The offer must be signed by the wallet that pays it (the key of lenderAddress)");
  }
  for (const key of [p.ownerKey, lenderKey]) {
    if (!body.requiredSigners.includes(key)) {
      throw new OfferError("The offer must require both the worker's and the lender's signatures");
    }
  }

  // The account's state goes on, holding its NFT, with the lien asked for.
  // Only the state UTxO holds that NFT, so this also says the state is spent.
  const states = body.outputs.filter((o) => (o.assets.get(p.account.nftUnit) ?? 0n) > 0n);
  const state = states[0];
  if (states.length !== 1 || state === undefined || state.address !== p.account.stateAddress) {
    throw new OfferError("The offer does not spend this account's state");
  }
  let next: ReturnType<typeof decodeAccountState>;
  try {
    if (state.inlineDatum === undefined) throw new Error("no datum");
    next = decodeAccountState(state.inlineDatum, networkIdOf(p.account.stateAddress));
  } catch {
    throw new OfferError("The offer leaves this account's state unreadable");
  }
  const lien = next.lien;
  if (
    lien === null ||
    lien.lenderKey !== lenderKey ||
    lien.lenderAddress !== p.lenderAddress ||
    lien.debt !== p.debt ||
    lien.policyId !== p.asset.policyId ||
    lien.assetName !== p.asset.assetName
  ) {
    throw new OfferError("The offer's advance terms are not those of this request (lender, debt or asset)");
  }

  // The principal reaches the worker, tagged with the account id.
  const unit = unitOf(p.asset.policyId, p.asset.assetName);
  const tagged = (datum: string | undefined) => {
    try {
      return datum !== undefined && deserializeDatum<{ bytes?: string }>(datum).bytes === p.account.hash;
    } catch {
      return false;
    }
  };
  const paid = body.outputs
    .filter((o) => o.address === next.ownerAddress && tagged(o.inlineDatum))
    .reduce((sum, o) => sum + (unit === "lovelace" ? o.coin : (o.assets.get(unit) ?? 0n)), 0n);
  if (paid !== p.principal) throw new OfferError("The offer does not pay the worker the principal asked for");
  return { txHash };
}

/** The network id (0 test, 1 main) of a bech32 address. */
function networkIdOf(address: string): number {
  return address.startsWith("addr_test") ? 0 : 1;
}
