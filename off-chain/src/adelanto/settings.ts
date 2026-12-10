import {
  type BuiltTx,
  deserializeAddress,
  deserializeDatum,
  networkConfig,
  type NetworkInput,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  launchParts,
  proposalTiming,
  proposeParts,
  type SettingsDatum,
} from "@contracts-library/meshjs";

import { findSettingsUtxo, type GiftCardProvider, type SettingsRef } from "../contract.js";
import {
  chainTime,
  PROPOSE_TTL_MS,
  type SettingsDeployment,
  settingsRefFor,
  settingsScriptFor,
} from "../settings.js";
import { decodeParams, type Params, settingsValueToData } from "./data.js";

// Adelanto's parameters in a contracts-library Settings instance (the typed
// variant, `settings_typed`): launched with the library's `launchParts`, and
// changed only through `proposeParts` then `applyParts` (spec §3.2). The
// instance's script and NFT are derived exactly as for the template's
// Settings (../settings.ts); only the value differs.

export type AdelantoSettingsInput = {
  provider: GiftCardProvider;
  wallet: TxWallet;
  network: NetworkInput;
};

/** The current parameters and any pending proposal. */
export type AdelantoSettingsState = {
  params: Params;
  pending: { params: Params; applyAfter: number } | null;
};

type Json = { constructor?: number | bigint; fields?: Json[]; int?: number | bigint };

function decodeOption(value: Json | undefined): Json | null {
  return Number(value?.constructor) === 0 ? (value?.fields?.[0] ?? null) : null;
}

/** Decode the Settings UTxO's inline datum into Adelanto parameters. */
export function decodeAdelantoSettings(datumCbor: string): {
  state: AdelantoSettingsState;
  datum: SettingsDatum;
} {
  const json = deserializeDatum<Json>(datumCbor);
  const [current, next, nextApply] = json.fields ?? [];
  const params = decodeParams(current as never);
  const nextValue = decodeOption(next);
  const nextApplyValue = decodeOption(nextApply);
  const pending =
    nextValue !== null && nextApplyValue?.int !== undefined
      ? { params: decodeParams(nextValue as never), applyAfter: Number(nextApplyValue.int) }
      : null;
  return {
    state: { params, pending },
    datum: {
      current: settingsValueToData(params),
      next: pending ? settingsValueToData(pending.params) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

/**
 * Build the transaction that launches a Settings instance holding `params`,
 * owned by the wallet's key. Returns it UNSIGNED with the deployment to save.
 */
export async function launchAdelantoSettings(
  input: AdelantoSettingsInput & { params: Params; applyDelay?: number },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");
  const authKeyHash = deserializeAddress(changeAddress).pubKeyHash;
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay ?? 0,
  };
  const parts = launchParts({
    script: settingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: { current: settingsValueToData(input.params), next: null, nextApply: null },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: networkConfig(input.network).networkId === 1 ? 1 : 0,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment };
}

/** A launched Adelanto Settings instance: read, propose, apply. */
export class AdelantoSettings {
  readonly ref: SettingsRef;
  private readonly builder: TxBuilder;

  constructor(
    private readonly input: AdelantoSettingsInput & { deployment: SettingsDeployment },
  ) {
    this.ref = settingsRefFor(input.deployment, networkConfig(input.network).networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  async fetch(): Promise<{ utxo: UTxO } & ReturnType<typeof decodeAdelantoSettings>> {
    const utxo = await findSettingsUtxo(this.input.provider, this.ref);
    if (utxo === undefined) {
      throw new Error(`Settings UTxO not found at ${this.ref.address}. Run settings-init first.`);
    }
    return { utxo, ...decodeAdelantoSettings(utxo.output.plutusData!) };
  }

  async read(): Promise<AdelantoSettingsState> {
    return (await this.fetch()).state;
  }

  /** Propose new parameters. Returns the UNSIGNED tx and when it can be applied. */
  async propose(params: Params, now?: number): Promise<{ built: BuiltTx; applyAfter: number }> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const deployment = this.input.deployment;
    const timing = { validFrom, applyDelay: deployment.applyDelay, ttlMs: PROPOSE_TTL_MS };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(deployment),
      settingsUtxo: utxo,
      datum,
      newValue: settingsValueToData(params),
      proposeAuth: { kind: "key", hash: deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  /** Apply the pending proposal. Returns the UNSIGNED tx. */
  async apply(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const deployment = this.input.deployment;
    const parts = applyParts({
      script: settingsScriptFor(deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}
