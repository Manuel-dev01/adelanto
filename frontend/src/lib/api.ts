import type {
  AccountParamsJson,
  AccountRecord,
  AdvanceRecord,
  OfferTx,
  PublicConfig,
  TreasuryDeploymentJson,
  TreasuryRecord,
} from "./types";

// Calls to this app's API routes, from the browser.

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

export async function registerAccount(input: {
  params: AccountParamsJson;
  label?: string;
  openTxHash?: string;
}): Promise<AccountRecord> {
  return (await post<{ account: AccountRecord }>("/api/accounts", input)).account;
}

export async function listTreasuries(employer?: string): Promise<TreasuryRecord[]> {
  const query = employer ? `?employer=${encodeURIComponent(employer)}` : "";
  return (await call<{ treasuries: TreasuryRecord[] }>(`/api/treasuries${query}`)).treasuries;
}

export async function registerTreasury(input: {
  deployment: TreasuryDeploymentJson;
  label?: string;
  createTxHash?: string;
}): Promise<TreasuryRecord> {
  return (await post<{ treasury: TreasuryRecord }>("/api/treasuries", input)).treasury;
}

export async function listAdvances(accountId?: string): Promise<AdvanceRecord[]> {
  const query = accountId ? `?account=${encodeURIComponent(accountId)}` : "";
  return (await call<{ advances: AdvanceRecord[] }>(`/api/advances${query}`)).advances;
}

export async function requestAdvance(accountId: string, principal: bigint): Promise<AdvanceRecord> {
  return (await post<{ advance: AdvanceRecord }>("/api/advances", { accountId, principal: principal.toString() }))
    .advance;
}

export async function getAdvance(id: string): Promise<{ advance: AdvanceRecord; offerTx: OfferTx | null }> {
  return call(`/api/advances/${encodeURIComponent(id)}`);
}

export async function advanceAction(
  id: string,
  body:
    | { action: "offer"; tx: unknown; lenderAddress: string; debt: string }
    | { action: "withdraw" }
    | { action: "complete"; txHash: string }
    | { action: "cancel" },
): Promise<AdvanceRecord> {
  return (await post<{ advance: AdvanceRecord }>(`/api/advances/${encodeURIComponent(id)}`, body)).advance;
}
