import { applyAction, publicAdvance } from "@/lib/server/advances";
import { handle, json, readJson } from "@/lib/server/http";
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
 * Move an advance along: `{ action: "offer", tx, lenderAddress }`,
 * `{ action: "withdraw" }`, `{ action: "complete", txHash }` or `{ action: "cancel" }`.
 */
export function POST(request: Request, context: Context) {
  return handle(async () => {
    const { id } = await context.params;
    if (!isId(id)) throw new RequestError("No such advance", 404);
    const body = await readJson(request, MAX_OFFER_BYTES + 4_000);
    const advance = await update((data) => applyAction(data, id, body, Date.now()));
    return json({ advance: publicAdvance(advance) });
  });
}
