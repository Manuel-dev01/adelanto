import {
  applyParamsToScript,
  builtinByteString,
  deserializeAddress,
  outputReference,
  type PlutusScript,
  resolveScriptHash,
  serializePlutusScript,
} from "@meshsdk/core";
import { vestingScriptAddress } from "@contracts-library/meshjs";

import { bundledBlueprint, findValidator } from "../blueprint.js";
import { ACCOUNT_TOKEN_NAME } from "./data.js";

// The `pay_account` script, read from the bundled blueprint (the only seam to
// the on-chain component) and applied to one account's parameters. Pure: no
// wallet or network access, so it is safe in a frontend.

/** Everything that determines one Pay Account (spec §3.1). */
export type AccountParams = {
  /** The worker's payment key hash. */
  owner: string;
  /** The UTxO spent when the account was opened. */
  seed: { txHash: string; outputIndex: number };
  /** The Settings NFT. */
  settingsPolicyId: string;
  settingsTokenName: string;
  /** The library's linear-vesting validator hash. */
  vestingHash: string;
};

/** A Pay Account's script and the identifiers derived from it. */
export type AccountScripts = {
  script: PlutusScript;
  /** Script hash: account id, NFT policy, stake credential. */
  hash: string;
  /** The state UTxO's address (no stake credential). */
  stateAddress: string;
  /** Full unit of the account NFT. */
  nftUnit: string;
};

/** Whether the bundled blueprint carries `pay_account`. */
export function hasPayAccount(): boolean {
  return (
    bundledBlueprint !== null &&
    bundledBlueprint.validators.some((v) => v.title.endsWith("pay_account.spend"))
  );
}

function payAccountCode(): string {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint bundled. Build the on-chain component first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  // A multivalidator: every handler shares one compiled script.
  return findValidator(bundledBlueprint, "pay_account.spend");
}

/** The library's linear-vesting validator hash (the same on every network). */
export function vestingHash(): string {
  const hash = deserializeAddress(vestingScriptAddress(0)).scriptHash;
  if (!hash) throw new Error("Cannot derive the vesting script hash");
  return hash;
}

/** Apply one account's parameters to `pay_account`. */
export function accountScripts(params: AccountParams, networkId: number): AccountScripts {
  const code = applyParamsToScript(
    payAccountCode(),
    [
      builtinByteString(params.owner),
      outputReference(params.seed.txHash, params.seed.outputIndex),
      builtinByteString(params.settingsPolicyId),
      builtinByteString(params.settingsTokenName),
      builtinByteString(params.vestingHash),
    ],
    "JSON",
  );
  const script: PlutusScript = { code, version: "V3" };
  const hash = resolveScriptHash(code, "V3");
  return {
    script,
    hash,
    stateAddress: serializePlutusScript(script, undefined, networkId).address,
    nftUnit: hash + ACCOUNT_TOKEN_NAME,
  };
}
