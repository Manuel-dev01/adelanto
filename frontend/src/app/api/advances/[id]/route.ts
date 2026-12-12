import { findAccount } from "@/lib/server/accounts";
import { applyAction, checkOffer, MAX_OFFER_JSON, publicAdvance } from "@/lib/server/advances";
import { handle, json } from "@/lib/server/http";
import { paymentKeyHash, readSigned, requireSigner } from "@/lib/server/signed";
import { read, RequestError, update } from "@/lib/server/store";
import { isAddress, isId } from "@/lib/validate";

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
    const { body, signer } = await readSigned(request, `/api/advances/${id}`, { limit: MAX_OFFER_JSON + 6_000 });
    // An advance never changes account, so its owner can be read before the update.
    const stored = (await read()).advances.find((a) => a.id === id);
    if (stored === undefined) throw new RequestError("No such advance", 404);
    const account = await findAccount(stored.accountId);
    const owner = account?.params.owner ?? "";
    if (body.action === "offer") {
      // Only the offer's own lender gets its transaction read, and only a real,
      // lender-signed OpenAdvance for this account and request is taken.
      if (!isAddress(body.lenderAddress)) throw new RequestError("lenderAddress must be a bech32 address");
      requireSigner(
        signer,
        [paymentKeyHash(body.lenderAddress)],
        "An offer must be signed by the wallet that pays it (the key of lenderAddress)",
      );
      if (stored.status !== "requested") throw new RequestError(`This advance is ${stored.status}`, 409);
      if (account === undefined) throw new RequestError("This advance's account is not registered", 404);
      await checkOffer(stored, account, body);
    }
    const advance = await update((data) => applyAction(data, id, body, Date.now(), { signer: signer.keyHash, owner }));
    return json({ advance: publicAdvance(advance) });
  });
}
