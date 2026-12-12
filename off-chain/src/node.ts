import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { strictUtxoReads, withProviderTimeout } from "./strict-provider.js";

import type { AccountParams } from "./adelanto/scripts.js";
import type { TreasuryDeployment } from "./adelanto/treasury.js";
import { chainTime, type SettingsDeployment } from "./settings.js";

// Node-only helpers: configuration from the environment, the deployment file,
// and a provider plus one wallet per role. Frontends import the package root,
// never this module (it pulls in `node:fs` via dotenv).

// Node tries a host's IPv6 and IPv4 addresses in turn, 250 ms each. Where
// IPv6 is unreachable (WSL) and a TLS host takes longer to accept, every
// attempt fails with ETIMEDOUT, and Mesh providers read the failure as an
// address with no UTxOs. Each attempt gets two seconds instead.
setDefaultAutoSelectFamilyAttemptTimeout(2_000);

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// How this project reaches the chain is decided by the shared ../.env, the
// cardano-init connection seam; this code never names the tool that wrote it:
//
//   • INDEXER_URL set → a local devnet is up (e.g. Yaci DevKit). Use its
//     Blockfrost-compatible API; its faucet (YACI_ADMIN_URL) funds wallets.
//   • INDEXER_URL absent → Blockfrost when BLOCKFROST_PROJECT_ID is set, else
//     Koios, which works without a key (KOIOS_TOKEN raises its rate limits).
//     BLOCKFROST_URL points Blockfrost at a compatible host instead of
//     blockfrost.io, e.g. a Demeter port; the key goes in both headers those
//     hosts read (project_id, dmtr-api-key).
export type Provider = BlockfrostProvider | KoiosProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; projectId: string; url?: string }
  | { kind: "koios"; network: Network; token?: string };

/** The roles of the protocol, each signing with its own wallet. */
export type Role = "admin" | "employer" | "worker" | "lender";

/**
 * Which variable holds each role's mnemonic. The admin owns Settings and the
 * test token; the employer falls back to the admin's wallet.
 */
export const ROLE_MNEMONICS: Record<Role, string[]> = {
  admin: ["MNEMONIC"],
  employer: ["EMPLOYER_MNEMONIC", "MNEMONIC"],
  worker: ["WORKER_MNEMONIC"],
  lender: ["LENDER_MNEMONIC"],
};

export type ChainEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
};

export type EnvResult = { ok: true; env: ChainEnv } | { ok: false; missing: string[] };

/**
 * Load configuration: the shared `../.env` (CARDANO_NETWORK and connection
 * details) and the gitignored `.env.local` / `.env` (secrets), without
 * overriding anything already set. CARDANO_NETWORK defaults to preprod.
 */
export function loadEnv(envFiles = ["../.env", ".env.local", ".env"]): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
  const network = (process.env.CARDANO_NETWORK || "preprod") as Network;
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");

  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const projectId = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
    const blockfrostUrl = (process.env.BLOCKFROST_URL ?? "").trim();
    const token = (process.env.KOIOS_TOKEN ?? "").trim();
    provider = projectId
      ? { kind: "blockfrost", projectId, ...(blockfrostUrl && { url: blockfrostUrl }) }
      : { kind: "koios", network, token: token || undefined };
  }
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, env: { network, networkId: NETWORK_IDS[network], provider } };
}

/** The mnemonic words of a role, from the environment. */
export function roleMnemonic(role: Role): string[] {
  for (const key of ROLE_MNEMONICS[role]) {
    const words = (process.env[key] ?? "").trim();
    if (words) return words.split(/\s+/);
  }
  throw new Error(
    `No wallet for the ${role}: set ${ROLE_MNEMONICS[role][0]} in .env.local (see .env.example).`,
  );
}

/**
 * Construct the chain provider described by the environment. Every request it
 * makes times out after PROVIDER_TIMEOUT_MS, so a stalled connection fails a
 * command (or one keeper pass) instead of hanging it.
 */
