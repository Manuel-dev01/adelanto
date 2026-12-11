import { describe, expect, it } from "vitest";

import { formatAda, formatAmount, formatBps, parseAmount, percentOf } from "./format";
import {
  checkAccountParams,
  checkAmount,
  checkLabel,
  checkOfferTx,
  checkProviderPath,
  checkTreasuryDeployment,
  isAddress,
} from "./validate";

const PARAMS = {
  owner: "4c8389419f07e1733dceecd8fc84e95b4bd234227d332b09e6df231e",
  seed: { txHash: "5a4c585b0ab802b2dab1ff1379fa687a84ffb0ca9bdc464f6f6375bd801178a8", outputIndex: 0 },
  settingsPolicyId: "7f27c1de1d7b64da4df5ba4d29edf8cd4c04691a5f99931cc701b7ef",
  settingsTokenName: "73657474696e6773",
  vestingHash: "22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1",
};

describe("checkAccountParams", () => {
  it("accepts well-formed parameters and drops extra fields", () => {
    const result = checkAccountParams({ ...PARAMS, extra: "x" });
    expect(result).toEqual({ ok: true, value: PARAMS });
  });

  it.each([
    ["a short owner", { ...PARAMS, owner: "abcd" }],
    ["upper-case hex", { ...PARAMS, owner: PARAMS.owner.toUpperCase() }],
    ["a negative index", { ...PARAMS, seed: { ...PARAMS.seed, outputIndex: -1 } }],
    ["a fractional index", { ...PARAMS, seed: { ...PARAMS.seed, outputIndex: 1.5 } }],
    ["a path as token name", { ...PARAMS, settingsTokenName: "../../etc" }],
    ["no seed", { ...PARAMS, seed: undefined }],
  ])("refuses %s", (_name, value) => {
    expect(checkAccountParams(value).ok).toBe(false);
  });
});

describe("checkAmount", () => {
  it("accepts positive whole amounts", () => {
    expect(checkAmount("1000")).toEqual({ ok: true, value: 1000n });
    expect(checkAmount(42)).toEqual({ ok: true, value: 42n });
  });
  it.each(["0", "-5", "1.5", "1e3", "", "99999999999999999", 1.5])("refuses %s", (value) => {
    expect(checkAmount(value).ok).toBe(false);
  });
});

describe("checkLabel", () => {
  it("trims and defaults", () => {
    expect(checkLabel("  Ana  ", "x")).toEqual({ ok: true, value: "Ana" });
    expect(checkLabel(undefined, "Pay Account")).toEqual({ ok: true, value: "Pay Account" });
  });
  it("refuses control characters and long labels", () => {
    expect(checkLabel("a\nb", "x").ok).toBe(false);
    expect(checkLabel("a".repeat(41), "x").ok).toBe(false);
  });
});

describe("checkOfferTx", () => {
  const tx = { kind: "BuiltTx", version: 1, txHash: "ab".repeat(32), built: {} };
  it("accepts BuiltTx JSON", () => expect(checkOfferTx(tx).ok).toBe(true));
  it("refuses other shapes", () => {
    expect(checkOfferTx({ ...tx, kind: "Other" }).ok).toBe(false);
    expect(checkOfferTx({ ...tx, txHash: "zz" }).ok).toBe(false);
    expect(checkOfferTx({ ...tx, built: { blob: "x".repeat(700_000) } }).ok).toBe(false);
  });
});

describe("checkProviderPath", () => {
  it("joins plain segments", () => {
    expect(checkProviderPath(["tip"])).toBe("tip");
    expect(checkProviderPath(["blocks", "latest"])).toBe("blocks/latest");
  });
  it("refuses traversal and odd characters", () => {
    expect(checkProviderPath([".."])).toBeNull();
    expect(checkProviderPath(["a", "."])).toBeNull();
    expect(checkProviderPath(["a b"])).toBeNull();
    expect(checkProviderPath(["http:", "", "evil.com"])).toBeNull();
    expect(checkProviderPath([])).toBeNull();
  });
});

describe("isAddress", () => {
  it("accepts bech32 addresses only", () => {
    expect(isAddress("addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq")).toBe(true);
    expect(isAddress("604c8389419f07e1733dceecd8fc84e95b4bd234227d332b09e6df231e")).toBe(false);
  });
});

describe("format", () => {
  it("groups thousands", () => {
    expect(formatAmount(1234567n)).toBe("1,234,567");
    expect(formatAmount(-1000n)).toBe("-1,000");
    expect(formatAmount(12n)).toBe("12");
  });
  it("shows ada with two decimals", () => {
    expect(formatAda(12_345_678n)).toBe("12.35");
    expect(formatAda(1_000_000_000n)).toBe("1,000.00");
  });
  it("shows basis points as percent", () => {
    expect(formatBps(5000)).toBe("50%");
    expect(formatBps(250)).toBe("2.5%");
  });
  it("parses typed amounts", () => {
    expect(parseAmount("1,000")).toBe(1000n);
    expect(parseAmount("0")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
  });
  it("bounds percentages", () => {
    expect(percentOf(5n, 10n)).toBe(50);
    expect(percentOf(5n, 0n)).toBe(0);
    expect(percentOf(20n, 10n)).toBe(100);
  });
});

const EMPLOYER = "da2f4d55403a234d4ac9c1b5aece56fff876de79382fca0e05f16b43";
const TREASURY = {
  settings: {
    seedUtxo: { txHash: "5a4c585b0ab802b2dab1ff1379fa687a84ffb0ca9bdc464f6f6375bd801178a8", outputIndex: 0 },
    authKeyHash: EMPLOYER,
    applyDelay: 0,
  },
  seedUtxo: { txHash: "6e64e5150000000000000000000000000000000000000000000000000000beef", outputIndex: 1 },
  employerKeyHash: EMPLOYER,
  maxFee: 3_000_000,
};

describe("checkTreasuryDeployment", () => {
  it("accepts a well-formed deployment and drops extra fields", () => {
    expect(checkTreasuryDeployment({ ...TREASURY, extra: 1 })).toEqual({ ok: true, value: TREASURY });
  });

  it.each([
    ["a short employer key", { ...TREASURY, employerKeyHash: "abcd" }],
    ["members owned by someone else", { ...TREASURY, settings: { ...TREASURY.settings, authKeyHash: "00".repeat(28) } }],
    ["a fee cap above 10 ada", { ...TREASURY, maxFee: 10_000_001 }],
    ["a zero fee cap", { ...TREASURY, maxFee: 0 }],
    ["a fractional fee cap", { ...TREASURY, maxFee: 1.5 }],
    ["a negative apply delay", { ...TREASURY, settings: { ...TREASURY.settings, applyDelay: -1 } }],
    ["a bad seed hash", { ...TREASURY, seedUtxo: { txHash: "zz", outputIndex: 0 } }],
    ["no members' Settings", { ...TREASURY, settings: undefined }],
  ])("refuses %s", (_name, value) => {
    expect(checkTreasuryDeployment(value).ok).toBe(false);
  });
});
