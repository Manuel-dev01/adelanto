import { bundledBlueprint } from "./blueprint.generated.js";

// The on-chain blueprint, bundled in at build time from ../blueprint/plutus.json
// (see scripts/bundle-blueprint.mjs), so the package always carries its
// validators and consumers never supply them. No Node-only dependencies.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by the on-chain `aiken build`. Only
 * the fields this library reads are named.
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/**
 * The compiled code of a validator. Aiken prefixes titles with their module
 * name (e.g. "pay_account.pay_account.spend"); this matches on the
 * "<validator>.<purpose>" suffix so the lookup does not depend on the file name.
 */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}
