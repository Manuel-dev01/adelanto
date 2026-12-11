import type { NetworkName, PublicConfig } from "../types";
import { isHex } from "../validate";

// Server-side configuration from the environment (.env.local). Only
// `publicConfig()` goes to the browser; the provider key is used by the
// /api/provider proxy alone.

const NETWORKS: Record<NetworkName, { id: 0 | 1; koios: string; explorer: string }> = {
  preprod: {
    id: 0,
    koios: "https://preprod.koios.rest/api/v1",
    explorer: "https://preprod.cardanoscan.io",
  },
  preview: {
    id: 0,
    koios: "https://preview.koios.rest/api/v1",
    explorer: "https://preview.cardanoscan.io",
  },
  mainnet: { id: 1, koios: "https://api.koios.rest/api/v1", explorer: "https://cardanoscan.io" },
};

const env = (key: string): string => (process.env[key] ?? "").trim();

export class ConfigError extends Error {}

function network(): NetworkName {
  const name = env("CARDANO_NETWORK") || "preprod";
  if (!(name in NETWORKS)) {
    throw new ConfigError(`CARDANO_NETWORK must be preprod, preview or mainnet (got "${name}")`);
  }
  return name as NetworkName;
}

/** The public configuration. Throws ConfigError naming what is missing. */
export function publicConfig(): PublicConfig {
  const name = network();
  const seedTx = env("ADELANTO_SETTINGS_SEED_TX").toLowerCase();
  const seedIndex = Number(env("ADELANTO_SETTINGS_SEED_INDEX"));
  const authKeyHash = env("ADELANTO_SETTINGS_AUTH_KEY_HASH").toLowerCase();
  const applyDelay = Number(env("ADELANTO_SETTINGS_APPLY_DELAY") || "0");
  const tusdUnit = env("ADELANTO_TUSD_UNIT").toLowerCase();
  const problems: string[] = [];
  if (!isHex(seedTx, 32)) problems.push("ADELANTO_SETTINGS_SEED_TX (64 hex)");
  if (env("ADELANTO_SETTINGS_SEED_INDEX") === "" || !Number.isInteger(seedIndex) || seedIndex < 0) {
    problems.push("ADELANTO_SETTINGS_SEED_INDEX (integer)");
  }
  if (!isHex(authKeyHash, 28)) problems.push("ADELANTO_SETTINGS_AUTH_KEY_HASH (56 hex)");
  if (!Number.isInteger(applyDelay) || applyDelay < 0) {
    problems.push("ADELANTO_SETTINGS_APPLY_DELAY (milliseconds)");
  }
  if (!isHex(tusdUnit) || tusdUnit.length < 56) problems.push("ADELANTO_TUSD_UNIT (policy id + hex name)");
  if (problems.length > 0) {
    throw new ConfigError(
      `Missing or invalid configuration: ${problems.join(", ")}. Copy .env.example to .env.local.`,
    );
  }
  return {
    network: name,
    networkId: NETWORKS[name].id,
    provider: env("BLOCKFROST_PROJECT_ID") ? "blockfrost" : "koios",
    settings: { seedUtxo: { txHash: seedTx, outputIndex: seedIndex }, authKeyHash, applyDelay },
    tusdUnit,
    explorer: NETWORKS[name].explorer,
  };
}

/** Where /api/provider forwards to, with the key header. Server only. */
export function upstream(): { baseUrl: string; headers: Record<string, string> } {
  const name = network();
  const blockfrost = env("BLOCKFROST_PROJECT_ID");
  if (blockfrost) {
    // BLOCKFROST_URL: a Blockfrost-compatible host such as a Demeter port,
    // which reads the key from dmtr-api-key; blockfrost.io reads project_id.
    const custom = env("BLOCKFROST_URL").replace(/\/+$/, "");
    if (custom) {
      return {
        baseUrl: /\/api\/v\d+$/.test(custom) ? custom : `${custom}/api/v0`,
        headers: { project_id: blockfrost, "dmtr-api-key": blockfrost },
      };
    }
    return {
      baseUrl: `https://cardano-${name}.blockfrost.io/api/v0`,
      headers: { project_id: blockfrost },
    };
  }
  const token = env("KOIOS_TOKEN");
  return {
    baseUrl: (env("KOIOS_URL") || NETWORKS[name].koios).replace(/\/+$/, ""),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  };
}
