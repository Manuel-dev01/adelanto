import { cst, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { toBech32Address, walletKeyHash } from "./client.js";

// A CIP-30 wallet gives its change address as hex bytes; a Mesh wallet in
// bech32. Both must give the same key hash and a bech32 address.

const KEY = "4c8389419f07e1733dceecd8fc84e95b4bd234227d332b09e6df231e";
const BECH32 = serializeAddressObj(pubKeyAddress(KEY, "c3".repeat(28)), 0);
const HEX = cst.Address.fromBech32(BECH32).toBytes();

describe("walletKeyHash", () => {
  it("reads a bech32 change address", async () => {
    const result = await walletKeyHash({ getChangeAddress: async () => BECH32 });
    expect(result).toEqual({ keyHash: KEY, address: BECH32 });
  });

  it("reads a CIP-30 hex change address and answers in bech32", async () => {
    const result = await walletKeyHash({ getChangeAddress: async () => HEX });
    expect(result).toEqual({ keyHash: KEY, address: BECH32 });
  });

  it("leaves bech32 untouched", () => {
    expect(toBech32Address(BECH32)).toBe(BECH32);
    expect(toBech32Address(HEX)).toBe(BECH32);
  });
});
