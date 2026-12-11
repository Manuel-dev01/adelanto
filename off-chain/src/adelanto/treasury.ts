import {
  type Asset,
  type BuiltTx,
  collateral,
  deserializeDatum,
  networkConfig,
  type NetworkInput,
  type PartEntry,
  type PlutusScript,
  resolveDataHash,
  resolveScriptHash,
  toMeshUtxo,
  TxBuildError,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  credentialToData,
  type DataCheck,
  feeCapScript,
  fullRecipientAllowListScript,
  launchParts,
  recipientDatumCheckScript,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  vestingScriptAddress,
  type WalletConfig,
  walletConfigToData,
  type WalletDatum,
  walletDepositParts,
  walletMintParts,
  walletSpendParts,
} from "@contracts-library/meshjs";

import { type ChainProvider, findSettingsUtxo, type SettingsDeployment, type SettingsRef, settingsParams } from "../settings.js";
import { walletKeyHash } from "./client.js";
import { quantityOf, type StreamInput, streamParts } from "./parts.js";
import { vestingHash } from "./scripts.js";

// The employer treasury (spec/treasury.md): payroll funds held in a
// contracts-library smart wallet whose delegated spender scripts let money
// leave only into pay streams. A payroll operator (an M-of-N member, read
// from the wallet's own Settings instance) funds a stream in one
// transaction: the wallet's `Spend` plus the library vesting `lock` to a Pay
// Account, shaped exactly like a stream locked from a key wallet.
//
// The recipient allow-list checks every output of the transaction that is
// not the wallet's own, change included. A funding transaction therefore has
// no change output: the treasury pays the fee and the stream's ada, and the
// operator only puts up collateral (whose return is not a transaction
// output). The builder is given the fee, found by building once to learn the
// minimum (`fundingFee`).

/** Hex of "treasury": the asset name of the wallet NFT. */
export const TREASURY_TOKEN_NAME = "7472656173757279";

/** Default cap on the fee of a treasury spend (`fee_cap`), in lovelace. */
export const DEFAULT_TREASURY_MAX_FEE = 3_000_000;

/**
 * The least ada left in the wallet after a spend: covers the min-UTxO of the
 * wallet UTxO (NFT, tUSD and a datum naming three scripts).
 */
export const TREASURY_MIN_LOVELACE = 2_000_000n;

/** The least ada of a UTxO the operator puts up as collateral. */
export const COLLATERAL_MIN_LOVELACE = 5_000_000n;

/**
 * Everything that determines a treasury. Persist it (the CLI keeps it in
 * adelanto.json): the wallet's script, address and restrictions derive from it.
 */
export type TreasuryDeployment = {
  /**
   * The Settings instance holding the wallet's M-of-N members (the library's
   * reference `settings` validator, value `WalletConfig`).
   */
  settings: SettingsDeployment;
  /** The one-shot seed spent when the wallet was created. */
  seedUtxo: { txHash: string; outputIndex: number };
  /**
   * The employer's key: the wallet's admin (create, reconfigure, close) and
   * the `locker` every treasury-funded stream must name.
   */
  employerKeyHash: string;
  /** Largest fee a treasury spend may pay, in lovelace (`fee_cap`). */
  maxFee: number;
};

/** A treasury's scripts and the identifiers derived from them. */
export type TreasuryScripts = {
  wallet: PlutusScript;
  /** Wallet script hash: NFT policy and payment credential. */
  walletHash: string;
  /** The wallet address (no stake credential). */
  address: string;
  nftUnit: string;
  /** The members' Settings NFT and address. */
  settings: SettingsRef;
  /** `full_recipient_allow_list`: only the vesting address may be paid. */
  recipients: PlutusScript;
  /** `recipient_datum_check`: payments to vesting carry a stream datum. */
  streamCheck: PlutusScript;
  /** `fee_cap`: the fee the treasury pays is bounded. */
  feeCap: PlutusScript;
  /** The three spender scripts, in datum order. */
  spenders: PlutusScript[];
  /** The wallet datum: the three spenders (stateless, data 0), no depositors. */
  datum: WalletDatum;
};

