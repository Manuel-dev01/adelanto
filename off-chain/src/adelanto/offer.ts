import { type BuiltTxJSON, cst, deserializeAddress, deserializeDatum, type NetworkInput, signedKeyHashes, TxBuilder } from "@meshsdk/core";

import { decodeAccountState } from "./data.js";
import { unitOf } from "./parts.js";
import type { AccountScripts } from "./scripts.js";

// Checks of an advance offer: the lender builds and signs the transaction,
// and the worker co-signs it, so before anyone stores or signs it the app
// reads from its bytes what it pays and what it spends.
//
//   checkOfferSpends  what it spends: only the account's state and coins the
//                     lender already signed for, nothing at the worker's key,
//                     no certificate, withdrawal, mint, vote or proposal, and
//                     the state keeps its ada. Needs the inputs resolved
//                     (`resolve`, from a chain provider). The server and the
//                     worker's approve screen both run it.
//   verifyOffer       the server's whole check: the transaction reads back,
//                     the lender signed it, it does what the request asks of
//                     this account, and checkOfferSpends.
//
// Neither proves the inputs are unspent or the fee matches Settings:
// pay_account and the ledger decide that.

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
  /** Reads the outputs the offer spends from the chain (see checkOfferSpends). */
  resolve: ResolveOutputs;
};

/** An output reference, as Mesh writes one. */
export type OutRef = { txHash: string; outputIndex: number };

/** An output the offer spends, as the chain has it (a Mesh `UTxO` fits). */
export type SpentOutput = {
  input: OutRef;
  output: { address: string; amount: { unit: string; quantity: string }[] };
};

/**
 * Reads outputs from the chain (spent or not), never from the offer's own
 * description of them. An output it cannot find is left out of the answer.
 */
export type ResolveOutputs = (refs: OutRef[]) => Promise<SpentOutput[]>;

