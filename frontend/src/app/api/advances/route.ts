import { findAccount } from "@/lib/server/accounts";
import { createRequest, publicAdvance } from "@/lib/server/advances";
import { handle, json } from "@/lib/server/http";
import { readSigned, requireSigner } from "@/lib/server/signed";
import { read, RequestError, update } from "@/lib/server/store";
import { isHex } from "@/lib/validate";

export const dynamic = "force-dynamic";

/** Advance requests, newest first; `?account=<id>` for one account's. */
export function GET(request: Request) {
  return handle(async () => {
    const account = new URL(request.url).searchParams.get("account");
    const { advances } = await read();
    const list = advances
      .filter((a) => !account || a.accountId === account)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(publicAdvance);
    return json({ advances: list });
  });
}

/** Request an advance: `{ accountId, principal, auth }` (principal in tUSD units), signed by the account's owner. */
export function POST(request: Request) {
  return handle(async () => {
    const { body, signer } = await readSigned(request, "/api/advances", { action: "request-advance" });
    const accountId = body.accountId;
    if (!isHex(accountId, 28)) throw new RequestError("accountId must be an account hash");
    const account = await findAccount(accountId);
    if (account === undefined) throw new RequestError("This account is not registered", 404);
    requireSigner(
      signer,
      [account.params.owner],
      "Only the account's owner can ask for an advance on it. Connect the wallet that owns this Pay Account.",
    );
    const advance = await update((data) => createRequest(data, accountId, body.principal, Date.now()));
    return json({ advance: publicAdvance(advance) }, 201);
  });
}
