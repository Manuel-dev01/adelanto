import type { RequestAuth } from "adelanto-off-chain";

import type {
  AccountParamsJson,
  AccountRecord,
  AdvanceRecord,
  OfferTx,
  PublicConfig,
  TreasuryDeploymentJson,
  TreasuryRecord,
} from "./types";

// Calls to this app's API routes, from the browser. Reads are plain GETs; a
// change to the records is described here (`Change`), signed with the wallet
// of the party it belongs to (lib/sign.ts), then sent with `send`.

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
    cache: "no-store",
  });
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || body === null) {
    throw new Error(body?.error ?? `${url} answered ${response.status}`);
  }
  return body;
}

const post = <T>(url: string, body: unknown) =>
  call<T>(url, { method: "POST", body: JSON.stringify(body) });

let configPromise: Promise<PublicConfig> | null = null;

export function getConfig(): Promise<PublicConfig> {
  configPromise ??= call<PublicConfig>("/api/config").catch((error) => {
    configPromise = null;
    throw error;
  });
  return configPromise;
}

export async function listAccounts(owner?: string): Promise<AccountRecord[]> {
  const query = owner ? `?owner=${encodeURIComponent(owner)}` : "";
  return (await call<{ accounts: AccountRecord[] }>(`/api/accounts${query}`)).accounts;
}

/**
 * A change to the app's records, as the wallet signs it and the route checks
 * it: the action, the API path and the body (without `auth`), and how to read
 * the answer.
 */
export type Change<T> = {
  action: string;
  path: string;
  body: Record<string, unknown>;
  read: (answer: unknown) => T;
};

/** A change with the wallet's signature over it, ready to send. */
export type SignedChange<T> = Change<T> & { auth: RequestAuth };

export async function send<T>({ path, body, auth, read }: SignedChange<T>): Promise<T> {
  return read(await post<unknown>(path, { ...body, auth }));
}

/** A failure worth sending the same signed change again for: the request may not have arrived. */
export function retriable(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /answered 5\d\d|server is busy|timed? ?out|network|failed to fetch/i.test(message);
}

/**
 * `send`, tried again after a network or server failure, waiting `delays`
 * between tries. Other refusals are thrown at once. A signature is accepted
 * once, so a change the server did read is refused on a retry; the caller then
 * signs a new one.
 */
export async function sendWithRetry<T>(change: SignedChange<T>, delays: number[] = [1_500, 4_000]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(change);
    } catch (error) {
      if (attempt >= delays.length || !retriable(error)) throw error;
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
}

/** List a Pay Account (signed by its owner). */
export const registerAccount = (input: {
  params: AccountParamsJson;
  label?: string;
  openTxHash?: string;
}): Change<AccountRecord> => ({
  action: "register-account",
  path: "/api/accounts",
  body: input,
  read: (answer) => (answer as { account: AccountRecord }).account,
});

export async function listTreasuries(employer?: string): Promise<TreasuryRecord[]> {
  const query = employer ? `?employer=${encodeURIComponent(employer)}` : "";
  return (await call<{ treasuries: TreasuryRecord[] }>(`/api/treasuries${query}`)).treasuries;
}

/** List a treasury (signed by its employer). */
export const registerTreasury = (input: {
  deployment: TreasuryDeploymentJson;
  label?: string;
  createTxHash?: string;
}): Change<TreasuryRecord> => ({
  action: "register-treasury",
  path: "/api/treasuries",
  body: input,
  read: (answer) => (answer as { treasury: TreasuryRecord }).treasury,
});

export async function listAdvances(accountId?: string): Promise<AdvanceRecord[]> {
  const query = accountId ? `?account=${encodeURIComponent(accountId)}` : "";
  return (await call<{ advances: AdvanceRecord[] }>(`/api/advances${query}`)).advances;
}

const readAdvance = (answer: unknown) => (answer as { advance: AdvanceRecord }).advance;

/** Ask for an advance on an account (signed by its owner). */
export const requestAdvance = (accountId: string, principal: bigint): Change<AdvanceRecord> => ({
  action: "request-advance",
  path: "/api/advances",
  body: { accountId, principal: principal.toString() },
  read: readAdvance,
});

export async function getAdvance(id: string): Promise<{ advance: AdvanceRecord; offerTx: OfferTx | null }> {
  return call(`/api/advances/${encodeURIComponent(id)}`);
}

/** Move an advance along (signed by the worker or the lender, as the move requires). */
export const advanceAction = (
  id: string,
  body:
    | { action: "offer"; tx: unknown; lenderAddress: string; debt: string }
    | { action: "withdraw" }
    | { action: "complete"; txHash: string }
    | { action: "cancel" },
): Change<AdvanceRecord> => ({
  action: body.action,
  path: `/api/advances/${encodeURIComponent(id)}`,
  body,
  read: readAdvance,
});

// The demo wallet (when the server has one: config.demo). Each sends test
// money from a wallet the server holds; the request is signed like any change.

/** A demo-wallet transaction: submitted (fund, stream), or signed and offered (lend). */
export type DemoSent = { txHash: string };

/** Ask the demo wallet for test tUSD and tADA, sent to `address` (signed with its key). */
export const demoFund = (address: string): Change<DemoSent> => ({
  action: "demo-fund",
  path: "/api/demo/fund",
  body: { address },
  read: (answer) => answer as DemoSent,
});

/** Ask the demo wallet to stream test pay to a Pay Account (signed by its owner). */
export const demoStream = (accountId: string): Change<DemoSent> => ({
  action: "demo-stream",
  path: "/api/demo/stream",
  body: { accountId },
  read: (answer) => answer as DemoSent,
});

/** Ask the demo lender to fund an advance request (signed by the account's owner). */
export const demoLend = (advanceId: string): Change<DemoSent & { advance: AdvanceRecord }> => ({
  action: "demo-lend",
  path: "/api/demo/lend",
  body: { advanceId },
  read: (answer) => answer as DemoSent & { advance: AdvanceRecord },
});
