import { findAccount } from "@/lib/server/accounts";
import { createRequest, publicAdvance } from "@/lib/server/advances";
import { handle, json, readJson } from "@/lib/server/http";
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

/** Request an advance: `{ accountId, principal }` (principal in tUSD units). */
export function POST(request: Request) {
  return handle(async () => {
    const body = (await readJson(request)) as Record<string, unknown> | null;
    const accountId = body?.accountId;
    if (!isHex(accountId, 28)) throw new RequestError("accountId must be an account hash");
    if ((await findAccount(accountId)) === undefined) {
      throw new RequestError("This account is not registered", 404);
    }
    const advance = await update((data) => createRequest(data, accountId, body?.principal, Date.now()));
    return json({ advance: publicAdvance(advance) }, 201);
  });
}
