"use client";

import type { Change, SignedChange } from "./api";
import { loadChain } from "./chain";
import { errorMessage } from "./errors";
import type { ConnectedWallet } from "./wallet";

// Signing a change to the app's records with the connected wallet: CIP-30
// signData (a CIP-8 message) over the text adelanto-off-chain's signRequest
// writes. The wallet shows that text; it moves no funds and has no fee.

type DataSigning = { signData?: (address: string, payload: string) => Promise<{ key: string; signature: string }> };

/** Ask the wallet to sign `change`; throws a message fit to show when it does not. */
export async function signChange<T>(wallet: ConnectedWallet, change: Change<T>): Promise<SignedChange<T>> {
  const chain = await loadChain();
  const api = wallet.api as unknown as DataSigning;
  if (typeof api.signData !== "function") {
    throw new Error(`${wallet.name} cannot sign messages (CIP-30 signData), which this app needs to confirm changes`);
  }
  // CIP-30 takes the address as hex bytes or bech32; hex, as Mesh's BrowserWallet sends it.
  const addressHex = chain.mesh.cst.Address.fromBech32(wallet.address).toBytes();
  try {
    const auth = await chain.offchain.signRequest(
      (payload) => api.signData!(addressHex, payload),
      wallet.address,
      { action: change.action, target: change.path, body: change.body },
    );
    return { ...change, auth };
  } catch (error) {
    // CIP-30 DataSignError code 3 is UserDeclined.
    const declined =
      (error as { code?: unknown })?.code === 3 || /declin|reject|cancel|refus|denied/i.test(errorMessage(error));
    throw new Error(
      declined
        ? "You declined to sign the message, so nothing was changed."
        : `Your wallet could not sign the message: ${errorMessage(error)}`,
    );
  }
}
