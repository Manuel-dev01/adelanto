// Wallet-signed requests to the web app's API (CIP-30 `signData`, a CIP-8
// COSE_Sign1 message). A change to the app's records (registering an account
// or a treasury, requesting, offering on or closing an advance) carries a
// short text the wallet shows and signs:
//
//   Adelanto: sign to confirm this request. It moves no funds.
//   action: offer
//   target: /api/advances/<id>
//   body: <sha-256 of the request body, as canonical JSON>
//   issued: <ISO time>
//   nonce: <16 random bytes, hex>
//
// The server rebuilds what it can (action, target, body hash), checks the
// time and the nonce, and checks the signature. This module is the format,
// shared by the browser, the server and the command line; it holds no keys.
// Runs anywhere with Web Crypto (browsers in a secure context, Node 22).

const HEADER = "Adelanto: sign to confirm this request. It moves no funds.";
const FIELDS = ["action", "target", "body", "issued", "nonce"] as const;

/** How far `issued` may be from the server's clock, either way. */
export const SIGNED_REQUEST_WINDOW_MS = 10 * 60_000;

export type RequestMessage = Record<(typeof FIELDS)[number], string>;

/** What travels with a signed request, as `auth` in its JSON body. */
export type RequestAuth = {
  /** The signed text (see `requestMessage`). */
  message: string;
  /** The bech32 address the wallet signed with. */
  address: string;
  /** CIP-8 COSE_Key and COSE_Sign1, hex, as `signData` returns them. */
  key: string;
  signature: string;
};

/** Signs hex bytes: a CIP-30 `signData` bound to one address. */
export type DataSigner = (payloadHex: string) => Promise<{ key: string; signature: string }>;

/** JSON with object keys sorted at every level: one text for one value. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export const utf8Hex = (text: string): string => toHex(new TextEncoder().encode(text));

/**
 * SHA-256 (hex) of a request body as canonical JSON. The body goes through a
 * JSON round trip first, so the sender hashes exactly what the server parses
 * (undefined fields dropped, and so on).
 */
export async function bodyHash(body: unknown): Promise<string> {
  const plain: unknown = JSON.parse(JSON.stringify(body ?? null));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(plain)));
  return toHex(new Uint8Array(digest));
}

export function requestMessage(fields: RequestMessage): string {
  return [HEADER, ...FIELDS.map((name) => `${name}: ${fields[name]}`)].join("\n");
}

/** The fields of a request message, or null when it is not one. */
export function parseRequestMessage(text: string): RequestMessage | null {
  const lines = text.split("\n");
  if (lines.length !== FIELDS.length + 1 || lines[0] !== HEADER) return null;
  const fields: Partial<RequestMessage> = {};
  for (const [i, name] of FIELDS.entries()) {
    const prefix = `${name}: `;
    const line = lines[i + 1]!;
    if (!line.startsWith(prefix)) return null;
    fields[name] = line.slice(prefix.length);
  }
  return fields as RequestMessage;
}

/** Sign a request to the app: `action` on `target` (the API path) with this body. */
export async function signRequest(
  sign: DataSigner,
  address: string,
  request: { action: string; target: string; body: unknown },
  now: number = Date.now(),
): Promise<RequestAuth> {
  const message = requestMessage({
    action: request.action,
    target: request.target,
    body: await bodyHash(request.body),
    issued: new Date(now).toISOString(),
    nonce: toHex(globalThis.crypto.getRandomValues(new Uint8Array(16))),
  });
  const { key, signature } = await sign(utf8Hex(message));
  return { message, address, key, signature };
}
