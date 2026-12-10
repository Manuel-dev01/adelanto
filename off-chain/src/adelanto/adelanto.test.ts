import { pubKeyAddress, serializeAddressObj, serializeData, type UTxO } from "@meshsdk/core";
import { vestingDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  type AccountState,
  accountStateToData,
  decodeAccountState,
  decodeAdelantoSettings,
  decodeVestingDatum,
  type Params,
  settingsValueToData,
} from "./index.js";
import { planClaim, type Stream, streamDatum, unitOf } from "./parts.js";
import { accountScripts, hasPayAccount, vestingHash } from "./scripts.js";
import { settingsDatumToData } from "@contracts-library/meshjs";

// Offline: encoders, decoders, script derivation and the claim split are pure.

const OWNER = "a1".repeat(28);
const LENDER = "b2".repeat(28);
const POLICY = "07".repeat(28);
const NAME = "74555344";
// Test-network enterprise addresses for the two keys.
const OWNER_ADDRESS = serializeAddressObj(pubKeyAddress(OWNER), 0);
const LENDER_ADDRESS = serializeAddressObj(pubKeyAddress(LENDER, "c3".repeat(28)), 0);

const params: Params = {
  paused: false,
  maxAdvanceBps: 5000,
  feeBps: 200,
  streamPolicyId: POLICY,
  streamAssetName: NAME,
};

describe("Adelanto data", () => {
  it("round-trips an account state without a lien", () => {
    const state: AccountState = { ownerAddress: OWNER_ADDRESS, lien: null };
    const cbor = serializeData(accountStateToData(state), "Mesh");
    expect(decodeAccountState(cbor, 0)).toEqual(state);
  });

  it("round-trips an account state with a lien", () => {
    const state: AccountState = {
      ownerAddress: OWNER_ADDRESS,
      lien: {
        lenderKey: LENDER,
        lenderAddress: LENDER_ADDRESS,
        debt: 306_000_000n,
        policyId: POLICY,
        assetName: NAME,
      },
    };
    const cbor = serializeData(accountStateToData(state), "Mesh");
    expect(decodeAccountState(cbor, 0)).toEqual(state);
  });

  it.each([true, false])("round-trips Settings parameters (paused = %s)", (paused) => {
    const next = { ...params, paused, feeBps: 150 };
    const cbor = serializeData(
      settingsDatumToData({
        current: settingsValueToData(params),
        next: settingsValueToData(next),
        nextApply: 1_700_000_000_000,
      }),
      "Mesh",
    );
    expect(decodeAdelantoSettings(cbor).state).toEqual({
      params,
      pending: { params: next, applyAfter: 1_700_000_000_000 },
    });
  });

  it("decodes a library vesting datum, and nothing else", () => {
    const datum = streamDatum({
      accountHash: "d4".repeat(28),
      employerKey: OWNER,
      policyId: POLICY,
      assetName: NAME,
      total: 1_000n,
      startTime: 1_000,
      endTime: 2_000,
      recoveryTime: 3_000,
      networkId: 0,
    });
    expect(decodeVestingDatum(serializeData(vestingDatumToData(datum), "Mesh"))).toEqual(datum);
    expect(decodeVestingDatum(serializeData(42, "Mesh"))).toBeNull();
  });
});

describe("Pay Account scripts", () => {
  const accountParams = {
    owner: OWNER,
    seed: { txHash: "00".repeat(32), outputIndex: 0 },
    settingsPolicyId: "f6".repeat(28),
    settingsTokenName: "73657474696e6773",
    vestingHash: "e5".repeat(28),
  };

  it("derives the library vesting hash", () => {
    expect(vestingHash()).toMatch(/^[0-9a-f]{56}$/);
  });

  it.runIf(hasPayAccount())("gives each seed its own account", () => {
    const a = accountScripts(accountParams, 0);
    const b = accountScripts({ ...accountParams, seed: { ...accountParams.seed, outputIndex: 1 } }, 0);
    expect(a.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(a.nftUnit).toBe(`${a.hash}6163636f756e74`);
    expect(a.stateAddress.startsWith("addr_test")).toBe(true);
    expect(b.hash).not.toBe(a.hash);
  });
});

describe("planClaim (spec §8.6)", () => {
  const unit = unitOf(POLICY, NAME);
  const stream = (held: bigint): Stream => ({
    utxo: {
      input: { txHash: "22".repeat(32), outputIndex: 0 },
      output: {
        address: "addr_test1",
        amount: [
          { unit: "lovelace", quantity: "2000000" },
          { unit, quantity: held.toString() },
        ],
      },
    } as UTxO,
    datum: streamDatum({
      accountHash: "d4".repeat(28),
      employerKey: OWNER,
      policyId: POLICY,
      assetName: NAME,
      total: 1_000n,
      startTime: 0,
      endTime: 1_000,
      recoveryTime: 2_000,
      networkId: 0,
    }),
  });
  const asset = { policyId: POLICY, assetName: NAME };
  const withDebt = (debt: bigint): AccountState => ({
    ownerAddress: OWNER_ADDRESS,
    lien: { lenderKey: LENDER, lenderAddress: "addr_lender", debt, policyId: POLICY, assetName: NAME },
  });

  it("gives everything to the owner without a lien", () => {
    const plan = planClaim({ ownerAddress: OWNER_ADDRESS, lien: null }, [stream(1_000n)], 400, asset);
    expect(plan).toMatchObject({ claimed: 400n, repay: 0n, ownerShare: 400n });
  });

  it("repays part of the debt and keeps the lien", () => {
    const plan = planClaim(withDebt(306n), [stream(1_000n)], 100, asset);
    expect(plan).toMatchObject({ claimed: 100n, repay: 100n, ownerShare: 0n });
    expect(plan.next.lien?.debt).toBe(206n);
  });

  it("clears the lien on full repayment and pays the owner the rest", () => {
    const plan = planClaim(withDebt(306n), [stream(600n)], 900, asset);
    // 600 held, 100 must stay: 500 claimed, 306 repaid, 194 to the owner.
    expect(plan).toMatchObject({ claimed: 500n, repay: 306n, ownerShare: 194n });
    expect(plan.next.lien).toBeNull();
  });

  it("sums several streams", () => {
    const plan = planClaim(withDebt(10_000n), [stream(1_000n), stream(1_000n)], 250, asset);
    expect(plan).toMatchObject({ claimed: 500n, repay: 500n, ownerShare: 0n });
  });
});
