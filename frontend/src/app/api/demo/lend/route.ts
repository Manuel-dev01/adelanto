import { findAccount } from "@/lib/server/accounts";
import { lendOnRequest, requireDemo } from "@/lib/server/demo";
import { handle, json } from "@/lib/server/http";
import { readSigned } from "@/lib/server/signed";
import { RequestError } from "@/lib/server/store";
import { isId } from "@/lib/validate";

// "Ask the demo lender": the demo wallet funds an open advance request as a
// lender would, and its offer is recorded for the worker to approve (see
// lib/server/demo.ts). Off when the server has no demo wallet.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** `{ advanceId, auth }`, signed by the owner of the advance's account. Answers the advance, now offered. */
export function POST(request: Request) {
  return handle(async () => {
    requireDemo();
    const { body, signer } = await readSigned(request, "/api/demo/lend", { action: "demo-lend" });
    if (!isId(body.advanceId)) throw new RequestError("No such advance", 404);
    return json(await lendOnRequest(body.advanceId, signer.keyHash, findAccount), 201);
  });
}
