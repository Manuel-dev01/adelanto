import { findAccount } from "@/lib/server/accounts";
import { applyAction, publicAdvance } from "@/lib/server/advances";
import { handle, json } from "@/lib/server/http";
import { readSigned } from "@/lib/server/signed";
import { read, RequestError, update } from "@/lib/server/store";
import { isId, MAX_OFFER_BYTES } from "@/lib/validate";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** One advance, with the offered transaction (BuiltTx JSON) when there is one. */
export function GET(_request: Request, context: Context) {
  return handle(async () => {
    const { id } = await context.params;
    if (!isId(id)) throw new RequestError("No such advance", 404);
    const advance = (await read()).advances.find((a) => a.id === id);
    if (advance === undefined) throw new RequestError("No such advance", 404);
    return json({ advance: publicAdvance(advance), offerTx: advance.offerTx ?? null });
  });
}

/**
 * Move an advance along: `{ action: "offer", tx, lenderAddress, debt }`,
 * `{ action: "withdraw" }`, `{ action: "complete", txHash }` or `{ action: "cancel" }`,
 * each with `auth`, signed by the party the move belongs to (see applyAction).
 */
export function POST(request: Request, context: Context) {
  return handle(async () => {
    const { id } = await context.params;
    if (!isId(id)) throw new RequestError("No such advance", 404);
    const { body, signer } = await readSigned(request, `/api/advances/${id}`, { limit: MAX_OFFER_BYTES + 6_000 });
    // An advance never changes account, so its owner can be read before the update.
    const accountId = (await read()).advances.find((a) => a.id === id)?.accountId;
    const owner = accountId === undefined ? "" : ((await findAccount(accountId))?.params.owner ?? "");
    const advance = await update((data) => applyAction(data, id, body, Date.now(), { signer: signer.keyHash, owner }));
    return json({ advance: publicAdvance(advance) });
  });
}
