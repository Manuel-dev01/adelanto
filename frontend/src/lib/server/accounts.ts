import {
  type AccountParams,
  accountScripts,
  hasPayAccount,
  settingsRefFor,
  vestingHash,
} from "adelanto-off-chain";

import type { AccountParamsJson, AccountRecord } from "../types";
import { checkAccountParams, checkLabel } from "../validate";
import { publicConfig } from "./config";
import { read, RequestError } from "./store";

// Pay Account derivation on the server, through the off-chain package: the id
// of an account is always computed from its parameters, never taken from a
// request.

/** Check that the parameters belong to this deployment and derive the id. */
export function deriveAccount(params: AccountParamsJson): string {
  if (!hasPayAccount()) {
    throw new RequestError("The off-chain package was built without pay_account. Run `just build`.", 503);
  }
  const config = publicConfig();
  const settings = settingsRefFor(config.settings, config.networkId);
  if (params.settingsPolicyId !== settings.policyId || params.settingsTokenName !== settings.tokenName) {
    throw new RequestError("This account is bound to another Settings instance than the one configured");
  }
  if (params.vestingHash !== vestingHash()) {
    throw new RequestError("This account names another vesting script than the library's");
  }
  return accountScripts(params as AccountParams, config.networkId).hash;
}

/** Accounts from ADELANTO_ACCOUNTS ({"name": AccountParams}); bad entries are skipped. */
function envAccounts(): AccountRecord[] {
  const raw = (process.env.ADELANTO_ACCOUNTS ?? "").trim();
  if (raw === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn("ADELANTO_ACCOUNTS is not valid JSON; ignored");
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
  return Object.entries(parsed).flatMap(([name, value]) => {
    const params = checkAccountParams(value);
    const label = checkLabel(name, "account");
    if (!params.ok || !label.ok) {
      console.warn(`ADELANTO_ACCOUNTS: skipped "${name}"`);
      return [];
    }
    try {
      const id = deriveAccount(params.value);
      return [{ id, label: label.value, params: params.value, source: "env" as const, createdAt: 0 }];
    } catch (error) {
      console.warn(`ADELANTO_ACCOUNTS: skipped "${name}": ${(error as Error).message}`);
      return [];
    }
  });
}

/** Every registered account: the store's, then those from the environment. */
export async function listAccounts(): Promise<AccountRecord[]> {
  const data = await read();
  const stored: AccountRecord[] = data.accounts.map((a) => ({ ...a, source: "store" }));
  const known = new Set(stored.map((a) => a.id));
  return [...stored, ...envAccounts().filter((a) => !known.has(a.id))];
}

export async function findAccount(id: string): Promise<AccountRecord | undefined> {
  return (await listAccounts()).find((a) => a.id === id);
}
