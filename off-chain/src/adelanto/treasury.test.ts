import {
  type Data,
  output,
  pubKeyAddress,
  serializeAddressObj,
  serializeData,
  TxBuildError,
  type UTxO,
} from "@meshsdk/core";
import {
  type DataCheck,
  dataCheckProblem,
  settingsDatumToData,
  vestingDatumToData,
  vestingScriptAddress,
  walletConfigToData,
} from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { type StreamInput, STREAM_MIN_LOVELACE, streamDatum, streamParts } from "./parts.js";
import {
  decodeMemberSettings,
  fundingFee,
  fundStreamParts,
  launchMemberSettingsParts,
  outputsValue,
  streamDatumCheck,
  TREASURY_MIN_LOVELACE,
  TREASURY_TOKEN_NAME,
  type TreasuryDeployment,
  treasuryContinuation,
  treasuryScripts,
  treasurySpendParts,
} from "./treasury.js";

// Offline: the treasury's scripts, its exact balancing and the parts of a
// funding transaction are pure. The devnet test runs them on chain.

const EMPLOYER = "e1".repeat(28);
const WORKER = "a1".repeat(28);
const ACCOUNT = "ac".repeat(28);
const POLICY = "07".repeat(28);
const NAME = "74555344";
const TUSD = POLICY + NAME;
const TX = "11".repeat(32);

const deployment: TreasuryDeployment = {
  settings: { seedUtxo: { txHash: TX, outputIndex: 0 }, authKeyHash: EMPLOYER, applyDelay: 0 },
  seedUtxo: { txHash: TX, outputIndex: 1 },
  employerKeyHash: EMPLOYER,
  maxFee: 3_000_000,
};
const scripts = treasuryScripts(deployment, 0);

function utxo(address: string, amount: Record<string, bigint>, index = 0): UTxO {
  return {
    input: { txHash: "22".repeat(32), outputIndex: index },
    output: {
      address,
      amount: Object.entries(amount).map(([unit, q]) => ({ unit, quantity: q.toString() })),
    },
  };
}

const walletUtxo = utxo(scripts.address, { lovelace: 20_000_000n, [scripts.nftUnit]: 1n, [TUSD]: 1_000n });
const settingsUtxo = utxo(scripts.settings.address, { lovelace: 2_000_000n }, 1);
const collateralUtxo = utxo(serializeAddressObj(pubKeyAddress(EMPLOYER), 0), { lovelace: 10_000_000n }, 2);

const stream: StreamInput = {
  accountHash: ACCOUNT,
  employerKey: EMPLOYER,
  policyId: POLICY,
  assetName: NAME,
  total: 600n,
  startTime: 1_000,
  endTime: 2_000,
  recoveryTime: 3_000,
  networkId: 0,
};

type Part = { kind: string; label?: string; output?: { address: string; amount: { coin?: string } } };
const flat = (parts: unknown): Part[] => (Array.isArray(parts) ? parts.flatMap(flat) : parts ? [parts as Part] : []);

/** Does `value` satisfy `check`? The semantics of `recipient_datum_check`, for Mesh `Data`. */
function satisfies(check: DataCheck, value: Data): boolean {
  switch (check.kind) {
    case "anything":
      return true;
    case "equals":
      return serializeData(check.value, "Mesh") === serializeData(value, "Mesh");
    case "oneOf":
      return check.values.some((v) => satisfies({ kind: "equals", value: v }, value));
    case "intBetween":
      return typeof value !== "object" && BigInt(value as number) >= BigInt(check.min) && BigInt(value as number) <= BigInt(check.max);
    case "bytesOfLength":
      return typeof value === "string" && value.length === check.length * 2;
    case "constr": {
      const c = value as { alternative?: number; fields?: Data[] };
      return (
        c.alternative === check.index &&
        c.fields?.length === check.fields.length &&
        check.fields.every((f, i) => satisfies(f, c.fields![i]!))
      );
    }
  }
}

describe("treasury scripts", () => {
  it("derives a wallet with three stateless spender scripts and open deposits", () => {
    expect(scripts.datum.depositors).toEqual([]);
    expect(scripts.datum.spenders.map((s) => s.data)).toEqual([0, 0, 0]);
    expect(new Set(scripts.datum.spenders.map((s) => s.scriptHash)).size).toBe(3);
    expect(scripts.nftUnit).toBe(scripts.walletHash + TREASURY_TOKEN_NAME);
    expect(scripts.address.startsWith("addr_test1")).toBe(true);
    expect(treasuryScripts(deployment, 0)).toEqual(scripts);
  });

  it("is a different wallet for another seed, and its scripts are pinned to it", () => {
    const other = treasuryScripts({ ...deployment, seedUtxo: { txHash: TX, outputIndex: 9 } }, 0);
    expect(other.walletHash).not.toBe(scripts.walletHash);
    expect(other.datum.spenders.map((s) => s.scriptHash)).not.toEqual(scripts.datum.spenders.map((s) => s.scriptHash));
  });

  it("changes the fee cap's script with the cap", () => {
    const other = treasuryScripts({ ...deployment, maxFee: 1_000_000 }, 0);
    expect(other.datum.spenders[2]!.scriptHash).not.toBe(scripts.datum.spenders[2]!.scriptHash);
    expect(other.datum.spenders[0]).toEqual(scripts.datum.spenders[0]);
  });
});

