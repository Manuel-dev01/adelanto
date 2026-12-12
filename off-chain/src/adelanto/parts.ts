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
  /**
   * Claimable streams this claim leaves for a later one (over
   * `MAX_CLAIM_STREAMS`), and what they would release now. A later claim
   * takes them.
   */
  waiting: { streams: number; amount: bigint };
};

/**
 * The most streams one claim spends. Each spent stream runs the vesting
 * validator once and grows pay_account's per-stream checks, so a claim of
 * every stream at once can go over a transaction's execution budget; anyone
 * can add streams to an account, so without a cap a few tiny ones would block
 * withdrawals and the keeper. Measured on a devnet with the real scripts (see
 * adelanto.integration.test.ts), with small single-asset streams of distinct
 * datums: a lender-triggered claim, the costlier kind, fits 16 under the
 * devnet's 16.5M memory units (about 17 under preprod's 17.5M), an owner claim
 * 23 or more. At 8, a lender claim uses about 7M memory and 3.4G steps, under
 * half the budget, which leaves room for heavier streams.
 */
export const MAX_CLAIM_STREAMS = 8;

/** Quantity of `(policyId, assetName)` that must stay in a stream at `now`. */
function remainderOf(datum: VestingDatum, policyId: string, assetName: string, now: number): bigint {
  return (
    requiredRemainder(datum, now).find(
      (a) => a.policyId === policyId && a.assetName === assetName,
    )?.total ?? 0n
  );
}

/** The asset a stream must carry to count: the lien's, else the Settings stream asset. */
export type StreamAsset = { policyId: string; assetName: string };

/** What a UTxO holds by unit, or null when an amount is not a whole quantity. */
function heldValue(utxo: UTxO): Map<string, bigint> | null {
  const held = new Map<string, bigint>();
  for (const { unit, quantity } of utxo.output.amount) {
    if (typeof unit !== "string" || typeof quantity !== "string" || !/^\d+$/.test(quantity)) return null;
    held.set(unit, (held.get(unit) ?? 0n) + BigInt(quantity));
  }
  return held;
}

/**
 * Does a vesting UTxO naming the account count as one of its streams at `now`?
 * Anyone can lock anything naming an account (spec §7), so only a stream a
 * claim can safely spend counts, for the claim, the figures shown and the
 * keeper alike:
 *
 *   - its schedule is real (start < end) and its bundle well formed, as the
 *     vesting validator requires on a claim (a malformed one fails the claim);
 *   - its bundle lists `asset` and the UTxO holds some of it;
 *   - every quantity is whole, and the UTxO holds at least the library's
 *     required remainder of every listed asset at `now`. An under-funded
 *     stream would make the claim top its continuation up from the claimer's
 *     own funds (on chain such a stream releases nothing).
 *
 * Datum shape is `decodeVestingDatum`'s, which is strict. Being under-funded
 * only eases with time, so a stream that counts at `now` counts later too.
 */
export function countsAsStream(stream: Stream, asset: StreamAsset, now: number): boolean {
  const { datum, utxo } = stream;
  if (!(datum.startTime < datum.endTime)) return false;
  try {
    assertValidBundle(datum.vesting);
  } catch {
    return false;
  }
  if (!datum.vesting.some((a) => a.policyId === asset.policyId && a.assetName === asset.assetName)) {
    return false;
  }
  const held = heldValue(utxo);
  if (held === null || (held.get(unitOf(asset.policyId, asset.assetName)) ?? 0n) <= 0n) return false;
  return requiredRemainder(datum, now).every(
    (r) => (held.get(unitOf(r.policyId, r.assetName)) ?? 0n) >= r.total,
  );
}

/** What a claim at `now` releases of `asset` from one stream, never below 0. */
export function streamRelease(stream: Stream, asset: StreamAsset, now: number): bigint {
  const { policyId, assetName } = asset;
  const q =
    quantityOf(stream.utxo, unitOf(policyId, assetName)) - remainderOf(stream.datum, policyId, assetName, now);
  return q > 0n ? q : 0n;
}

/**
 * Every stream a claim at `now` could spend, in the order claims take them:
 * those that count (`countsAsStream`) and release some of `asset`, the largest
 * release first, ties by out ref. A stream that releases nothing yet (not
 * started) is left alone.
 */
