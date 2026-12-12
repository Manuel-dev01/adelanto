import type { Params, Stream } from "adelanto-off-chain";

import type { AccountView } from "./chain";

// Rules the advance pages apply before asking anyone to sign: how much a
// worker may ask for, and whether a lender's signed offer can still go
// through. Pure: no network.

/**
 * How long a request should stay fundable. The limit is a share of pay not
 * earned yet, so it shrinks as pay is earned; a request sent at today's limit
 * is refused once a little more is earned, before a lender gets to it. The
 * app caps a request at the limit this far ahead instead.
 */
export const FUNDING_WINDOW_MS = 15 * 60_000;

/** The off-chain package's limit math (`chain.offchain`). */
export type LimitMath = {
  collateralOf: (streams: Stream[], ownerKey: string, policyId: string, assetName: string, now: number) => bigint;
  maxPrincipal: (collateral: bigint, params: Pick<Params, "maxAdvanceBps" | "feeBps">) => bigint;
};

/**
 * The largest principal that is still within the limit `FUNDING_WINDOW_MS`
 * after `from`: what the worker may ask for, so a lender has time to fund it.
 * At most the limit now, since the collateral only shrinks over time.
 */
export function fundableLimit(
  math: LimitMath,
  streams: Stream[],
  ownerKey: string,
  params: Pick<Params, "maxAdvanceBps" | "feeBps" | "streamPolicyId" | "streamAssetName">,
  from: number,
): bigint {
  const collateral = math.collateralOf(
    streams,
    ownerKey,
    params.streamPolicyId,
    params.streamAssetName,
    from + FUNDING_WINDOW_MS,
  );
  return math.maxPrincipal(collateral, params);
}

type OutRef = { txHash: string; outputIndex: number; address: string };

const refOf = (u: { txHash: string; outputIndex: number }) => `${u.txHash}#${u.outputIndex}`;

/**
 * Why a lender's offer can no longer go through, read against the account as
 * this page last read it (no network call), or null when nothing it relies on
 * has changed. The offer spends the account's state and reads every stream;
 * a withdrawal, or any change to a stream, spends those, and the transaction
 * is then refused.
 */
export function offerOutOfDate(
  offer: { inputs: readonly OutRef[]; referenceInputs: readonly OutRef[] },
  view: Pick<AccountView, "stateAddress" | "stateUtxo" | "streams">,
  vestingAddress: string,
): string | null {
  const stateAddresses = new Set([view.stateAddress, view.stateUtxo?.output.address]);
  const state = offer.inputs.find((u) => stateAddresses.has(u.address));
  if (state !== undefined && (view.stateUtxo === null || refOf(state) !== refOf(view.stateUtxo.input))) {
    return "Your Pay Account changed after the lender signed (for example, you withdrew)";
  }
  const live = new Set(view.streams.map((s) => refOf(s.utxo.input)));
  const streamAddresses = new Set([vestingAddress, ...view.streams.map((s) => s.utxo.output.address)]);
  if (offer.referenceInputs.some((u) => streamAddresses.has(u.address) && !live.has(refOf(u)))) {
    return "One of your pay streams changed after the lender signed (for example, you withdrew)";
  }
  return null;
}

/** A chain provider that reads the outputs of a transaction (Mesh's `IFetcher`). */
type OutputFetcher = {
  fetchUTxOs: (txHash: string, index?: number) => Promise<
    { input: { txHash: string; outputIndex: number }; output: { address: string; amount: { unit: string; quantity: string }[] } }[]
  >;
};

/**
 * Reads the outputs an offer spends through the app's provider, for the
 * off-chain package's `checkOfferSpends`: each reference on its own, keeping
 * only the output asked for. A failed read throws.
 */
export function resolverFrom(provider: OutputFetcher) {
  return async (refs: { txHash: string; outputIndex: number }[]) => {
    const found = await Promise.all(refs.map((r) => provider.fetchUTxOs(r.txHash, r.outputIndex)));
    return found
      .flat()
      .filter((u) => refs.some((r) => r.txHash === u.input.txHash && r.outputIndex === u.input.outputIndex));
  };
}

/** Does a submit error say an input of the transaction is already spent? */
export function spentInputError(message: string): boolean {
  return /badinputsutxo|already been spent|unknown (input|utxo)|inputs? (do not|does not|don't) exist/i.test(message);
}
