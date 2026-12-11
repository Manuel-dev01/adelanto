import type { Cip30WalletApi } from "@meshsdk/core";

// A browser wallet can offer coins it has not yet seen spent. Lace did, minutes
// after a transaction: the next one spent a coin that was already gone and the
// ledger rejected it (BadInputsUTxO, and with it every collateral check, since
// the same coin was the collateral). So before a build, the wallet's coins are
// checked against the chain provider: a coin is offered when both the wallet
// and the chain hold it unspent; when none are, the chain's own list is used.

export type LiveUtxoDeps = {
  /** The out ref ("txhash#index") and bech32 address of a CBOR-hex UTxO. */
  parse: (cbor: string) => { ref: string; address: string };
  /** The chain's unspent UTxOs at an address, as CBOR hex keyed by out ref. */
  fetchAt: (address: string) => Promise<Map<string, string>>;
};

/**
 * The wallet's coins that the chain also holds unspent, read at the wallet's
 * addresses and `extraAddresses`. When none are, the chain's coins at those
 * addresses; when the chain cannot be read, the wallet's list unchanged.
 */
export async function liveUtxos(
  walletList: readonly string[],
  extraAddresses: readonly string[],
  deps: LiveUtxoDeps,
): Promise<string[]> {
  const parsed = walletList.map((cbor) => ({ cbor, ...deps.parse(cbor) }));
  const addresses = [...new Set([...parsed.map((p) => p.address), ...extraAddresses])];
  let onChain: Map<string, string>;
  try {
    const found = await Promise.all(addresses.map((a) => deps.fetchAt(a)));
    onChain = new Map(found.flatMap((m) => [...m]));
  } catch {
    return [...walletList];
  }
  const both = parsed.filter((p) => onChain.has(p.ref)).map((p) => p.cbor);
  return both.length > 0 ? both : [...onChain.values()];
}

type Collateral = (params?: unknown) => Promise<string[] | undefined | null>;

function collateralOf(api: Cip30WalletApi): Collateral | undefined {
  const own = (api as unknown as { getCollateral?: Collateral }).getCollateral;
  if (typeof own === "function") return (p) => own.call(api, p);
  const experimental = (api as unknown as { experimental?: { getCollateral?: Collateral } }).experimental;
  const exp = experimental?.getCollateral;
  if (typeof exp === "function") return (p) => exp.call(experimental, p);
  return undefined;
}

/**
 * The wallet api with `getUtxos` and `getCollateral` answering only coins the
 * chain still holds (see `liveUtxos`). Signing and everything else pass through.
 */
export function withLiveUtxos(api: Cip30WalletApi, changeAddress: string, deps: LiveUtxoDeps): Cip30WalletApi {
  const getUtxos = async () => liveUtxos((await api.getUtxos()) ?? [], [changeAddress], deps);
  const collateral = collateralOf(api);
  const getCollateral = async (params?: unknown) => {
    const live = await getUtxos();
    const liveRefs = new Set(live.map((c) => deps.parse(c).ref));
    const answer = collateral ? ((await collateral(params).catch(() => undefined)) ?? []) : [];
    const kept = answer.filter((c) => liveRefs.has(deps.parse(c).ref));
    return kept.length > 0 ? kept : live;
  };
  return new Proxy(api, {
    get(target, prop) {
      if (prop === "getUtxos") return getUtxos;
      if (prop === "getCollateral") return getCollateral;
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