export function claimableStreams(streams: Stream[], asset: StreamAsset, now: number): Stream[] {
  const ref = (s: Stream) => `${s.utxo.input.txHash}#${String(s.utxo.input.outputIndex).padStart(10, "0")}`;
  return streams
    .filter((s) => countsAsStream(s, asset, now))
    .map((s) => ({ s, release: streamRelease(s, asset, now), ref: ref(s) }))
    .filter((e) => e.release > 0n)
    .sort((a, b) => (a.release !== b.release ? (a.release > b.release ? -1 : 1) : a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
    .map((e) => e.s);
}

/**
 * The streams one claim at `now` spends: the first `max` of
 * `claimableStreams`, and those left for a later claim. `planClaim`,
 * `claimAccountParts` and the keeper all select with this, so the plan shown
 * and the transaction built always agree.
 */
export function selectClaimStreams(
  streams: Stream[],
  asset: StreamAsset,
  now: number,
  max: number = MAX_CLAIM_STREAMS,
): { spend: Stream[]; later: Stream[] } {
  const all = claimableStreams(streams, asset, now);
  const n = Math.max(1, Math.floor(max));
  return { spend: all.slice(0, n), later: all.slice(n) };
}

/**
 * The claim's split, computed exactly as pay_account will: claimed is what
 * leaves the streams the claim spends (`selectClaimStreams`: held minus the
 * library's required remainder at `now`, per stream, never below 0), repay is
 * `min(claimed, debt)`, and the lien clears when the debt reaches 0. Streams
 * that do not count are ignored; claimable ones over the cap are `waiting`.
 */
export function planClaim(
  state: AccountState,
  streams: Stream[],
  now: number,
  asset: StreamAsset,
  maxStreams: number = MAX_CLAIM_STREAMS,
): ClaimPlan {
  const lienAsset: StreamAsset = state.lien ?? asset;
  const { spend, later } = selectClaimStreams(streams, lienAsset, now, maxStreams);
  const releaseOf = (list: Stream[]) => list.reduce((sum, s) => sum + streamRelease(s, lienAsset, now), 0n);
  const claimed = releaseOf(spend);
  const waiting = { streams: later.length, amount: releaseOf(later) };
  const released = claimed;
  if (state.lien === null) {
    return { claimed, repay: 0n, ownerShare: released, next: state, waiting };
  }
  const repay = released < state.lien.debt ? released : state.lien.debt;
  const left = state.lien.debt - repay;
  return {
    claimed,
    repay,
    ownerShare: released - repay,
    next: { ...state, lien: left === 0n ? null : { ...state.lien, debt: left } },
    waiting,
  };
}

export type ClaimInput = {
  account: AccountScripts;
  stateUtxo: UTxO;
  state: AccountState;
  /** The account's streams; only `selectClaimStreams` of them are spent. */
  streams: Stream[];
  /** At most this many streams are spent (default `MAX_CLAIM_STREAMS`). */
  maxStreams?: number;
  /** The validity range's lower bound: the on-chain "now". Use a slot start. */
  validFrom: number;
  /** Who signs: the owner, or (with a lien) the lender. */
  signer: { role: "owner" | "lender"; keyHash: string };
  /** The stream asset, used when there is no lien. */
  asset: StreamAsset;
};

/**
 * Claim from a Pay Account's streams (spec §4.3). Each stream is claimed with
 * the library's `claimParts`, authorized by the account's withdraw-0, which is
 * added once for all of them; the state UTxO is spent alongside, and when
 * there is a lien the lender's repayment (and, if the lender signs, the
 * owner's share) go out in outputs tagged with the account id. What is left
 * goes to the payer's change. Only claimable streams are spent, at most
 * `maxStreams` of them, the largest release first: a stream someone else
 * locked that does not count is never touched, and what is over the cap waits
 * for the next claim (`plan.waiting`).
 */
export function claimAccountParts(p: ClaimInput): {
  parts: PartEntry[];
  plan: ClaimPlan;
  /** The streams spent. */
  streams: Stream[];
} {
  const plan = planClaim(p.state, p.streams, p.validFrom, p.asset, p.maxStreams);
  const lien = p.state.lien;
  const tag = { type: "inline" as const, data: accountTag(p.account.hash) };
  const streams = selectClaimStreams(p.streams, lien ?? p.asset, p.validFrom, p.maxStreams).spend;

  if (p.signer.role === "lender" && lien === null) {
    throw new Error("Only the owner can claim from an account without a lien");
  }

  // The library builder adds a validity part per stream; this transaction
  // carries one, and the withdraw-0 is added once below (`manual: true`).
  const streamParts = streams.map((s) =>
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
  const owed = releasedValue(streams, streamParts.flat());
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
  return { parts, plan, streams };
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
  /**
   * The state continuation's ada: by default exactly the state input's, so an
   * advance never takes ada out of the account (the worker's check refuses an
   * offer that does). Give more only when the lien's datum needs a higher
   * ledger minimum; the lender pays the difference.
   */
  stateLovelace?: bigint;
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
  const held = quantityOf(p.stateUtxo, "lovelace");
  const stateLovelace = p.stateLovelace !== undefined && p.stateLovelace > held ? p.stateLovelace : held;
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
      value: { lovelace: stateLovelace, [p.account.nftUnit]: 1n },
      datum: { type: "inline", data: accountStateToData(plan.next) },
      label: "state",
    }),
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    // Only streams that add collateral: one worth nothing (fully vested, say,
    // or a stranger's) would only cost execution units.
    p.streams
      .filter(
        (s) =>
          eligibleStream(s.datum, p.ownerKey) &&
          streamRemaining(s, p.params.streamPolicyId, p.params.streamAssetName, p.validFrom) > 0n,
      )
      .map((s) => referenceInput({ utxo: s.utxo, label: "stream" })),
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
