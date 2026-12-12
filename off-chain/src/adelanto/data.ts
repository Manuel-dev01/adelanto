import {
  type Data,
  deserializeDatum,
  mConStr0,
  mConStr1,
  serializeAddressObj,
} from "@meshsdk/core";
import { addressToData, type VestingDatum } from "@contracts-library/meshjs";

// Plutus data of the Adelanto protocol, mirroring on-chain/lib/adelanto/types.ak
// (spec/adelanto.md §3). Encoders take Mesh `Data`; decoders read an inline
// datum's CBOR. This module has no Node-only dependencies.
//
//   Params           = Constr 0 [Bool, Int, Int, ByteArray, ByteArray]
//   AdelantoSettings = Constr 0 [Params]
//   Lien             = Constr 0 [key, Address, Int, ByteArray, ByteArray]
//   AccountState     = Constr 0 [Address, Option<Lien>]
//   Open | Claim     = Constr 0 []
//   OpenAdvance      = Constr 1 [Int, key, Address]

/** Hex of "account", the asset name of the account NFT. */
export const ACCOUNT_TOKEN_NAME = "6163636f756e74";

/** Protocol parameters held in Settings. */
export type Params = {
  paused: boolean;
  maxAdvanceBps: number;
  feeBps: number;
  /** Policy id (hex) of the stream asset, "" for ada. */
  streamPolicyId: string;
  /** Asset name (hex) of the stream asset, "" for ada. */
  streamAssetName: string;
};

/** An open advance. Addresses are bech32. */
export type Lien = {
  lenderKey: string;
  lenderAddress: string;
  debt: bigint;
  policyId: string;
  assetName: string;
};

/** The account's state. `ownerAddress` is bech32. */
export type AccountState = {
  ownerAddress: string;
  lien: Lien | null;
};

const bool = (b: boolean): Data => (b ? mConStr1([]) : mConStr0([]));

export function paramsToData(p: Params): Data {
  return mConStr0([
    bool(p.paused),
    p.maxAdvanceBps,
    p.feeBps,
    p.streamPolicyId,
    p.streamAssetName,
  ]);
}

/** The Settings `current` value: `AdelantoSettings { params }`. */
export function settingsValueToData(p: Params): Data {
  return mConStr0([paramsToData(p)]);
}

export function lienToData(l: Lien): Data {
  return mConStr0([
    l.lenderKey,
    addressToData(l.lenderAddress),
    l.debt,
    l.policyId,
    l.assetName,
  ]);
}

export function accountStateToData(s: AccountState): Data {
  return mConStr0([
    addressToData(s.ownerAddress),
    s.lien === null ? mConStr1([]) : mConStr0([lienToData(s.lien)]),
  ]);
}

export const openRedeemer = (): Data => mConStr0([]);
export const claimRedeemer = (): Data => mConStr0([]);
export const withdrawRedeemer = (): Data => mConStr0([]);

export function openAdvanceRedeemer(
  principal: bigint,
  lenderKey: string,
  lenderAddress: string,
): Data {
  return mConStr1([principal, lenderKey, addressToData(lenderAddress)]);
}

/**
 * The inline datum every payment required by an account carries: its id
 * (the account script hash) as a byte string. See spec §5.2.
 */
export function accountTag(accountHash: string): Data {
  return accountHash;
}

// ---------------------------------------------------------------- decoding

/** Plutus data as `deserializeDatum` returns it (Mesh JSON form). */
type Json = {
  constructor?: number | bigint;
  fields?: Json[];
  bytes?: string;
  int?: number | bigint;
  list?: Json[];
};

function constr(value: Json | undefined, what: string): { index: number; fields: Json[] } {
  const index = value?.constructor;
  if (typeof index !== "number" && typeof index !== "bigint") {
    throw new Error(`Malformed ${what}: expected a constructor`);
  }
  return { index: Number(index), fields: value?.fields ?? [] };
}

function bytes(value: Json | undefined, what: string): string {
  if (typeof value?.bytes !== "string") throw new Error(`Malformed ${what}: expected bytes`);
  return value.bytes;
}

function int(value: Json | undefined, what: string): bigint {
  const n = value?.int;
  if (typeof n !== "number" && typeof n !== "bigint") {
    throw new Error(`Malformed ${what}: expected an integer`);
  }
  return BigInt(n);
}

function address(value: Json | undefined, networkId: number): string {
  // serializeAddressObj reads the same JSON shape deserializeDatum produces.
  return serializeAddressObj(value as never, networkId);
}