const hashOf = (s: PlutusScript) => resolveScriptHash(s.code, s.version);

/** The members' Settings script: the library's reference (untyped) `settings`. */
export function memberSettingsScript(deployment: SettingsDeployment): PlutusScript {
  return settingsScript(settingsParams(deployment));
}

export function memberSettingsRef(deployment: SettingsDeployment, networkId: number): SettingsRef {
  const script = memberSettingsScript(deployment);
  return {
    policyId: hashOf(script),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

/** The members and threshold in the members' Settings UTxO's inline datum (`current`). */
export function decodeMemberSettings(datumCbor: string): WalletConfig {
  type Json = { fields?: Json[]; list?: Json[]; bytes?: string; int?: number | bigint };
  const [current] = deserializeDatum<Json>(datumCbor).fields ?? [];
  const [members, threshold] = current?.fields ?? [];
  if (members?.list === undefined || threshold?.int === undefined) {
    throw new Error("The members' Settings do not hold a WalletConfig");
  }
  return { members: members.list.map((m) => m.bytes ?? ""), threshold: Number(threshold.int) };
}

/**
 * What a payment to the vesting script must carry: an inline `VestingDatum`
 * whose beneficiary is a script credential (a Pay Account) and whose locker
 * is the employer's key, so the employer can always recover unclaimed pay.
 * The bundle and the schedule are not constrained.
 */
export function streamDatumCheck(employerKeyHash: string): DataCheck {
  return {
    kind: "constr",
    index: 0,
    fields: [
      // beneficiary: Script(hash)
      { kind: "constr", index: 1, fields: [{ kind: "bytesOfLength", length: 28 }] },
      // locker: VerificationKey(employer)
      { kind: "equals", value: credentialToData({ kind: "key", hash: employerKeyHash }) },
      // vesting bundle, start_time, end_time, recovery_time
      { kind: "anything" },
      { kind: "anything" },
      { kind: "anything" },
      { kind: "anything" },
    ],
  };
}

/** Derive a treasury's scripts from its deployment. Pure. */
export function treasuryScripts(d: TreasuryDeployment, networkId: number): TreasuryScripts {
  const settings = memberSettingsRef(d.settings, networkId);
  const wallet = smartWalletScript({
    seedUtxo: d.seedUtxo,
    settingsPolicy: settings.policyId,
    settingsTokenName: settings.tokenName,
    walletTokenName: TREASURY_TOKEN_NAME,
    admin: { kind: "key", hash: d.employerKeyHash },
  });
  const walletHash = hashOf(wallet);
  const pinned = { wallet: { kind: "script", hash: walletHash } as const, walletTokenName: TREASURY_TOKEN_NAME };
  const recipients = fullRecipientAllowListScript({
    ...pinned,
    allowed: [vestingScriptAddress(networkId)],
  });
  const streamCheck = recipientDatumCheckScript({
    ...pinned,
    rules: [
      {
        credential: { kind: "script", hash: vestingHash() },
        check: streamDatumCheck(d.employerKeyHash),
      },
    ],
  });
  const feeCap = feeCapScript({ ...pinned, maxFee: d.maxFee });
  const spenders = [recipients, streamCheck, feeCap];
  return {
    wallet,
    walletHash,
    address: smartWalletScriptAddress(wallet, networkId === 1 ? 1 : 0),
    nftUnit: walletHash + TREASURY_TOKEN_NAME,
    settings,
    recipients,
    streamCheck,
    feeCap,
    spenders,
    datum: {
      spenders: spenders.map((s) => ({ scriptHash: hashOf(s), data: 0 })),
      depositors: [],
    },
  };
}

// ------------------------------------------------------------------ create

/** Launch the members' Settings instance (`WalletConfig { members, threshold }`). */
export function launchMemberSettingsParts(p: {
  deployment: SettingsDeployment;
  seedUtxo: UTxO;
  members: string[];
  threshold: number;
  networkId: number;
}): PartEntry[] {
  const distinct = new Set(p.members).size;
  if (!(p.threshold > 0 && p.threshold <= distinct)) {
    throw new Error(`The threshold must be between 1 and ${distinct} (the distinct members)`);
  }
  return launchParts({
    script: memberSettingsScript(p.deployment),
    seedUtxo: p.seedUtxo,
    datum: {
      current: walletConfigToData({ members: p.members, threshold: p.threshold }),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: p.deployment.authKeyHash },
    networkId: p.networkId === 1 ? 1 : 0,
  });
}

/**
 * Create the treasury wallet: the library's `walletMintParts`, registering
 * the three spender scripts (their `publish` handlers validate the datum).
 * The employer signs as admin.
 */
export function createTreasuryParts(p: {
  scripts: TreasuryScripts;
  seedUtxo: UTxO;
  employerKeyHash: string;
  networkId: number;
}): PartEntry[] {
  return walletMintParts({
    script: p.scripts.wallet,
    walletTokenName: TREASURY_TOKEN_NAME,
    seedUtxo: p.seedUtxo,
    datum: p.scripts.datum,
    admin: { kind: "key", hash: p.employerKeyHash },
    registerScripts: p.scripts.spenders,
    networkId: p.networkId === 1 ? 1 : 0,
  });
}

/** Add funds to the treasury (open deposits: no depositor scripts). */
export function depositTreasuryParts(p: {
  scripts: TreasuryScripts;
  walletUtxo: UTxO;
  deposit: Asset[];
}): PartEntry[] {
  if (p.deposit.length === 0 || p.deposit.some((a) => BigInt(a.quantity) <= 0n)) {
    throw new Error("A deposit adds a positive quantity of each asset");
  }
  return walletDepositParts({
    script: p.scripts.wallet,
    walletUtxo: p.walletUtxo,
    datum: p.scripts.datum,
    deposit: p.deposit,
    depositorScripts: [],
  });
}

// ------------------------------------------------------------------- spend

type Part = Exclude<PartEntry, false | null | undefined | readonly PartEntry[]>;

function flatten(entries: PartEntry): Part[] {
  if (entries === false || entries === null || entries === undefined) return [];
  if (Array.isArray(entries)) return (entries as PartEntry[]).flatMap(flatten);
  return [entries as Part];
}

/**
 * The value the outputs among `parts` hold, by unit. Every output must state
 * its lovelace: the treasury balances exactly, so nothing may be left to the
 * builder's min-UTxO fill.
 */
export function outputsValue(parts: PartEntry): Record<string, bigint> {
  const total: Record<string, bigint> = {};
  const add = (unit: string, q: bigint) => {
    total[unit] = (total[unit] ?? 0n) + q;
  };
  for (const part of flatten(parts)) {
    if (part.kind !== "output") continue;
    const amount = part.output.amount;
    if (amount.coin === undefined) {
      throw new Error(`Output ${part.label ?? part.output.address} must state its lovelace`);
    }
    add("lovelace", BigInt(amount.coin));
    for (const [policy, names] of Object.entries(amount.multiasset ?? {})) {
      for (const [name, q] of Object.entries(names as Record<string, string>)) add(policy + name, BigInt(q));
    }
  }
  return total;
}

/**
 * The wallet's value after paying `outflow` and `fee` out of it: what the
 * continuation holds. Throws when the treasury holds too little, or would be
 * left below its ada floor.
 */
export function treasuryContinuation(
  walletUtxo: UTxO,
  outflow: Record<string, bigint>,
  fee: bigint,
): Asset[] {
  const left: Record<string, bigint> = {};
  for (const a of walletUtxo.output.amount) left[a.unit] = (left[a.unit] ?? 0n) + BigInt(a.quantity);
  const out = { ...outflow, lovelace: (outflow.lovelace ?? 0n) + fee };
  for (const [unit, q] of Object.entries(out)) {
    const have = left[unit] ?? 0n;
    if (q > have) throw new Error(`The treasury holds ${have} of ${unit}, ${q} needed`);
    left[unit] = have - q;
  }
  if (left.lovelace! < TREASURY_MIN_LOVELACE) {
    throw new Error(
      `The treasury would keep ${left.lovelace} lovelace, below its floor of ${TREASURY_MIN_LOVELACE}: deposit more ada`,
    );
  }
  return Object.entries(left)
    .filter(([unit, q]) => q > 0n || unit === "lovelace")
    .map(([unit, q]) => ({ unit, quantity: q.toString() }));
}

export type TreasurySpendInput = {
  scripts: TreasuryScripts;
  walletUtxo: UTxO;
  /** The members' Settings UTxO (reference input). */
  settingsUtxo: UTxO;
  /** Members signing for the M-of-N floor. */
  signers: string[];
  /** What leaves the treasury: output parts with their lovelace stated. */
  payouts: PartEntry[];
  /** The fee, paid from the treasury's ada. */
  fee: bigint;
  /** A key UTxO of the operator, put up as collateral. */
  collateralUtxo: UTxO;
};

/**
 * A treasury `Spend` (library `walletSpendParts`) whose payouts are the given
 * parts. The library builder's own payout output carries no datum, so it is
 * left out and `payouts` take its place; the wallet continuation keeps the
 * NFT, the datum and the rest, less the fee. The transaction balances
 * exactly: build it with `fee` and no selectable payer UTxOs.
 */
export function treasurySpendParts(p: TreasurySpendInput): PartEntry[] {
  const outflow = outputsValue(p.payouts);
  const changeAmount = treasuryContinuation(p.walletUtxo, outflow, p.fee);
  const spend = flatten(
    walletSpendParts({
      script: p.scripts.wallet,
      walletUtxo: p.walletUtxo,
      settingsUtxo: p.settingsUtxo,
      datum: p.scripts.datum,
      payoutAddress: p.scripts.address,
      payoutAmount: [],
      changeAmount,
      signers: p.signers,
      spenderScripts: p.scripts.spenders,
    }),
  );
  const placeholder = spend.filter((part) => part.kind === "output" && part.label === undefined);
  if (placeholder.length !== 1) {
    throw new Error("Unexpected walletSpendParts shape: expected one unlabelled payout output");
  }
  return [
    spend.filter((part) => part !== placeholder[0]),
    p.payouts,
    collateral({ utxo: p.collateralUtxo, label: "collateral" }),
  ];
}

/**
 * Fund a pay stream from the treasury: a treasury `Spend` whose payout is the
 * library's `lockParts` output, exactly as `streamParts` makes it for a key
 * wallet. The stream's locker is the employer's key.
 */
export function fundStreamParts(
  p: Omit<TreasurySpendInput, "payouts"> & { stream: StreamInput },
): PartEntry[] {
  return treasurySpendParts({ ...p, payouts: streamParts(p.stream) });
}

// ------------------------------------------------------------------ client

export type TreasuryInput = {
  provider: ChainProvider;
  network: NetworkInput;
};

/** The treasury wallet UTxO and what it holds. */
export type TreasuryState = {
  utxo: UTxO;
  lovelace: bigint;
  /** Quantity of `unit`, when asked for. */
  balance: (unit: string) => bigint;
};

/**
 * Build the treasury's transactions against a provider. Each method returns
 * the built, UNSIGNED transaction; the caller signs (`await built.sign()`)
 * and submits. Give wallets the same provider object (see ChainProvider).
 */
export class Treasury {
  readonly networkId: number;
  readonly builder: TxBuilder;

  constructor(private readonly input: TreasuryInput) {
    this.networkId = networkConfig(input.network).networkId;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  scripts(deployment: TreasuryDeployment): TreasuryScripts {
    return treasuryScripts(deployment, this.networkId);
  }

  /**
   * Launch the members' Settings, owned by the wallet's key. Members default
   * to that key alone (1-of-1). Step 1 of creating a treasury.
   */
  async launchSettings(
    employer: TxWallet,
    opts: { members?: string[]; threshold?: number; applyDelay?: number } = {},
  ): Promise<{ built: BuiltTx; settings: SettingsDeployment }> {
    const { keyHash } = await walletKeyHash(employer);
    const seed = await this.pickSeed(employer);
    const settings: SettingsDeployment = {
      seedUtxo: { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex },
      authKeyHash: keyHash,
      applyDelay: opts.applyDelay ?? 0,
    };
    const members = opts.members ?? [keyHash];
    const parts = launchMemberSettingsParts({
      deployment: settings,
      seedUtxo: seed,
      members,
      threshold: opts.threshold ?? members.length,
      networkId: this.networkId,
    });
    return { built: await this.builder.build(parts, { payer: employer }), settings };
  }

  /**
   * Create the treasury wallet over launched members' Settings, with the
   * wallet's key as admin and stream locker. Step 2 of creating a treasury.
   */
  async create(
    employer: TxWallet,
    settings: SettingsDeployment,
    opts: { maxFee?: number } = {},
  ): Promise<{ built: BuiltTx; deployment: TreasuryDeployment }> {
    const { keyHash } = await walletKeyHash(employer);
    if ((await findSettingsUtxo(this.input.provider, memberSettingsRef(settings, this.networkId))) === undefined) {
      throw new Error("The treasury's members Settings are not on chain yet");
    }
    const seed = await this.pickSeed(employer);
    const deployment: TreasuryDeployment = {
      settings,
      seedUtxo: { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex },
      employerKeyHash: keyHash,
      maxFee: opts.maxFee ?? DEFAULT_TREASURY_MAX_FEE,
    };
    const parts = createTreasuryParts({
      scripts: this.scripts(deployment),
      seedUtxo: seed,
      employerKeyHash: keyHash,
      networkId: this.networkId,
    });
    return { built: await this.builder.build(parts, { payer: employer }), deployment };
  }

  /** The treasury wallet UTxO (the one holding its NFT). */
  async fetch(deployment: TreasuryDeployment): Promise<TreasuryState> {
    const scripts = this.scripts(deployment);
    const utxos = await this.input.provider.fetchAddressUTxOs(scripts.address, scripts.nftUnit);
    const found = utxos.find((u) => quantityOf(u, scripts.nftUnit) === 1n);
    if (found === undefined) throw new Error(`No treasury wallet at ${scripts.address}. Run treasury-init first.`);
    const utxo = withInlineDatumHash(found);
    return { utxo, lovelace: quantityOf(utxo, "lovelace"), balance: (unit) => quantityOf(utxo, unit) };
  }

  /** The members' Settings UTxO, which every spend reads. */
  async fetchSettings(deployment: TreasuryDeployment): Promise<UTxO> {
    const utxo = await findSettingsUtxo(this.input.provider, this.scripts(deployment).settings);
    if (utxo === undefined) throw new Error("The treasury's members Settings UTxO is not on chain");
    return withInlineDatumHash(utxo);
  }

  /** Deposit assets (e.g. tUSD and ada for fees) from `wallet`, which pays. */
  async deposit(wallet: TxWallet, deployment: TreasuryDeployment, deposit: Asset[]): Promise<BuiltTx> {
    const { utxo } = await this.fetch(deployment);
    return this.builder.build(
      depositTreasuryParts({ scripts: this.scripts(deployment), walletUtxo: utxo, deposit }),
      { payer: wallet },
    );
  }

  /**
   * Fund a pay stream to a Pay Account from the treasury. `operator` is a
   * member: it signs and puts up collateral; the treasury pays the stream,
   * its ada and the fee. The stream's locker is the employer's key.
   */
  async fundStream(
    operator: TxWallet,
    deployment: TreasuryDeployment,
    stream: Omit<StreamInput, "employerKey" | "networkId">,
    cosigners: string[] = [],
  ): Promise<BuiltTx> {
    return this.spend(
      operator,
      deployment,
      () => streamParts({ ...stream, employerKey: deployment.employerKeyHash, networkId: this.networkId }),
      cosigners,
    );
  }

  /**
   * Any treasury spend paying `payouts` (outputs with their lovelace stated),
   * signed by `operator` and the members in `cosigners` (key hashes; with a
   * threshold above 1, sign with all of them: `built.sign({ signers })`). The
   * restrictions decide whether it is accepted: a payout to anything but a
   * pay stream fails evaluation (`TxBuildError` EVALUATION_FAILED) and is
   * never submitted.
   */
  async spend(
    operator: TxWallet,
    deployment: TreasuryDeployment,
    payouts: () => PartEntry[],
    cosigners: string[] = [],
  ): Promise<BuiltTx> {
    const { keyHash } = await walletKeyHash(operator);
    const [{ utxo: walletUtxo }, settingsUtxo, collateralUtxo] = await Promise.all([
      this.fetch(deployment),
      this.fetchSettings(deployment),
      this.pickCollateral(operator),
    ]);
    const build = (fee: bigint) =>
      this.builder.build(
        treasurySpendParts({
          scripts: this.scripts(deployment),
          walletUtxo,
          settingsUtxo,
          signers: [...new Set([keyHash, ...cosigners])],
          payouts: payouts(),
          fee,
          collateralUtxo,
        }),
        // Nothing of the operator's is spent, so no change output appears
        // (the recipient allow-list would reject one). The operator signs
        // and its UTxO backs the collateral.
        { payer: operator, fee, canSelect: () => false },
      );
    return fundingFee(build, BigInt(deployment.maxFee));
  }

  /** A pure-ada UTxO of the wallet to spend as a one-shot seed. */
  private async pickSeed(wallet: TxWallet): Promise<UTxO> {
    const { utxos } = await this.builder.readPayer(wallet);
    const seed = utxos.find((u) => Object.keys(u.value).every((unit) => unit === "lovelace")) ?? utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");
    return toMeshUtxo(seed);
  }

  /**
   * A UTxO of the operator of at least 5 ada, as collateral: the smallest
   * holding only ada, else the smallest (its tokens come back in the
   * collateral return if a script fails).
   */
  private async pickCollateral(wallet: TxWallet): Promise<UTxO> {
    const { utxos } = await this.builder.readPayer(wallet);
    const pure = (u: (typeof utxos)[number]) => Object.keys(u.value).every((unit) => unit === "lovelace");
    const [best] = utxos
      .filter((u) => u.value.lovelace >= COLLATERAL_MIN_LOVELACE)
      .sort((a, b) =>
        pure(a) !== pure(b) ? (pure(a) ? -1 : 1) : a.value.lovelace < b.value.lovelace ? -1 : a.value.lovelace > b.value.lovelace ? 1 : 0,
      );
    if (best === undefined) throw new Error("The operator needs a UTxO of at least 5 ada, for collateral");
    return toMeshUtxo(best);
  }
}

/**
 * A UTxO with an inline datum, its `dataHash` the hash of those datum bytes.
 * Yaci Store (devnet) reports a `data_hash` that is not the hash of the inline
 * datum it serves for the wallet datum (a Plutus map); the inline bytes are
 * the ledger's (as Ogmios confirms), and the builder refuses the mismatch.
 */
export function withInlineDatumHash(utxo: UTxO): UTxO {
  const { plutusData } = utxo.output;
  if (plutusData === undefined) return utxo;
  return { ...utxo, output: { ...utxo.output, dataHash: resolveDataHash(plutusData, "CBOR") } };
}

/**
 * Build with the smallest fee the transaction accepts: try `fee = 0`, then
 * the minimum the builder reports (FEE_TOO_LOW), a few times since the fee's
 * own encoding can change the size. Scripts are evaluated on every try, so a
 * spend the restrictions refuse fails here, before anything is signed.
 */
export async function fundingFee(build: (fee: bigint) => Promise<BuiltTx>, maxFee: bigint): Promise<BuiltTx> {
  let fee = 0n;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await build(fee);
    } catch (err) {
      if (!TxBuildError.is(err, "FEE_TOO_LOW")) throw err;
      fee = err.details.minFee;
      if (fee > maxFee) {
        throw new Error(`The spend needs a fee of ${fee} lovelace, over the treasury's cap of ${maxFee}`);
      }
    }
  }
  throw new Error("The treasury spend's fee did not settle");
}