describe("stream datum check", () => {
  const check = streamDatumCheck(EMPLOYER);

  it("is satisfiable", () => {
    expect(dataCheckProblem(check)).toBeNull();
  });

  it("accepts the datum of a stream to a Pay Account locked by the employer", () => {
    expect(satisfies(check, vestingDatumToData(streamDatum(stream)))).toBe(true);
  });

  it("refuses another locker, a key beneficiary, or another shape", () => {
    expect(satisfies(check, vestingDatumToData(streamDatum({ ...stream, employerKey: WORKER })))).toBe(false);
    const toKey = { ...streamDatum(stream), beneficiary: { kind: "key" as const, hash: WORKER } };
    expect(satisfies(check, vestingDatumToData(toKey))).toBe(false);
    expect(satisfies(check, 0)).toBe(false);
  });
});

describe("treasury balancing", () => {
  it("sums the outputs of parts", () => {
    expect(outputsValue(streamParts(stream))).toEqual({ lovelace: STREAM_MIN_LOVELACE, [TUSD]: 600n });
  });

  it("refuses an output that leaves its lovelace to the builder", () => {
    expect(() => outputsValue(output({ address: vestingScriptAddress(0), value: { [TUSD]: 1n } }))).toThrow(/lovelace/);
  });

  it("keeps the rest, less the fee, and drops an emptied token", () => {
    const left = treasuryContinuation(walletUtxo, { lovelace: 2_000_000n, [TUSD]: 1_000n }, 500_000n);
    expect(left).toEqual([
      { unit: "lovelace", quantity: "17500000" },
      { unit: scripts.nftUnit, quantity: "1" },
    ]);
  });

  it("refuses to pay more than the treasury holds, or to leave it below its ada floor", () => {
    expect(() => treasuryContinuation(walletUtxo, { [TUSD]: 1_001n }, 0n)).toThrow(/holds 1000/);
    expect(() =>
      treasuryContinuation(walletUtxo, { lovelace: 20_000_000n - TREASURY_MIN_LOVELACE }, 1n),
    ).toThrow(/floor/);
  });
});

describe("funding a stream from the treasury", () => {
  const parts = flat(fundStreamParts({ scripts, walletUtxo, settingsUtxo, signers: [EMPLOYER], fee: 400_000n, collateralUtxo, stream }));
  const outputs = parts.filter((p) => p.kind === "output");

  it("pays exactly the stream that streamParts makes, plus the wallet continuation", () => {
    expect(outputs).toHaveLength(2);
    const [lock] = flat(streamParts(stream));
    expect(outputs).toContainEqual(lock);
    const wallet = outputs.find((p) => p.label === "wallet")!;
    expect(wallet.output!.address).toBe(scripts.address);
    expect(wallet.output!.amount.coin).toBe(String(20_000_000n - STREAM_MIN_LOVELACE - 400_000n));
  });

  it("runs the wallet's spend with every spender, the member's signature and collateral, and no validity", () => {
    expect(parts.filter((p) => p.kind === "withdrawal")).toHaveLength(3);
    expect(parts.filter((p) => p.kind === "spend")).toHaveLength(1);
    expect(parts.filter((p) => p.kind === "referenceInput")).toHaveLength(1);
    expect(parts.filter((p) => p.kind === "collateral")).toHaveLength(1);
    expect(parts.filter((p) => p.kind === "validity")).toHaveLength(0);
    expect(parts.filter((p) => p.kind === "guard")).toHaveLength(1);
  });

  it("refuses a stream larger than the treasury", () => {
    expect(() =>
      treasurySpendParts({ scripts, walletUtxo, settingsUtxo, signers: [EMPLOYER], fee: 0n, collateralUtxo, payouts: streamParts({ ...stream, total: 5_000n }) }),
    ).toThrow(/holds 1000/);
  });
});

describe("member settings", () => {
  it("decodes the members and threshold from the Settings datum", () => {
    const config = { members: [EMPLOYER, WORKER], threshold: 2 };
    const cbor = serializeData(
      settingsDatumToData({ current: walletConfigToData(config), next: null, nextApply: null }),
      "Mesh",
    );
    expect(decodeMemberSettings(cbor)).toEqual(config);
  });

  it("needs a threshold between 1 and the distinct members", () => {
    const p = { deployment: deployment.settings, seedUtxo: collateralUtxo, networkId: 0 };
    expect(() => launchMemberSettingsParts({ ...p, members: [EMPLOYER, EMPLOYER], threshold: 2 })).toThrow(/threshold/);
    expect(() => launchMemberSettingsParts({ ...p, members: [EMPLOYER], threshold: 0 })).toThrow(/threshold/);
    expect(launchMemberSettingsParts({ ...p, members: [EMPLOYER], threshold: 1 })).not.toHaveLength(0);
  });
});

describe("fundingFee", () => {
  const tooLow = (minFee: bigint) =>
    new TxBuildError("FEE_TOO_LOW", "fee too low", { details: { fee: 0n, minFee } });

  it("builds again with the minimum fee the builder reports", async () => {
    const fees: bigint[] = [];
    const built = await fundingFee(async (fee) => {
      fees.push(fee);
      if (fee < 412_000n) throw tooLow(412_000n);
      return { fee } as never;
    }, 3_000_000n);
    expect(fees).toEqual([0n, 412_000n]);
    expect(built).toEqual({ fee: 412_000n });
  });

  it("passes any other failure through (a refused spend fails evaluation)", async () => {
    const refused = new TxBuildError("EVALUATION_FAILED", "script failed", { details: undefined as never });
    await expect(fundingFee(async () => Promise.reject(refused), 3_000_000n)).rejects.toBe(refused);
  });

  it("refuses a fee above the cap", async () => {
    await expect(fundingFee(async () => Promise.reject(tooLow(3_000_001n)), 3_000_000n)).rejects.toThrow(/cap/);
  });
});
