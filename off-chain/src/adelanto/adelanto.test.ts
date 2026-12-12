import { pubKeyAddress, serializeAddressObj, serializeData, type UTxO } from "@meshsdk/core";
import { claimParts, vestingDatumToData, vestingScriptAddress, type VestingDatum } from "@contracts-library/meshjs";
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
import {
  advanceDebt,
  claimableStreams,
  claimAccountParts,
  collateralOf,
  countsAsStream,
  MAX_CLAIM_STREAMS,
  maxPrincipal,
  openAdvanceParts,
  planAdvance,
  planClaim,
  releasedValue,
  selectClaimStreams,
  STREAM_MIN_LOVELACE,
  type Stream,
  streamDatum,
  unitOf,
  withinLimit,
} from "./parts.js";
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

  it("refuses vesting datums the validator would not read, or a number cannot hold", () => {
    const fields = (over: Record<number, unknown> = {}, extra: unknown[] = []) => {
      const base: unknown[] = [
        { alternative: 1, fields: ["d4".repeat(28)] },
        { alternative: 0, fields: [OWNER] },
        [{ alternative: 0, fields: [POLICY, NAME, 1_000] }],
        1_000,
        2_000,
        3_000,
      ];
      for (const [i, v] of Object.entries(over)) base[Number(i)] = v;
      return serializeData({ alternative: 0, fields: [...base, ...extra] } as never, "Mesh");
    };
    expect(decodeVestingDatum(fields())).not.toBeNull();
    expect(decodeVestingDatum(fields({}, [7]))).toBeNull(); // a seventh field
    expect(decodeVestingDatum(fields({ 0: { alternative: 2, fields: ["d4".repeat(28)] } }))).toBeNull();
    expect(decodeVestingDatum(fields({ 1: { alternative: 0, fields: ["ab"] } }))).toBeNull(); // not 28 bytes
    expect(decodeVestingDatum(fields({ 2: 5 }))).toBeNull(); // not a list
    expect(decodeVestingDatum(fields({ 2: [{ alternative: 0, fields: [POLICY, NAME] }] }))).toBeNull();
    expect(decodeVestingDatum(fields({ 3: 2n ** 60n }))).toBeNull(); // past a safe integer
    expect(decodeVestingDatum(fields({ 4: -1 }))).toBeNull();
    expect(
      decodeVestingDatum(serializeData({ alternative: 1, fields: [] } as never, "Mesh")),
    ).toBeNull();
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

describe("advance terms (spec §8.5)", () => {
  const EMPLOYER = "c3".repeat(28);
  const unit = unitOf(POLICY, NAME);
  const stream = (held: bigint, locker = EMPLOYER, total = 1_000n): Stream => ({
    utxo: {
      input: { txHash: "33".repeat(32), outputIndex: 0 },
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
      employerKey: locker,
      policyId: POLICY,
      assetName: NAME,
      total,
      startTime: 0,
      endTime: 1_000,
      recoveryTime: 2_000,
      networkId: 0,
    }),
  });
  const collateral = (streams: Stream[], now = 200) => collateralOf(streams, OWNER, POLICY, NAME, now);

  it("values a stream at what is still to vest", () => {
    expect(collateral([stream(1_000n)])).toBe(800n);
    expect(collateral([stream(1_000n), stream(1_000n)])).toBe(1_600n);
  });

  it("caps a stream at what it really holds", () => {
    expect(collateral([stream(300n)])).toBe(300n);
  });

  it("ignores streams the owner locked", () => {
    expect(collateral([stream(1_000n, OWNER)])).toBe(0n);
  });

  it("gives nothing for a fully vested stream", () => {
    expect(collateral([stream(1_000n)], 1_000)).toBe(0n);
  });

  it("rounds the fee up", () => {
    expect(advanceDebt(392n, 200)).toBe(400n);
    expect(advanceDebt(393n, 200)).toBe(401n);
    expect(advanceDebt(1n, 200)).toBe(2n);
    expect(advanceDebt(100n, 0)).toBe(100n);
  });

  it("finds the largest principal within the limit", () => {
    // 800 of collateral at 50% allows a debt of 400: 392 + 8.
    expect(maxPrincipal(800n, params)).toBe(392n);
    expect(maxPrincipal(0n, params)).toBe(0n);
    for (const c of [1n, 7n, 99n, 1_001n, 123_457n]) {
      const p = maxPrincipal(c, params);
      expect(withinLimit(advanceDebt(p, params.feeBps), params.maxAdvanceBps, c)).toBe(true);
      expect(withinLimit(advanceDebt(p + 1n, params.feeBps), params.maxAdvanceBps, c)).toBe(false);
    }
  });

  it("puts a lien for principal plus fee in the stream asset", () => {
    const plan = planAdvance({
      state: { ownerAddress: OWNER_ADDRESS, lien: null },
      streams: [stream(1_000n)],
      params,
      ownerKey: OWNER,
      lender: { keyHash: LENDER, address: LENDER_ADDRESS },
      principal: 392n,
      validFrom: 200,
    });
    expect(plan).toMatchObject({ collateral: 800n, debt: 400n, limit: 392n });
    expect(plan.next.lien).toEqual({
      lenderKey: LENDER,
      lenderAddress: LENDER_ADDRESS,
      debt: 400n,
      policyId: POLICY,
      assetName: NAME,
    });
  });
});

describe("releasedValue", () => {
  it("counts the stream ada above the continuation floor and the tokens released", () => {
    const unit = unitOf(POLICY, NAME);
    const s: Stream = {
      utxo: {
        input: { txHash: "44".repeat(32), outputIndex: 0 },
        output: {
          address: "addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq",
          amount: [
            { unit: "lovelace", quantity: "2300000" },
            { unit, quantity: "1000" },
          ],
        },
      } as UTxO,
      datum: streamDatum({
        accountHash: "d4".repeat(28),
        employerKey: "c3".repeat(28),
        policyId: POLICY,
        assetName: NAME,
        total: 1_000n,
        startTime: 0,
        endTime: 1_000,
        recoveryTime: 2_000,
        networkId: 0,
      }),
    };
    const partsAt = (now: number) =>
      [
        claimParts({
          vestingUtxo: s.utxo,
          datum: s.datum,
          validFrom: now,
          authorizer: { manual: true },
          minUtxoLovelace: STREAM_MIN_LOVELACE,
        }),
      ].flat(9) as Parameters<typeof releasedValue>[1];
    // Part way: 400 tUSD and the 0.3 ada above the 2 ada floor.
    expect(releasedValue([s], partsAt(400))).toEqual({ lovelace: 300_000n, [unit]: 400n });
    // Fully vested: no continuation, everything is released.
    expect(releasedValue([s], partsAt(1_000))).toEqual({ lovelace: 2_300_000n, [unit]: 1_000n });
  });
});

describe.runIf(hasPayAccount())("streams someone else locked (spec §7)", () => {
  const EMPLOYER = "c3".repeat(28);
  const unit = unitOf(POLICY, NAME);
  const asset = { policyId: POLICY, assetName: NAME };
  const account = accountScripts(
    {
      owner: OWNER,
      seed: { txHash: "00".repeat(32), outputIndex: 0 },
      settingsPolicyId: "f6".repeat(28),
      settingsTokenName: "73657474696e6773",
      vestingHash: vestingHash(),
    },
    0,
  );
  const T0 = 1_800_000_000_000;
  const DAY = 86_400_000;
  const NOW = T0 + 5 * DAY; // half way
  let n = 0;
  const datum = (over: Partial<VestingDatum> = {}): VestingDatum => ({
    beneficiary: { kind: "script", hash: account.hash },
    locker: { kind: "key", hash: EMPLOYER },
    vesting: [{ policyId: POLICY, assetName: NAME, total: 1_000n }],
    startTime: T0,
    endTime: T0 + 10 * DAY,
    recoveryTime: T0 + 40 * DAY,
    ...over,
  });
  const stream = (d: VestingDatum, tusd: bigint, extra: { unit: string; quantity: string }[] = []): Stream => ({
    utxo: {
      input: { txHash: (++n).toString(16).padStart(64, "0"), outputIndex: 0 },
      output: {
        address: vestingScriptAddress(0),
        amount: [
          { unit: "lovelace", quantity: "2000000" },
          ...(tusd > 0n ? [{ unit, quantity: tusd.toString() }] : []),
          ...extra,
        ],
        plutusData: serializeData(vestingDatumToData(d), "Mesh"),
      },
    } as UTxO,
    datum: d,
  });
  const stateUtxo = {
    input: { txHash: "ff".repeat(32), outputIndex: 0 },
    output: {
      address: account.stateAddress,
      amount: [
        { unit: "lovelace", quantity: "2000000" },
        { unit: account.nftUnit, quantity: "1" },
      ],
    },
  } as UTxO;
  const lien = (debt: bigint): AccountState => ({
    ownerAddress: OWNER_ADDRESS,
    lien: { lenderKey: LENDER, lenderAddress: LENDER_ADDRESS, debt, policyId: POLICY, assetName: NAME },
  });

  const good = stream(datum(), 1_000n); // releases 500 at NOW
  const junk = {
    // Datum total 1,000, holds none of it: on chain it releases nothing.
    underFunded: stream(datum({ locker: { kind: "key", hash: "99".repeat(28) } }), 0n),
    // Holds some, but less than the 500 its schedule must keep at NOW.
    short: stream(datum(), 300n),
    // A schedule the library refuses to claim.
    backwards: stream(datum({ startTime: T0 + 10 * DAY, endTime: T0 }), 1_000n),
    flat: stream(datum({ endTime: T0 }), 1_000n),
    // No stream asset at all: an ada-only bundle.
    noAsset: stream(datum({ vesting: [{ policyId: "", assetName: "", total: 2_000_000n }] }), 0n),
    // tUSD it does not list.
    unlisted: stream(datum({ vesting: [] }), 1_000n),
    // A bundle the validator refuses (an asset listed twice).
    badBundle: stream(
      datum({
        vesting: [
          { policyId: POLICY, assetName: NAME, total: 5n },
          { policyId: POLICY, assetName: NAME, total: 5n },
        ],
      }),
      10n,
    ),
  };
  const all = [good, ...Object.values(junk)];

  /** The UTxOs a claim's parts spend, as out refs. */
  const spentBy = (parts: unknown): string[] =>
    ([parts].flat(9) as { kind?: string; input?: { transaction_id: string; index: number } }[])
      .filter((p) => p && p.kind === "spend" && p.input !== undefined)
      .map((p) => `${p.input!.transaction_id}#${p.input!.index}`);
  const ref = (s: Stream) => `${s.utxo.input.txHash}#${s.utxo.input.outputIndex}`;

  it("counts only well-formed, funded streams of the stream asset", () => {
    expect(countsAsStream(good, asset, NOW)).toBe(true);
    for (const [name, s] of Object.entries(junk)) expect([name, countsAsStream(s, asset, NOW)]).toEqual([name, false]);
    // Under-funded only eases: once its schedule needs no more than it holds, a stream counts.
    expect(countsAsStream(junk.short, asset, T0 + 8 * DAY)).toBe(true);
    expect(claimableStreams(all, asset, NOW)).toEqual([good]);
  });

  it("plans the claim the validator expects, whatever junk names the account", () => {
    expect(planClaim({ ownerAddress: OWNER_ADDRESS, lien: null }, all, NOW, asset)).toMatchObject({
      claimed: 500n,
      ownerShare: 500n,
    });
    const plan = planClaim(lien(1_000n), all, NOW, asset);
    expect(plan).toMatchObject({ claimed: 500n, repay: 500n, ownerShare: 0n });
    expect(plan.next.lien?.debt).toBe(500n);
  });

  it.each(["owner", "lender"] as const)("never spends the junk in a claim (%s)", (role) => {
    const state = role === "owner" ? { ownerAddress: OWNER_ADDRESS, lien: null } : lien(300n);
    const run = () =>
      claimAccountParts({
        account,
        stateUtxo,
        state,
        streams: all,
        validFrom: NOW,
        signer: { role, keyHash: role === "owner" ? OWNER : LENDER },
        asset,
      });
    expect(run).not.toThrow();
    const { parts, plan, streams } = run();
    expect(streams).toEqual([good]);
    const spent = spentBy(parts);
    expect(spent).toContain(ref(good));
    for (const s of Object.values(junk)) expect(spent).not.toContain(ref(s));
    expect(plan.claimed).toBe(500n);
    if (role === "lender") expect(plan).toMatchObject({ repay: 300n, ownerShare: 200n });
  });

  it("does not let a negative release cancel a positive one", () => {
    // Even handed the under-funded stream directly, the plan never nets it off.
    expect(planClaim(lien(1_000n), [good, junk.underFunded, junk.short], NOW, asset).repay).toBe(500n);
  });

  describe("the per-claim stream cap", () => {
    // A stranger's tiny, fully vested streams: each one counts and releases 1.
    const tiny = () =>
      stream(
        datum({
          locker: { kind: "key", hash: "99".repeat(28) },
          vesting: [{ policyId: POLICY, assetName: NAME, total: 1n }],
          startTime: T0,
          endTime: T0 + 1,
        }),
        1n,
      );
    const spam = Array.from({ length: MAX_CLAIM_STREAMS + 3 }, tiny);
    const smaller = stream(datum({ vesting: [{ policyId: POLICY, assetName: NAME, total: 100n }] }), 100n); // releases 50

    it("spends the largest releases first, and leaves the rest for a later claim", () => {
      const all = [...spam, smaller, good];
      const { spend, later } = selectClaimStreams(all, asset, NOW);
      expect(spend).toHaveLength(MAX_CLAIM_STREAMS);
      expect(spend.slice(0, 2)).toEqual([good, smaller]);
      expect(later).toHaveLength(all.length - MAX_CLAIM_STREAMS);
      // The order given does not matter; ties break by out ref.
      expect(selectClaimStreams([...all].reverse(), asset, NOW)).toEqual({ spend, later });
      expect(spend.slice(2).map(ref)).toEqual(spam.slice(0, MAX_CLAIM_STREAMS - 2).map(ref));
    });

    it("plans what it spends, and says what waits", () => {
      const all = [...spam, smaller, good];
      const plan = planClaim({ ownerAddress: OWNER_ADDRESS, lien: null }, all, NOW, asset);
      expect(plan.claimed).toBe(500n + 50n + BigInt(MAX_CLAIM_STREAMS - 2));
      expect(plan.waiting).toEqual({ streams: 5, amount: 5n });
      expect(planClaim(lien(520n), all, NOW, asset)).toMatchObject({ repay: 520n, ownerShare: plan.claimed - 520n });
      // Nothing waits under the cap.
      expect(planClaim(lien(520n), [good], NOW, asset).waiting).toEqual({ streams: 0, amount: 0n });
    });

    it.each(["owner", "lender"] as const)("builds the claim it plans (%s)", (role) => {
      const all = [...spam, good];
      const state = role === "owner" ? { ownerAddress: OWNER_ADDRESS, lien: null } : lien(300n);
      const { parts, plan, streams } = claimAccountParts({
        account,
        stateUtxo,
        state,
        streams: all,
        validFrom: NOW,
        signer: { role, keyHash: role === "owner" ? OWNER : LENDER },
        asset,
      });
      expect(streams).toEqual(selectClaimStreams(all, asset, NOW).spend);
      const spent = spentBy(parts);
      expect(spent.filter((r) => r !== `${stateUtxo.input.txHash}#0`).sort()).toEqual(streams.map(ref).sort());
      expect(spent).toContain(ref(good));
      expect(plan).toEqual(planClaim(state, all, NOW, asset));
      expect(plan.waiting.streams).toBe(all.length - MAX_CLAIM_STREAMS);
    });

    it("takes a smaller cap when given one", () => {
      const all = [...spam, good];
      expect(selectClaimStreams(all, asset, NOW, 2).spend).toEqual([good, spam[0]]);
      const { streams } = claimAccountParts({
        account,
        stateUtxo,
        state: { ownerAddress: OWNER_ADDRESS, lien: null },
        streams: all,
        validFrom: NOW,
        signer: { role: "owner", keyHash: OWNER },
        asset,
        maxStreams: 1,
      });
      expect(streams).toEqual([good]);
    });
  });

  it("keeps the state's ada in an advance, raising it only when asked", () => {
    const advance = (stateLovelace?: bigint) => {
      const { parts } = openAdvanceParts({
        account,
        stateUtxo,
        state: { ownerAddress: OWNER_ADDRESS, lien: null },
        streams: [good],
        settingsUtxo: stateUtxo,
        params,
        ownerKey: OWNER,
        lender: { keyHash: LENDER, address: LENDER_ADDRESS },
        principal: 10n,
        validFrom: NOW,
        stateLovelace,
      });
      type AnyPart = { kind?: string; label?: string; output?: { amount: { coin?: string } } };
      const state = ([parts].flat(9) as AnyPart[]).find((p) => p.kind === "output" && p.label === "state");
      return BigInt(state!.output!.amount.coin!);
    };
    expect(advance()).toBe(2_000_000n);
    expect(advance(2_300_000n)).toBe(2_300_000n);
    expect(advance(1_000_000n)).toBe(2_000_000n);
  });

  it("leaves a stream that has not started alone", () => {
    const later = stream(datum({ startTime: NOW + DAY, endTime: NOW + 2 * DAY, recoveryTime: NOW + 30 * DAY }), 1_000n);
    expect(countsAsStream(later, asset, NOW)).toBe(true);
    expect(claimableStreams([good, later], asset, NOW)).toEqual([good]);
  });
});
