import type { UTxO } from "@meshsdk/core";

// Mesh's Koios and Blockfrost providers answer `fetchAddressUTxOs` with an
// empty list whenever the request fails: a timeout, a 5xx, a refused key. An
// address holding nothing and a provider that did not answer then look the
// same, so a page shows "no pay streams" and a build cannot find the Settings
// UTxO. `strictUtxoReads` makes a failed read throw instead. Only this method
// is replaced; the provider's own parsing (`toUTxO`) is reused.

type Response = { status: number; data: unknown };
type Http = {
  get: (url: string, config?: object) => Promise<Response>;
  post: (url: string, body: unknown, config?: object) => Promise<Response>;
};
type MeshProvider = {
  fetchAddressUTxOs: (address: string, asset?: string) => Promise<UTxO[]>;
  _axiosInstance: Http;
  toUTxO: (utxo: unknown, txHash: string) => UTxO | Promise<UTxO>;
};

export type ProviderKind = "blockfrost" | "koios";

/**
 * How long one request to the chain provider may take. Mesh's providers set
 * no timeout, so a connection that is accepted but never answered would hang
 * its caller (a keeper pass, a wait for confirmation) for good.
 */
export const PROVIDER_TIMEOUT_MS = 30_000;

/**
 * Give a Mesh provider's HTTP client a timeout per request, unless it has one
 * already. Providers without an axios client are returned as they are.
 */
export function withProviderTimeout<P extends object>(provider: P, ms = PROVIDER_TIMEOUT_MS): P {
  for (const key of ["_axiosInstance", "_adminAxiosInstance"]) {
    const client = (provider as Record<string, { defaults?: { timeout?: number } } | undefined>)[key];
    if (client?.defaults !== undefined && !client.defaults.timeout) client.defaults.timeout = ms;
  }
  return provider;
}

/** Every status is answered, not thrown, so this code decides what is an error. */
const ANY_STATUS = { validateStatus: () => true, timeout: PROVIDER_TIMEOUT_MS };

export class ProviderReadError extends Error {
  constructor(
    readonly address: string,
    readonly status: number,
    detail: unknown,
  ) {
    super(`The chain provider answered ${status} reading the UTxOs at ${address}: ${shortText(detail)}`);
    this.name = "ProviderReadError";
  }
}

function shortText(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return (text ?? "").slice(0, 200);
}

async function blockfrostUtxos(p: MeshProvider, address: string, asset?: string): Promise<UTxO[]> {
  const url = `addresses/${address}/utxos${asset === undefined ? "" : `/${asset}`}`;
  const out: UTxO[] = [];
  for (let page = 1; ; page += 1) {
    const { status, data } = await p._axiosInstance.get(`${url}?page=${page}`, ANY_STATUS);
    // Blockfrost answers 404 for an address the chain has never seen.
    if (status === 404) return out;
    if (status !== 200 && status !== 202) throw new ProviderReadError(address, status, data);
    if (!Array.isArray(data) || data.length === 0) return out;
    out.push(...(await Promise.all(data.map((u: { tx_hash: string }) => p.toUTxO(u, u.tx_hash)))));
  }
}

async function koiosUtxos(p: MeshProvider, address: string, asset?: string): Promise<UTxO[]> {
  const { status, data } = await p._axiosInstance.post("address_info", { _addresses: [address] }, ANY_STATUS);
  if (status !== 200 || !Array.isArray(data)) throw new ProviderReadError(address, status, data);
  const raw = data.flatMap((info: { utxo_set?: unknown[] }) => info.utxo_set ?? []);
  const utxos = await Promise.all(raw.map((u) => p.toUTxO(u, address)));
  return asset === undefined ? utxos : utxos.filter((u) => u.output.amount.some((a) => a.unit === asset));
}

/**
 * `provider`, with `fetchAddressUTxOs` throwing when the provider does not
 * answer, and every request timing out (`withProviderTimeout`).
 */
export function strictUtxoReads<P extends object>(provider: P, kind: ProviderKind): P {
  const p = withProviderTimeout(provider) as unknown as MeshProvider;
  if (typeof p._axiosInstance?.get !== "function" || typeof p.toUTxO !== "function") return provider;
  p.fetchAddressUTxOs = (address, asset) =>
    kind === "blockfrost" ? blockfrostUtxos(p, address, asset) : koiosUtxos(p, address, asset);
  return provider;
}
