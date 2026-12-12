import { deriveAccount, listAccounts } from "@/lib/server/accounts";
import { handle, json } from "@/lib/server/http";
import { readSigned, requireSigner } from "@/lib/server/signed";
import { LIMITS, RequestError, update } from "@/lib/server/store";
import { checkAccountParams, checkLabel, isHex } from "@/lib/validate";

// The Pay Account registry. An account's parameters (its seed among them) are
// needed to derive it, and nothing on chain indexes them, so the worker's
// browser registers them here after opening the account, signed by the
// account's owner (see lib/server/signed.ts).

export const dynamic = "force-dynamic";

/** Every registered account, optionally only those of `?owner=<key hash>`. */
export function GET(request: Request) {
  return handle(async () => {
    const owner = new URL(request.url).searchParams.get("owner");
    const accounts = await listAccounts();
    return json({ accounts: owner ? accounts.filter((a) => a.params.owner === owner) : accounts });
  });
}

/** Register an account: `{ params, label?, openTxHash?, auth }`, signed by its owner. The id is derived here. */
export function POST(request: Request) {
  return handle(async () => {
    const { body, signer } = await readSigned(request, "/api/accounts", { action: "register-account" });
    const params = checkAccountParams(body.params);
    if (!params.ok) throw new RequestError(params.error);
    requireSigner(signer, [params.value.owner], "Only the account's owner can list it. Connect the wallet that opened it.");
    const label = checkLabel(body.label, "Pay Account");
    if (!label.ok) throw new RequestError(label.error);
    const openTxHash = body.openTxHash;
    if (openTxHash !== undefined && !isHex(openTxHash, 32)) {
      throw new RequestError("openTxHash must be a 32-byte hash in hex");
    }
    const id = deriveAccount(params.value);
    const record = await update((data) => {
      const existing = data.accounts.find((a) => a.id === id);
      if (existing) return existing;
      if (data.accounts.filter((a) => a.params.owner === params.value.owner).length >= LIMITS.accountsPerOwner) {
        throw new RequestError(`A wallet can list at most ${LIMITS.accountsPerOwner} Pay Accounts here`, 429);
      }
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
