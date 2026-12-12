import type { AccountParamsJson, OfferTx, TreasuryDeploymentJson } from "./types";

// Input checks shared by the API routes (and their tests). Pure.

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const fail = <T>(error: string): Checked<T> => ({ ok: false, error });

export function isHex(value: unknown, bytes?: number): value is string {
  if (typeof value !== "string" || value.length % 2 !== 0) return false;
  if (bytes !== undefined && value.length !== bytes * 2) return false;
  return /^[0-9a-f]*$/.test(value);
}

/** A bech32 Shelley address (mainnet or test network). */
export function isAddress(value: unknown): value is string {
  return typeof value === "string" && /^addr(_test)?1[02-9ac-hj-np-z]{50,120}$/.test(value);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function checkAccountParams(value: unknown): Checked<AccountParamsJson> {
  if (!isObject(value)) return fail("params must be an object");
  const { owner, seed, settingsPolicyId, settingsTokenName, vestingHash } = value;
  if (!isHex(owner, 28)) return fail("params.owner must be a 28-byte key hash in lower-case hex");
  if (!isObject(seed)) return fail("params.seed must be an object");
  if (!isHex(seed.txHash, 32)) return fail("params.seed.txHash must be a 32-byte hash in lower-case hex");
  const index = seed.outputIndex;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 65535) {
    return fail("params.seed.outputIndex must be an integer from 0 to 65535");
  }
  if (!isHex(settingsPolicyId, 28)) return fail("params.settingsPolicyId must be a 28-byte policy id");
  if (!isHex(settingsTokenName) || settingsTokenName.length > 64) {
    return fail("params.settingsTokenName must be hex, at most 32 bytes");
  }
  if (!isHex(vestingHash, 28)) return fail("params.vestingHash must be a 28-byte script hash");
  return ok({
    owner,
    seed: { txHash: seed.txHash, outputIndex: index },
    settingsPolicyId,
    settingsTokenName,
    vestingHash,
  });
}

function checkOutRef(value: unknown, what: string): Checked<{ txHash: string; outputIndex: number }> {
  if (!isObject(value)) return fail(`${what} must be an object`);
  if (!isHex(value.txHash, 32)) return fail(`${what}.txHash must be a 32-byte hash in lower-case hex`);
  const index = value.outputIndex;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 65535) {
    return fail(`${what}.outputIndex must be an integer from 0 to 65535`);
  }
  return ok({ txHash: value.txHash, outputIndex: index });
}

/** Largest fee cap a treasury may be registered with: 10 ada. */
export const MAX_TREASURY_FEE = 10_000_000;

/** Largest apply delay of the members' Settings: 30 days. */
const MAX_APPLY_DELAY = 30 * 86_400_000;

export function checkTreasuryDeployment(value: unknown): Checked<TreasuryDeploymentJson> {
  if (!isObject(value)) return fail("deployment must be an object");
  const { settings, seedUtxo, employerKeyHash, maxFee } = value;
  if (!isObject(settings)) return fail("deployment.settings must be an object");
  const settingsSeed = checkOutRef(settings.seedUtxo, "deployment.settings.seedUtxo");
  if (!settingsSeed.ok) return fail(settingsSeed.error);
  if (!isHex(settings.authKeyHash, 28)) return fail("deployment.settings.authKeyHash must be a 28-byte key hash");
  const delay = settings.applyDelay;
  if (typeof delay !== "number" || !Number.isInteger(delay) || delay < 0 || delay > MAX_APPLY_DELAY) {
    return fail("deployment.settings.applyDelay must be milliseconds, at most 30 days");
  }
  const seed = checkOutRef(seedUtxo, "deployment.seedUtxo");
  if (!seed.ok) return fail(seed.error);
  if (!isHex(employerKeyHash, 28)) return fail("deployment.employerKeyHash must be a 28-byte key hash");
  if (settings.authKeyHash !== employerKeyHash) {
    return fail("the members' Settings must be owned by the employer");
  }
  if (typeof maxFee !== "number" || !Number.isInteger(maxFee) || maxFee <= 0 || maxFee > MAX_TREASURY_FEE) {
    return fail("deployment.maxFee must be lovelace, from 1 to 10 ada");
  }
  return ok({
    settings: { seedUtxo: settingsSeed.value, authKeyHash: settings.authKeyHash, applyDelay: delay },
    seedUtxo: seed.value,
    employerKeyHash,
    maxFee,
  });
}

/** A label: 1 to 40 printable characters. Defaults to `fallback`. */
export function checkLabel(value: unknown, fallback: string): Checked<string> {
  if (value === undefined || value === null || value === "") return ok(fallback);
  if (typeof value !== "string") return fail("label must be a string");
  const label = value.trim();
  if (label.length < 1 || label.length > 40 || /[\u0000-\u001f\u007f]/.test(label)) {
    return fail("label must be 1 to 40 printable characters");
  }
  return ok(label);
}

/** Largest amount accepted in a request (well above any test balance). */
export const MAX_AMOUNT = 10n ** 15n;

/** A positive whole amount, given as a decimal string or a safe integer. */
export function checkAmount(value: unknown, what = "amount"): Checked<bigint> {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== "string" || !/^[0-9]{1,16}$/.test(text)) {
    return fail(`${what} must be a whole number`);
  }
  const amount = BigInt(text);
  if (amount <= 0n) return fail(`${what} must be positive`);
  if (amount > MAX_AMOUNT) return fail(`${what} is too large`);
  return ok(amount);
}

/** Size limit of an offer transaction's JSON (the offer route's own cap, MAX_OFFER_JSON, is the same). */
export const MAX_OFFER_BYTES = 200_000;

/** A Mesh `BuiltTxJSON`, as `built.toJSON()` writes it. */
export function checkOfferTx(value: unknown): Checked<OfferTx> {
  if (!isObject(value)) return fail("tx must be an object (BuiltTx JSON)");
  if (value.kind !== "BuiltTx") return fail('tx.kind must be "BuiltTx"');
  if (typeof value.version !== "number") return fail("tx.version must be a number");
  if (!isHex(value.txHash, 32)) return fail("tx.txHash must be a 32-byte hash in hex");
  if (!isObject(value.built)) return fail("tx.built must be an object");
  if (JSON.stringify(value).length > MAX_OFFER_BYTES) return fail("tx is too large");
  return ok(value as OfferTx);
}

/** An id this app made: a UUID. */
export function isId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}

/**
 * The path segments of a provider request: letters, digits, `_`, `-` and `.`
 * only, never `.` or `..`, at most 8 segments. Null when any is refused.
 */
export function checkProviderPath(segments: readonly string[]): string | null {
  if (segments.length === 0 || segments.length > 8) return null;
  for (const s of segments) {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(s) || s === "." || s === "..") return null;
  }
  return segments.join("/");
}
