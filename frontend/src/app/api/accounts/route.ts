import { deriveAccount, listAccounts } from "@/lib/server/accounts";
import { handle, json, readJson } from "@/lib/server/http";
import { LIMITS, RequestError, update } from "@/lib/server/store";
import { checkAccountParams, checkLabel, isHex } from "@/lib/validate";

// The Pay Account registry. An account's parameters (its seed among them) are
// needed to derive it, and nothing on chain indexes them, so the worker's
// browser registers them here after opening the account.

export const dynamic = "force-dynamic";

/** Every registered account, optionally only those of `?owner=<key hash>`. */
export function GET(request: Request) {
  return handle(async () => {
    const owner = new URL(request.url).searchParams.get("owner");
    const accounts = await listAccounts();
    return json({ accounts: owner ? accounts.filter((a) => a.params.owner === owner) : accounts });
  });
}

/** Register an account: `{ params, label?, openTxHash? }`. The id is derived here. */
export function POST(request: Request) {
  return handle(async () => {
    const body = (await readJson(request)) as Record<string, unknown> | null;
    const params = checkAccountParams(body?.params);
    if (!params.ok) throw new RequestError(params.error);
    const label = checkLabel(body?.label, "Pay Account");
    if (!label.ok) throw new RequestError(label.error);
    const openTxHash = body?.openTxHash;
    if (openTxHash !== undefined && !isHex(openTxHash, 32)) {
      throw new RequestError("openTxHash must be a 32-byte hash in hex");
    }
    const id = deriveAccount(params.value);
    const record = await update((data) => {
      const existing = data.accounts.find((a) => a.id === id);
      if (existing) return existing;
      if (data.accounts.length >= LIMITS.accounts) throw new RequestError("The registry is full", 507);
      const created = {
        id,
        label: label.value,
        params: params.value,
        createdAt: Date.now(),
        ...(openTxHash ? { openTxHash: openTxHash as string } : {}),
      };
      data.accounts.push(created);
      return created;
    });
    return json({ account: { ...record, source: "store" } }, 201);
  });
}