function decodeLien(value: Json, networkId: number): Lien {
  const { fields } = constr(value, "Lien");
  return {
    lenderKey: bytes(fields[0], "Lien.lender_key"),
    lenderAddress: address(fields[1], networkId),
    debt: int(fields[2], "Lien.debt"),
    policyId: bytes(fields[3], "Lien.policy"),
    assetName: bytes(fields[4], "Lien.name"),
  };
}

/** Decode an `AccountState` inline datum. */
export function decodeAccountState(datumCbor: string, networkId: number): AccountState {
  const { fields } = constr(deserializeDatum<Json>(datumCbor), "AccountState");
  const lien = constr(fields[1], "AccountState.lien");
  return {
    ownerAddress: address(fields[0], networkId),
    lien: lien.index === 0 ? decodeLien(lien.fields[0]!, networkId) : null,
  };
}

/** Decode the `AdelantoSettings` value from a Settings `current` field. */
export function decodeParams(value: Json): Params {
  const outer = constr(value, "AdelantoSettings");
  const { fields } = constr(outer.fields[0], "Params");
  const paused = constr(fields[0], "Params.paused").index;
  if (outer.index !== 0 || (paused !== 0 && paused !== 1)) {
    throw new Error("Settings value is not an AdelantoSettings record");
  }
  return {
    paused: paused === 1,
    maxAdvanceBps: Number(int(fields[1], "Params.max_advance_bps")),
    feeBps: Number(int(fields[2], "Params.fee_bps")),
    streamPolicyId: bytes(fields[3], "Params.stream_policy"),
    streamAssetName: bytes(fields[4], "Params.stream_name"),
  };
}

/** A constructor with exactly `index` and `arity` fields, as an Aiken record cast requires. */
function record(value: Json | undefined, what: string, arity: number, index = 0): Json[] {
  const c = constr(value, what);
  if (c.index !== index || !Array.isArray(value?.fields) || c.fields.length !== arity) {
    throw new Error(`Malformed ${what}: expected constructor ${index} with ${arity} fields`);
  }
  return c.fields;
}

/** Lower-case hex of exactly `bytes` bytes, or of at most `max` bytes. */
function hexOf(value: Json | undefined, what: string, size: { bytes?: number; max?: number }): string {
  const hex = bytes(value, what);
  const ok =
    /^([0-9a-f]{2})*$/.test(hex) &&
    (size.bytes === undefined || hex.length === size.bytes * 2) &&
    (size.max === undefined || hex.length <= size.max * 2);
  if (!ok) throw new Error(`Malformed ${what}`);
  return hex;
}

/** A POSIX time in ms that a JavaScript number holds exactly. */
function time(value: Json | undefined, what: string): number {
  const n = int(value, what);
  if (n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`Malformed ${what}: out of range`);
  return Number(n);
}

function decodeCredential(value: Json | undefined): VestingDatum["beneficiary"] {
  const { index } = constr(value, "Credential");
  if (index !== 0 && index !== 1) throw new Error("Malformed Credential: expected a key or a script");
  const [hash] = record(value, "Credential", 1, index);
  const hex = hexOf(hash, "Credential", { bytes: 28 });
  return index === 0 ? { kind: "key", hash: hex } : { kind: "script", hash: hex };
}

/**
 * Decode a library `VestingDatum` from an inline datum, or null when the datum
 * has another shape (anyone can send anything to the vesting address). Strict:
 * exactly the layout the library writes (constructor 0, six fields, 28-byte
 * credentials, `VestedAsset` records, times a number holds exactly), so a
 * datum the vesting validator would not read as a `VestingDatum` is never
 * taken for one. The schedule itself is judged by `countsAsStream`.
 */
export function decodeVestingDatum(datumCbor: string): VestingDatum | null {
  try {
    const fields = record(deserializeDatum<Json>(datumCbor), "VestingDatum", 6);
    const list = fields[2]?.list;
    if (!Array.isArray(list)) throw new Error("Malformed VestingDatum.vesting: expected a list");
    return {
      beneficiary: decodeCredential(fields[0]),
      locker: decodeCredential(fields[1]),
      vesting: list.map((entry) => {
        const asset = record(entry, "VestedAsset", 3);
        const policyId = hexOf(asset[0], "VestedAsset.policy", { max: 28 });
        if (policyId.length !== 0 && policyId.length !== 56) throw new Error("Malformed VestedAsset.policy");
        return {
          policyId,
          assetName: hexOf(asset[1], "VestedAsset.name", { max: 32 }),
          total: int(asset[2], "VestedAsset.total"),
        };
      }),
      startTime: time(fields[3], "start_time"),
      endTime: time(fields[4], "end_time"),
      recoveryTime: time(fields[5], "recovery_time"),
    };
  } catch {
    return null;
  }
}
