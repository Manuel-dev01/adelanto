"use client";

import type { BuiltTx, IFetcher, ISubmitter, TxWallet, UTxO } from "@meshsdk/core";
import type {
  AccountParams,
  AccountState,
  Adelanto,
  Params,
  SettingsRef,
  Stream,
  Treasury,
} from "adelanto-off-chain";

import { getConfig } from "./api";
import type { AccountParamsJson, PublicConfig } from "./types";

// The chain, in the browser: the off-chain package's Adelanto client over a
// Mesh provider whose base URL is this app's /api/provider proxy (the key
// stays on the server). Mesh and the off-chain package are loaded on first
// use only, so pages render without them (and on the server).

type OffChain = typeof import("adelanto-off-chain");
type Mesh = typeof import("@meshsdk/core");
type Library = typeof import("@contracts-library/meshjs");

export type Chain = {
  config: PublicConfig;
  adelanto: Adelanto;
  /** The employer treasury client (library smart wallet). */
  treasury: Treasury;
  provider: IFetcher & ISubmitter;
  settings: SettingsRef;
  offchain: OffChain;
  mesh: Mesh;
  /** The contracts-library builders (vestedQuantity for the live ticker). */
  library: Library;
};

let chainPromise: Promise<Chain> | null = null;

export function loadChain(): Promise<Chain> {
  chainPromise ??= connect().catch((error) => {
    chainPromise = null;
    throw error;
  });
  return chainPromise;
}

async function connect(): Promise<Chain> {
  const config = await getConfig();
  const [offchain, mesh, library] = await Promise.all([
    import("adelanto-off-chain"),
    import("@meshsdk/core"),
    import("@contracts-library/meshjs"),
  ]);
  const base = `${window.location.origin}/api/provider`;
  // A failed read throws rather than reading as an empty address (see strictUtxoReads).
  const provider = offchain.strictUtxoReads(
    config.provider === "blockfrost" ? new mesh.BlockfrostProvider(base) : new mesh.KoiosProvider(base),
    config.provider,
  );
  const settings = offchain.settingsRefFor(config.settings, config.networkId);
  const adelanto = new offchain.Adelanto({ provider, network: config.network, settings });
  const treasury = new offchain.Treasury({ provider, network: config.network });
  return { config, adelanto, treasury, provider, settings, offchain, mesh, library };
}

export const asParams = (p: AccountParamsJson): AccountParams => p;

/** The current protocol parameters, or the error that kept them from loading. */
export async function fetchParams(chain: Chain): Promise<Params> {
  return (await chain.adelanto.fetchParams()).params;
}

/** An account as the chain has it now. `state` is null while its state UTxO is not found. */
export type AccountView = {
  hash: string;
  stateAddress: string;
  state: AccountState | null;
  stateUtxo: UTxO | null;
  streams: Stream[];
  /** The chain's time when read (latest block, slot start). */
  now: number;
};

export async function fetchAccount(chain: Chain, params: AccountParamsJson): Promise<AccountView> {
  const scripts = chain.adelanto.account(asParams(params));
  const [state, streams, now] = await Promise.all([
    chain.adelanto.fetchState(asParams(params)).catch((error: Error) => {
      if (/No state UTxO/.test(error.message)) return null;
      throw error;
    }),
    chain.adelanto.fetchStreams(scripts.hash),
    chain.adelanto.now(),
  ]);
  return {
    hash: scripts.hash,
    stateAddress: scripts.stateAddress,
    state: state?.state ?? null,
    stateUtxo: state?.utxo ?? null,
    streams,
    now,
  };
}

/** The stream asset's quantity in a stream's schedule (0 if absent). */
export function streamTotal(stream: Stream, policyId: string, assetName: string): bigint {
  return stream.datum.vesting.find((a) => a.policyId === policyId && a.assetName === assetName)?.total ?? 0n;
}

/** Every stream at the vesting address, decoded (any beneficiary). */
export async function fetchAllStreams(chain: Chain): Promise<Stream[]> {
  const utxos = await chain.provider.fetchAddressUTxOs(chain.adelanto.vestingAddress);
  return utxos.flatMap((utxo) => {
    const datum = utxo.output.plutusData ? chain.offchain.decodeVestingDatum(utxo.output.plutusData) : null;
    return datum === null ? [] : [{ utxo, datum }];
  });
}

/** Sign with every signer given (the payer by default), then submit. */
export async function signAndSubmit(built: BuiltTx, signers?: TxWallet | TxWallet[]): Promise<string> {
  await built.sign(signers === undefined ? undefined : { signers: signers as never, partial: false });
  await built.submit();
  return built.txHash;
}

export function explorerTx(config: PublicConfig, txHash: string): string {
  return `${config.explorer}/transaction/${txHash}`;
}
