import { checkSignature, cst, deserializeAddress } from "@meshsdk/core";
import {
  bodyHash,
  parseRequestMessage,
  type RequestAuth,
  SIGNED_REQUEST_WINDOW_MS,
  utf8Hex,
} from "adelanto-off-chain";

import { isAddress, isHex } from "../validate";
import { readJson } from "./http";
import { LIMITS, RequestError, type StoreData, update } from "./store";

// Wallet-signed requests on the server. Every change to the records carries
// `auth`: a CIP-8 signature (CIP-30 signData) over a message naming the
// action, the API path and a hash of the rest of the body, issued within ten
// minutes of this server's clock, with a nonce that is accepted once. The
// format is adelanto-off-chain's signed-request; who may make each change is
// up to the route. A bad or stale signature answers 401, the wrong signer 403.

/** Who signed a request: the payment key hash of the signing key. */
export type Signer = { keyHash: string; nonce: string; expires: number };

const NONCE = /^[0-9a-f]{32,64}$/;

/** The payment key hash of a bech32 address, or "" when it has none (a script, or not an address). */
export function paymentKeyHash(address: string): string {
  try {
    return deserializeAddress(address).pubKeyHash ?? "";
  } catch {
    return "";
  }
}

function checkAuth(value: unknown): RequestAuth {
  if (value === undefined) {
    throw new RequestError("This change must be signed with your wallet. Reload the page and try again.", 401);
  }
  const { message, address, key, signature } = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  if (
    typeof message !== "string" ||
    message.length > 1_000 ||
    !isAddress(address) ||
    !isHex(key) ||
    key.length > 400 ||
    !isHex(signature) ||
    signature.length > 4_000
  ) {
    throw new RequestError("auth must be { message, address, key, signature } from the wallet's signData", 401);
  }
  return { message, address, key, signature };
}

/**
 * Check a request's signature against what it asks: `action` on `target`
 * with `body` (without `auth`). Answers the signer; the nonce is not spent yet.
 */
export async function verifySigned(
  auth: unknown,
  expected: { action: string; target: string; body: unknown },
  now: number,
): Promise<Signer> {
  const { message, address, key, signature } = checkAuth(auth);
  const fields = parseRequestMessage(message);
  if (fields === null) throw new RequestError("The signed message is not an Adelanto request", 401);
  if (fields.action !== expected.action || fields.target !== expected.target) {
    throw new RequestError(`The signed message is for another request (${fields.action} on ${fields.target})`, 401);
  }
  if (fields.body !== (await bodyHash(expected.body))) {
    throw new RequestError("The signed message does not match this request's details", 401);
  }
  const issued = Date.parse(fields.issued);
  if (!Number.isFinite(issued) || Math.abs(now - issued) > SIGNED_REQUEST_WINDOW_MS) {
    throw new RequestError(
      "The signed message has expired, or your computer's clock is off by more than 10 minutes. Try again.",
      401,
    );
  }
  if (!NONCE.test(fields.nonce)) throw new RequestError("The signed message has no valid nonce", 401);

  // The key must have signed this message, and be the address's payment key
  // (checkSignature alone also accepts the stake key of a base address).
  let keyHash: string;
  try {
    if (!(await checkSignature(utf8Hex(message), { key, signature }, address))) throw new Error("bad signature");
    keyHash = cst.Ed25519PublicKey.fromBytes(cst.getPublicKeyFromCoseKey(key)).hash().hex();
  } catch {
    throw new RequestError("The wallet signature is not valid for this request", 401);
  }
  if (keyHash !== paymentKeyHash(address)) {
    throw new RequestError("Sign with the payment key of your wallet's address", 401);
  }
  return { keyHash, nonce: fields.nonce, expires: issued + SIGNED_REQUEST_WINDOW_MS };
}

/**
 * Record a nonce as used, dropping those whose message has expired anyway.
 * A message is single use whatever the outcome of its request. Nonces are
 * kept per signing key, and each key may hold only LIMITS.noncesPerSigner
 * live ones, so no single key can fill the global table (and lock every
 * other user out) however many requests it signs.
 */
export function spendNonce(data: StoreData, signer: Signer, now: number): void {
  const nonces = (data.nonces ??= {});
  for (const [nonce, expires] of Object.entries(nonces)) if (expires < now) delete nonces[nonce];
  const key = `${signer.keyHash}:${signer.nonce}`;
  if (nonces[key] !== undefined) {
    throw new RequestError("This signed message was already used. Try again to sign a new one.", 401);
  }
  const prefix = `${signer.keyHash}:`;
  const live = Object.keys(nonces).filter((k) => k.startsWith(prefix)).length;
  if (live >= LIMITS.noncesPerSigner) {
    throw new RequestError("Too many signed changes from this wallet in the last few minutes. Wait a few minutes and try again.", 429);
  }
  if (Object.keys(nonces).length >= LIMITS.nonces) throw new RequestError("The server is busy. Try again.", 503);
  nonces[key] = signer.expires;
}

/**
 * Read a signed JSON request: its body without `auth`, and who signed it,
 * with the nonce spent. `action` defaults to the body's own `action` field.
 */
export async function readSigned(
  request: Request,
  target: string,
  options: { action?: string; limit?: number } = {},
): Promise<{ body: Record<string, unknown>; signer: Signer }> {
  const parsed = await readJson(request, options.limit);
  const { auth, ...body } = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>;
  const action = options.action ?? (typeof body.action === "string" ? body.action : "");
  const now = Date.now();
  const signer = await verifySigned(auth, { action, target, body }, now);
  await update((data) => spendNonce(data, signer, now));
  return { body, signer };
}

/** Refuse a signer who is not among `allowed` (key hashes). */
export function requireSigner(signer: Signer | string, allowed: readonly string[], refusal: string): void {
  const keyHash = typeof signer === "string" ? signer : signer.keyHash;
  if (keyHash === "" || !allowed.includes(keyHash)) throw new RequestError(refusal, 403);
}
