import {
  guard,
  mint,
  type NativeScript,
  type PartEntry,
  resolveNativeScriptHash,
} from "@meshsdk/core";

// tUSD: a TEST token standing in for a stablecoin on the devnet and preprod.
// It has no value and no issuer behind it: anyone holding the admin key can
// mint any amount. Its policy is a native script that requires the admin
// key's signature.

/** Hex of "tUSD". */
export const TEST_USD_NAME = "74555344";

/** The native-script policy of the test token, controlled by `adminKeyHash`. */
export function testUsdPolicy(adminKeyHash: string): { script: NativeScript; policyId: string } {
  const script: NativeScript = { type: "sig", keyHash: adminKeyHash };
  return { script, policyId: resolveNativeScriptHash(script) };
}

/** Mint `amount` tUSD to the payer's change (the admin signs). */
export function mintTestUsdParts(adminKeyHash: string, amount: bigint): PartEntry[] {
  const { script } = testUsdPolicy(adminKeyHash);
  return [
    mint.native({ script, assets: { [TEST_USD_NAME]: amount } }),
    guard.pubKey({ keyHash: adminKeyHash }),
  ];
}
