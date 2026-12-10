import {
  guard,
  type InputRef,
  mint,
  output,
  type PartEntry,
  referenceInput,
  spend,
  type UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";
import {
  assertValidBundle,
  claimParts as vestingClaimParts,
  lockParts,
  registerWithdrawalScript,
  requiredRemainder,
  vestedQuantity,
  type VestingDatum,
} from "@contracts-library/meshjs";

import {
  ACCOUNT_TOKEN_NAME,
  type AccountState,
  accountStateToData,
  accountTag,
  claimRedeemer,
  openAdvanceRedeemer,
  openRedeemer,
  type Params,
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

  // What a lender-triggered claim owes the owner: every asset released (the
  // stream ada above each continuation's floor included), less the repayment.
  const owed = releasedValue(p.streams, streamParts.flat());
  if (lien !== null) {
    const unit = unitOf(lien.policyId, lien.assetName);
    owed[unit] = (owed[unit] ?? 0n) - plan.repay;
  }
  const owedLovelace = owed.lovelace ?? 0n;
  delete owed.lovelace;
  const owedTokens = Object.fromEntries(Object.entries(owed).filter(([, q]) => q > 0n));
  const payOwner =
    lien !== null &&
    p.signer.role === "lender" &&
    (owedLovelace > 0n || Object.keys(owedTokens).length > 0);

  const parts: PartEntry[] = [
    spend.plutus({
      utxo: p.stateUtxo,
      script: p.account.script,
      redeemer: { data: claimRedeemer() },
      label: "state",
    }),
    output({
      address: p.stateUtxo.output.address,
      // A claim only shrinks the datum, so the state keeps exactly its ada
      // (a lender-triggered claim must not lower it).
      value: { lovelace: quantityOf(p.stateUtxo, "lovelace"), [p.account.nftUnit]: 1n },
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
    payOwner &&
      output({
        address: p.state.ownerAddress,
        // Up to 1 ada released is covered by the output's own minimum (always
        // above 1 ada for a tagged output); more is paid in full, and never
        // below a floor that safely meets that minimum.
        value:
          owedLovelace > ONE_ADA
            ? {
                lovelace: owedLovelace > OWNER_SHARE_FLOOR ? owedLovelace : OWNER_SHARE_FLOOR,
                ...owedTokens,
              }
            : owedTokens,
        datum: tag,
        label: "owner share",
      }),
    guard.pubKey({ keyHash: p.signer.keyHash }),
  ];
  return { parts, plan };
}

const ONE_ADA = 1_000_000n;
/** At or above the ledger minimum of a tagged owner-share output. */
const OWNER_SHARE_FLOOR = 1_500_000n;

/**
 * Value released by claiming `streams` with `claimParts`: what the streams
 * hold minus what their continuations (the output parts) hold, by unit.
 */
export function releasedValue(streams: Stream[], claimParts: Part[]): Record<string, bigint> {
  const total: Record<string, bigint> = {};
  const add = (unit: string, q: bigint) => {
    total[unit] = (total[unit] ?? 0n) + q;
  };
  for (const s of streams) {
    for (const a of s.utxo.output.amount) add(a.unit, BigInt(a.quantity));
  }
  for (const part of claimParts) {
    if (part.kind !== "output") continue;
    const amount = part.output.amount;
    if (amount.coin !== undefined) add("lovelace", -BigInt(amount.coin));
    for (const [policy, names] of Object.entries(amount.multiasset ?? {})) {
      for (const [name, q] of Object.entries(names as Record<string, string>)) {
        add(policy + name, -BigInt(q));
      }
    }
  }
  return total;
}

// ----------------------------------------------------------------- advance

/**
 * Does a stream count as collateral for an account owned by `ownerKey`?
 * Mirrors `rules.eligible_stream`: a real time window, a well-formed bundle,
 * and a locker other than the owner (a stream the owner funds and can recover
 * is no security).
 */
export function eligibleStream(datum: VestingDatum, ownerKey: string): boolean {
  if (datum.startTime >= datum.endTime) return false;
  if (datum.locker.kind === "key" && datum.locker.hash === ownerKey) return false;
  try {
    assertValidBundle(datum.vesting);
    return true;
  } catch {
    return false;
  }
}

/**
 * What a stream is worth as collateral at `now`: the part of the asset still
 * to vest, capped by what the UTxO really holds. Mirrors
 * `rules.stream_remaining`.
 */
export function streamRemaining(
  stream: Stream,
  policyId: string,
  assetName: string,
  now: number,
): bigint {
  const total =
    stream.datum.vesting.find((a) => a.policyId === policyId && a.assetName === assetName)
      ?.total ?? 0n;
  const left =
    total - vestedQuantity(total, stream.datum.startTime, stream.datum.endTime, now);
  const held = quantityOf(stream.utxo, unitOf(policyId, assetName));
  const capped = left < held ? left : held;
  return capped > 0n ? capped : 0n;
}

/** The account's collateral at `now`: `rules.collateral` over `streams`. */
export function collateralOf(
  streams: Stream[],
  ownerKey: string,
  policyId: string,
  assetName: string,
  now: number,
): bigint {
  return streams
    .filter((s) => eligibleStream(s.datum, ownerKey))
    .reduce((sum, s) => sum + streamRemaining(s, policyId, assetName, now), 0n);
}

/** Principal plus the fee, rounded up: `rules.advance_debt`. */
export function advanceDebt(principal: bigint, feeBps: number): bigint {
  const fee = (principal * BigInt(feeBps) + 9_999n) / 10_000n;
  return principal + fee;
}

/** `rules.within_limit`. */
export function withinLimit(debt: bigint, maxAdvanceBps: number, collateral: bigint): boolean {
  return debt * 10_000n <= BigInt(maxAdvanceBps) * collateral;
}

/** The largest principal whose debt is within the limit (0 if none is). */
export function maxPrincipal(collateral: bigint, params: Pick<Params, "maxAdvanceBps" | "feeBps">): bigint {
  const cap = (BigInt(params.maxAdvanceBps) * collateral) / 10_000n;
  // Debt is at least the principal, so the answer is at most `cap`; the
  // rounded-up fee can push the closed form one or two over, so step down.
  let p = (cap * 10_000n) / (10_000n + BigInt(params.feeBps));
  while (p < cap && withinLimit(advanceDebt(p + 1n, params.feeBps), params.maxAdvanceBps, collateral)) p += 1n;
  while (p > 0n && !withinLimit(advanceDebt(p, params.feeBps), params.maxAdvanceBps, collateral)) p -= 1n;
  return p;
}

/** The terms of an advance, as pay_account will check them. */
export type AdvancePlan = {
  collateral: bigint;
  debt: bigint;
  /** The largest principal these streams allow at `now`. */
  limit: bigint;
  next: AccountState;
};

export type AdvanceInput = {
  account: AccountScripts;
  stateUtxo: UTxO;
  state: AccountState;
  /** The account's streams, read (not spent) as collateral. */
  streams: Stream[];
  settingsUtxo: UTxO;
  params: Params;
  ownerKey: string;
  lender: { keyHash: string; address: string };
  principal: bigint;
  /** The validity range's lower bound: the on-chain "now". Use a slot start. */
  validFrom: number;
};

/** The terms of an advance (spec §4.4) without building anything. */
export function planAdvance(p: Omit<AdvanceInput, "account" | "stateUtxo" | "settingsUtxo">): AdvancePlan {
  const { streamPolicyId: policyId, streamAssetName: assetName } = p.params;
  const collateral = collateralOf(p.streams, p.ownerKey, policyId, assetName, p.validFrom);
  return {
    collateral,
    debt: advanceDebt(p.principal, p.params.feeBps),
    limit: maxPrincipal(collateral, p.params),
    next: {
      ...p.state,
      lien: {
        lenderKey: p.lender.keyHash,
        lenderAddress: p.lender.address,
        debt: advanceDebt(p.principal, p.params.feeBps),
        policyId,
        assetName,
      },
    },
  };
}

/**
 * Open an advance (spec §4.4): the lender pays the principal to the owner in
 * the stream asset, in an output tagged with the account id, and the state
 * takes a lien for principal plus fee. The streams and Settings are reference
 * inputs, never spent. Owner and lender both sign; the lender pays.
 */
export function openAdvanceParts(p: AdvanceInput): { parts: PartEntry[]; plan: AdvancePlan } {
  if (p.state.lien !== null) throw new Error("This account already has an open advance");
  if (p.params.paused) throw new Error("Advances are paused in Settings");
  if (p.principal <= 0n) throw new Error("The principal must be positive");
  if (p.lender.address === p.state.ownerAddress) {
    throw new Error("The lender must be paid at an address other than the owner's");
  }
  const plan = planAdvance(p);
  if (p.principal > plan.limit) {
    throw new Error(
      `A principal of ${p.principal} is over the limit of ${plan.limit} (collateral ${plan.collateral})`,
    );
  }
  const unit = unitOf(p.params.streamPolicyId, p.params.streamAssetName);
  const parts: PartEntry[] = [
    spend.plutus({
      utxo: p.stateUtxo,
      script: p.account.script,
      redeemer: {
        data: openAdvanceRedeemer(p.principal, p.lender.keyHash, p.lender.address),
      },
      label: "state",
    }),
    output({
      address: p.stateUtxo.output.address,
      value: { [p.account.nftUnit]: 1n },
      datum: { type: "inline", data: accountStateToData(plan.next) },
      label: "state",
    }),
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    p.streams.map((s) => referenceInput({ utxo: s.utxo, label: "stream" })),
    output({
      address: p.state.ownerAddress,
      value: { [unit]: p.principal },
      datum: { type: "inline", data: accountTag(p.account.hash) },
      label: "principal",
    }),
    validity({ from: p.validFrom }),
    guard.pubKey({ keyHash: p.ownerKey }),
    guard.pubKey({ keyHash: p.lender.keyHash }),
  ];
  return { parts, plan };
}

type Part = Exclude<PartEntry, false | null | undefined | readonly PartEntry[]>;

function flatten(entries: PartEntry): Part[] {
  if (entries === false || entries === null || entries === undefined) return [];
  if (Array.isArray(entries)) return (entries as PartEntry[]).flatMap(flatten);
  return [entries as Part];
}