export class OfferError extends Error {
  constructor(
    message: string,
    /** The chain could not be read: the offer may be fine, so try again later. */
    readonly unavailable = false,
  ) {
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
 * Check an advance offer against what was asked. The only chain reads are
 * `resolve`'s, for checkOfferSpends. Answers its transaction hash; throws
 * OfferError saying what is wrong.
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

  await checkOfferSpends({ tx, partialTx, account: p.account, ownerKey: p.ownerKey, resolve: p.resolve });
  return { txHash };
}

export type OfferSpends = {
  /** The unsigned transaction (`built.tx`). */
  tx: string;
  /** The transaction with the witnesses it holds (`built.partialTx`), the lender's among them. */
  partialTx: string;
  account: AccountScripts;
  /** The account owner's key: the worker's wallet key, which co-signs. */
  ownerKey: string;
  resolve: ResolveOutputs;
};

const refKey = (r: OutRef) => `${r.txHash}#${r.outputIndex}`;

/**
 * Check what an offer spends, and what else it does besides paying. The
 * worker's signature (the account's owner key) would authorize every input
 * at that key and any staking action of the transaction, so refuse:
 *
 *   - a certificate, a reward withdrawal, a mint or burn, a vote, a proposal
 *     or any other action of that kind: an advance needs none;
 *   - any input or collateral at the worker's key;
 *   - any script input but this account's state;
 *   - any other input the lender has not already signed for (a coin of
 *     another of the worker's addresses would wait for the worker's wallet);
 *   - a state continuation with less ada than the state input.
 *
 * Spent outputs are read with `resolve`, never from the offer. Throws
 * OfferError in plain words; resolves when the offer passes.
 */
export async function checkOfferSpends(p: OfferSpends): Promise<void> {
  const read = async () => ({
    body: cst.Transaction.fromCbor(cst.TxCBOR(p.tx)).body(),
    signed: await signedKeyHashes(p.partialTx),
  });
  let parsed: Awaited<ReturnType<typeof read>>;
  try {
    parsed = await read();
  } catch {
    throw new OfferError("The offer is not a transaction this app can read");
  }
  const { body, signed } = parsed;
  const core = body.toCore() as unknown as Record<string, unknown>;
  const present = (key: string) => {
    const v = core[key];
    if (v === undefined || v === null) return false;
    if (Array.isArray(v)) return v.length > 0;
    if (v instanceof Map) return v.size > 0;
    return true;
  };
  const extras: [string[], string][] = [
    [["certificates"], "changes staking or governance registrations (a certificate)"],
    [["withdrawals"], "withdraws staking rewards"],
    [["mint"], "mints or burns tokens"],
    [["votingProcedures"], "casts a governance vote"],
    [["proposalProcedures", "update"], "makes a governance proposal"],
    [["subTransactions", "guards", "directDeposits", "accountBalanceIntervals"], "does more than an advance needs"],
  ];
  for (const [keys, what] of extras) {
    if (keys.some(present)) {
      throw new OfferError(`The offer also ${what}. An advance needs nothing of the kind, so it can't be approved.`);
    }
  }

  const tx = core as unknown as { inputs: { txId: string; index: number }[]; collaterals?: { txId: string; index: number }[] };
  const asRef = (i: { txId: string; index: number }): OutRef => ({ txHash: String(i.txId), outputIndex: i.index });
  const inputs = tx.inputs.map(asRef);
  const collateral = (tx.collaterals ?? []).map(asRef);
  const wanted = [...new Map([...inputs, ...collateral].map((r) => [refKey(r), r])).values()];
  let found: SpentOutput[];
  try {
    found = await p.resolve(wanted);
  } catch {
    throw new OfferError("Could not read the coins this offer spends from the chain. Try again in a moment.", true);
  }
  const byRef = new Map(found.map((u) => [refKey(u.input), u]));
  const resolved = (r: OutRef) => {
    const u = byRef.get(refKey(r));
    if (u === undefined) {
      throw new OfferError(
        "The offer spends coins that can't be found on chain, so it is out of date or not real. Decline it and ask again.",
      );
    }
    return u;
  };
  const credential = (u: SpentOutput) => {
    try {
      const a = deserializeAddress(u.output.address);
      return { key: a.pubKeyHash || "", script: a.scriptHash || "" };
    } catch {
      return { key: "", script: "" };
    }
  };
  const holdsNft = (u: SpentOutput) =>
    u.output.amount.some((a) => a.unit === p.account.nftUnit && BigInt(a.quantity) > 0n);

  let state: SpentOutput | undefined;
  for (const ref of inputs) {
    const u = resolved(ref);
    const { key, script } = credential(u);
    if (holdsNft(u) && u.output.address === p.account.stateAddress) {
      state = u;
    } else if (key === p.ownerKey) {
      throw new OfferError(
        "The offer also spends coins from your own wallet. An advance only pays you, so do not sign it; decline it.",
      );
    } else if (script !== "") {
      throw new OfferError("The offer spends coins held by a contract other than your Pay Account, so it can't be approved.");
    } else if (key === "") {
      throw new OfferError("The offer spends coins at an address this app can't read, so it can't be approved.");
    } else if (!signed.includes(key)) {
      throw new OfferError(
        "The offer spends coins the lender has not signed for. Only the lender's own coins may pay for an advance, so it can't be approved.",
      );
    }
  }
  for (const ref of collateral) {
    const { key } = credential(resolved(ref));
    if (key === p.ownerKey) {
      throw new OfferError(
        "The offer puts up coins from your own wallet as collateral. Only the lender's coins may, so do not sign it; decline it.",
      );
    }
    if (key === "" || !signed.includes(key)) {
      throw new OfferError("The offer's collateral is not the lender's own, signed for, so it can't be approved.");
    }
  }
  if (state === undefined) throw new OfferError("The offer does not spend this account's state");

  const lovelace = (amount: SpentOutput["output"]["amount"]) =>
    amount.filter((a) => a.unit === "lovelace").reduce((sum, a) => sum + BigInt(a.quantity), 0n);
  const before = lovelace(state.output.amount);
  const nft = p.account.nftUnit;
  const after = body
    .outputs()
    .map((o) => o.amount().toCore())
    .filter((v) => (v.assets?.get(nft as never) ?? 0n) > 0n)
    .reduce((sum, v) => sum + v.coins, 0n);
  if (after < before) {
    throw new OfferError(
      `The offer takes ada out of your Pay Account (it holds ${formatAda(before)} ada and would keep ${formatAda(after)}), so it can't be approved.`,
    );
  }
}

/** Lovelace as ada, e.g. 1.5. */
function formatAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac === "" ? whole.toString() : `${whole}.${frac}`;
}

/** The network id (0 test, 1 main) of a bech32 address. */
function networkIdOf(address: string): number {
  return address.startsWith("addr_test") ? 0 : 1;
}