export function createProvider(config: ProviderConfig): Provider {
  if (config.kind === "yaci") {
    return withProviderTimeout(
      config.adminUrl ? new YaciProvider(config.url, config.adminUrl) : new YaciProvider(config.url),
    );
  }
  if (config.kind === "koios") {
    // Koios names mainnet "api"; with no token it serves the public tier.
    const host = config.network === "mainnet" ? "api" : config.network;
    const koios = config.token ? new KoiosProvider(host, config.token) : new KoiosProvider(host);
    return strictUtxoReads(koios, "koios");
  }
  if (config.url === undefined) return strictUtxoReads(new BlockfrostProvider(config.projectId), "blockfrost");
  // Given a URL, Mesh's provider sends no key, so it is set on its client.
  const provider = new BlockfrostProvider(blockfrostBase(config.url));
  const client = (provider as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } } })
    ._axiosInstance;
  client.defaults.headers.common.project_id = config.projectId;
  client.defaults.headers.common["dmtr-api-key"] = config.projectId;
  return strictUtxoReads(provider, "blockfrost");
}

/** A Blockfrost-compatible base URL, ending in /api/v0. */
export function blockfrostBase(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  return /\/api\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/api/v0`;
}

/**
 * A mnemonic-backed wallet on `provider`. Every wallet and builder shares that
 * one provider object: MeshWallet caches its UTxO reads for 10 s through it,
 * and a submit clears the cache, so the next build sees spent UTxOs as gone.
 */
export async function createWallet(
  provider: Provider,
  words: string[],
  networkId: number,
): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: networkId === 1 ? 1 : 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  return wallet;
}

/**
 * The network to build for. A public network is known by name. A local
 * devnet is a `customNetwork` with its own slot clock: slot and epoch length
 * from the indexer's `/genesis` when it serves one (else 1 s slots), and its
 * start from the latest block's time and slot.
 */
export async function resolveNetwork(env: ChainEnv, provider: Provider): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/**
 * What the CLI remembers between commands: the Settings instance and the
 * accounts opened, by name. Public chain data only (seed UTxOs and key
 * hashes), so committing it is safe; it is per network, and a reset devnet
 * needs a fresh `just settings-init`.
 */
export type Deployment = {
  network: string;
  settings: SettingsDeployment;
  accounts: Record<string, AccountParams>;
  /** The employer treasury (spec/treasury.md), once `treasury-init` has run. */
  treasury?: TreasuryDeployment;
};

export const DEPLOYMENT_FILE = "adelanto.json";

export function loadDeployment(path = DEPLOYMENT_FILE): Deployment | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as Deployment;
}

export function saveDeployment(deployment: Deployment, path = DEPLOYMENT_FILE): void {
  writeFileSync(path, `${JSON.stringify(deployment, null, 2)}\n`);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until a submitted tx is on chain (its outputs are queryable). With
 * `address`, also wait until that address lists the tx's outputs: a public
 * indexer can serve a tx before its address index catches up.
 */
export async function waitForTx(
  provider: Provider,
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const seen = async () =>
    (await provider.fetchUTxOs(txHash)).length > 0 &&
    (address === undefined || (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash));
  while (Date.now() < deadline) {
    try {
      // Each look is cut off at the deadline, whatever the provider does.
      if (await beforeDeadline(seen(), deadline)) return;
    } catch {
      // not indexed yet, or the look timed out
    }
    const left = deadline - Date.now();
    if (left > 0) await wait(Math.min(2000, left));
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/** `promise`, or a rejection once `deadline` (POSIX ms) passes. */
function beforeDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), Math.max(0, deadline - Date.now()));
  });
  promise.catch(() => undefined); // a look abandoned at the deadline may still fail
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Wait until the chain (its latest block) reaches `time` (POSIX ms). */
export async function waitUntil(provider: Provider, time: number, timeoutMs = 600_000): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < time) {
    if (Date.now() > deadline) throw new Error("the chain did not advance in time");
    await wait(2000);
  }
}

/**
 * On a local Yaci devnet, fund an address from the built-in faucet. No-op on
 * Blockfrost (use pre-funded wallets there). `ada` is in ADA, not lovelace.
 */
export async function topupOnDevnet(provider: Provider, address: string, ada: string): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
