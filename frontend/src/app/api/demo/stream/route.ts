import { findAccount } from "@/lib/server/accounts";
import { requireDemo, streamToAccount } from "@/lib/server/demo";
import { handle, json } from "@/lib/server/http";
import { readSigned, requireSigner } from "@/lib/server/signed";
import { RequestError } from "@/lib/server/store";
import { isHex } from "@/lib/validate";

// "Start a demo pay stream": the demo wallet, as an employer, streams test
// pay to a Pay Account (see lib/server/demo.ts). Off when the server has no
// demo wallet.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** `{ accountId, auth }`, signed by the account's owner. */
export function POST(request: Request) {
  return handle(async () => {
    requireDemo();
    const { body, signer } = await readSigned(request, "/api/demo/stream", { action: "demo-stream" });
    const accountId = body.accountId;
    if (!isHex(accountId, 28)) throw new RequestError("accountId must be an account hash");
    const account = await findAccount(accountId);
    if (account === undefined) throw new RequestError("This account is not registered", 404);
    requireSigner(
      signer,
      [account.params.owner],
      "Only the account's owner can ask for a demo pay stream. Connect the wallet that owns this Pay Account.",
    );
    return json(await streamToAccount(account), 201);
  });
}
