import {
  guard,
  type InputRef,
  mint,
  output,
  type PartEntry,
  spend,
  type UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";
import {
  claimParts as vestingClaimParts,
  lockParts,
  registerWithdrawalScript,
  requiredRemainder,
  type VestingDatum,
} from "@contracts-library/meshjs";

import {
  ACCOUNT_TOKEN_NAME,
  type AccountState,
  accountStateToData,
  accountTag,
  claimRedeemer,
  openRedeemer,
  withdrawRedeemer,
} from "./data.js";
import type { AccountScripts } from "./scripts.js";

// Transaction parts of the Adelanto actions (spec §4), for a Mesh `TxBuilder`:
//
//   const built = await builder.build(openAccountParts({ ... }), { payer });
//
// The stream and claim parts wrap the contracts-library vesting builders
// (`lockParts`, `claimParts`); everything else is pay_account's own. Pure: no
// wallet or network access.

/** The Mesh unit of an asset: "lovelace" for ada, else policy id + name. */
export function unitOf(policyId: string, assetName: string): string {
  return policyId === "" ? "lovelace" : policyId + assetName;
}

/** Quantity of `unit` in a UTxO. */
export function quantityOf(utxo: UTxO, unit: string): bigint {
  return utxo.output.amount
    .filter((a) => a.unit === unit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

// -------------------------------------------------------------------- open

export type OpenAccountInput = {
  account: AccountScripts;
  /** The seed UTxO named in the account's parameters; spent here. */
  seedUtxo: InputRef;
  ownerKey: string;
  /** Where the worker is paid (bech32). */
  ownerAddress: string;
};

/**
 * Open a Pay Account (spec §4.1): spend the seed, mint the account NFT into
 * the state UTxO with no lien, and register the account's stake credential
 * so it can authorize vesting claims (library `registerWithdrawalScript`).
 */
export function openAccountParts(p: OpenAccountInput): PartEntry[] {
  return [
    spend.pubKey({ utxo: p.seedUtxo, label: "seed" }),
    mint.plutus({
      script: p.account.script,
      redeemer: { data: openRedeemer() },
      assets: { [ACCOUNT_TOKEN_NAME]: 1n },
    }),
    output({
      address: p.account.stateAddress,
      value: { [p.account.nftUnit]: 1n },
      datum: {
        type: "inline",
        data: accountStateToData({ ownerAddress: p.ownerAddress, lien: null }),
      },
      label: "state",
    }),
    registerWithdrawalScript(p.account.script),
    guard.pubKey({ keyHash: p.ownerKey }),
  ];
}

// ------------------------------------------------------------------ stream

/**
 * Ada floor of stream outputs and their continuations. The library's default
 * (1.5 ada) is below the ledger minimum for a token stream whose datum names
 * a script beneficiary, so the builder would refuse the output.
 */
export const STREAM_MIN_LOVELACE = 2_000_000n;

export type StreamInput = {
  /** The Pay Account hash: the stream's script beneficiary. */
  accountHash: string;
  /** The employer's key: the stream's locker. */
  employerKey: string;
  policyId: string;
  assetName: string;
  total: bigint;
  startTime: number;
  endTime: number;
  recoveryTime: number;
  networkId: number;
};

/** The vesting datum of a stream to a Pay Account. */
export function streamDatum(p: StreamInput): VestingDatum {
  return {
    beneficiary: { kind: "script", hash: p.accountHash },
    locker: { kind: "key", hash: p.employerKey },
    vesting: [{ policyId: p.policyId, assetName: p.assetName, total: p.total }],
    startTime: p.startTime,
    endTime: p.endTime,
    recoveryTime: p.recoveryTime,
  };
}

/** Stream pay to a Pay Account: the library's `lockParts`, unmodified. */
export function streamParts(p: StreamInput): PartEntry[] {
  return lockParts({
    datum: streamDatum(p),
    networkId: p.networkId,
    minUtxoLovelace: STREAM_MIN_LOVELACE,
  });
}

// ------------------------------------------------------------------- claim

/** A stream of the account, with its decoded datum. */
export type Stream = { utxo: UTxO; datum: VestingDatum };

/** How a claim is shared out (spec §8.6). */
export type ClaimPlan = {
  /** What leaves the streams, in the lien's asset (or the stream asset). */
  claimed: bigint;
  /** What goes to the lender. */
  repay: bigint;
  /** What the owner gets. */
  ownerShare: bigint;
  /** The state after the claim. */
  next: AccountState;
};

/** Quantity of `(policyId, assetName)` that must stay in a stream at `now`. */
function remainderOf(datum: VestingDatum, policyId: string, assetName: string, now: number): bigint {
  return (
    requiredRemainder(datum, now).find(
      (a) => a.policyId === policyId && a.assetName === assetName,
    )?.total ?? 0n
  );
}

/**
 * The claim's split, computed exactly as pay_account will: claimed is what
 * leaves the streams (held minus the library's required remainder at `now`),
 * repay is `min(claimed, debt)`, and the lien clears when the debt reaches 0.
 */
export function planClaim(
  state: AccountState,
  streams: Stream[],
  now: number,
  asset: { policyId: string; assetName: string },
): ClaimPlan {
  const { policyId, assetName } = state.lien ?? asset;
  const unit = unitOf(policyId, assetName);
  const claimed = streams.reduce(
    (sum, s) => sum + quantityOf(s.utxo, unit) - remainderOf(s.datum, policyId, assetName, now),
    0n,
  );
  const released = claimed > 0n ? claimed : 0n;
  if (state.lien === null) {
    return { claimed, repay: 0n, ownerShare: released, next: state };
  }
  const repay = released < state.lien.debt ? released : state.lien.debt;
  const left = state.lien.debt - repay;
  return {
    claimed,
    repay,
    ownerShare: released - repay,
    next: { ...state, lien: left === 0n ? null : { ...state.lien, debt: left } },
  };
}

export type ClaimInput = {
  account: AccountScripts;
  stateUtxo: UTxO;
  state: AccountState;
  streams: Stream[];
  /** The validity range's lower bound: the on-chain "now". Use a slot start. */
  validFrom: number;
  /** Who signs: the owner, or (with a lien) the lender. */
  signer: { role: "owner" | "lender"; keyHash: string };
  /** The stream asset, used when there is no lien. */
  asset: { policyId: string; assetName: string };
};

/**
 * Claim from a Pay Account's streams (spec §4.3). Each stream is claimed with
 * the library's `claimParts`, authorized by the account's withdraw-0, which is
 * added once for all of them; the state UTxO is spent alongside, and when
 * there is a lien the lender's repayment (and, if the lender signs, the
 * owner's share) go out in outputs tagged with the account id. What is left
 * goes to the payer's change.
 */
export function claimAccountParts(p: ClaimInput): { parts: PartEntry[]; plan: ClaimPlan } {
  const plan = planClaim(p.state, p.streams, p.validFrom, p.asset);
  const lien = p.state.lien;
  const tag = { type: "inline" as const, data: accountTag(p.account.hash) };

  if (p.signer.role === "lender" && lien === null) {
    throw new Error("Only the owner can claim from an account without a lien");
  }

  // The library builder adds a validity part per stream; this transaction
  // carries one, and the withdraw-0 is added once below (`manual: true`).
  const streamParts = p.streams.map((s) =>
    flatten(
      vestingClaimParts({
        vestingUtxo: s.utxo,
        datum: s.datum,
        validFrom: p.validFrom,
        authorizer: { manual: true },
        minUtxoLovelace: STREAM_MIN_LOVELACE,
      }),
    ).filter((part) => part.kind !== "validity"),
  );

  const parts: PartEntry[] = [
    spend.plutus({
      utxo: p.stateUtxo,
      script: p.account.script,
      redeemer: { data: claimRedeemer() },
      label: "state",
    }),
    output({
      address: p.stateUtxo.output.address,
      value: { [p.account.nftUnit]: 1n },
      datum: { type: "inline", data: accountStateToData(plan.next) },
      label: "state",
    }),
    withdrawal.plutus({
      script: p.account.script,
      redeemer: { data: withdrawRedeemer() },
      amount: 0n,
    }),
    streamParts,
    validity({ from: p.validFrom }),
    lien !== null &&
      plan.repay > 0n &&
      output({
        address: lien.lenderAddress,
        value: { [unitOf(lien.policyId, lien.assetName)]: plan.repay },
        datum: tag,
        label: "repayment",
      }),
    lien !== null &&
      p.signer.role === "lender" &&
      plan.ownerShare > 0n &&
      output({
        address: p.state.ownerAddress,
        value: { [unitOf(lien.policyId, lien.assetName)]: plan.ownerShare },
        datum: tag,
        label: "owner share",
      }),
    guard.pubKey({ keyHash: p.signer.keyHash }),
  ];
  return { parts, plan };
}

type Part = Exclude<PartEntry, false | null | undefined | readonly PartEntry[]>;

function flatten(entries: PartEntry): Part[] {
  if (entries === false || entries === null || entries === undefined) return [];
  if (Array.isArray(entries)) return (entries as PartEntry[]).flatMap(flatten);
  return [entries as Part];
}
