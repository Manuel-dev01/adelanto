import { publicConfig } from "@/lib/server/config";
import { fundWallet, requireDemo } from "@/lib/server/demo";
import { handle, json } from "@/lib/server/http";
import { paymentKeyHash, readSigned, requireSigner } from "@/lib/server/signed";
import { RequestError } from "@/lib/server/store";
import { isAddress } from "@/lib/validate";

// "Get test money": the demo wallet sends test tUSD and tADA to the signer
// (see lib/server/demo.ts). Off when the server has no demo wallet.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** `{ address, auth }`, signed with the payment key of `address`, which the test money goes to. */
export function POST(request: Request) {
  return handle(async () => {
    requireDemo();
    const { body, signer } = await readSigned(request, "/api/demo/fund", { action: "demo-fund" });
    const address = body.address;
    if (!isAddress(address)) throw new RequestError("address must be a bech32 address");
    if (address.startsWith("addr_test1") !== (publicConfig().networkId === 0)) {
      throw new RequestError("This address is for another network than this app");
    }
    requireSigner(signer, [paymentKeyHash(address)], "Sign with the wallet the test money goes to");
    return json(await fundWallet(address, signer.keyHash), 201);
  });
}
