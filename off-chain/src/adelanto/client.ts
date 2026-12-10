import {
  type BuiltTx,
  cst,
  deserializeAddress,
  networkConfig,
  type NetworkInput,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import { slotStart, vestingScriptAddress } from "@contracts-library/meshjs";

import { type ChainProvider, chainTime, findSettingsUtxo, type SettingsRef } from "../settings.js";
import { type AccountState, decodeAccountState, decodeVestingDatum, type Params } from "./data.js";
import {
  type AdvancePlan,
  type ClaimPlan,
  claimAccountParts,
  openAccountParts,
  openAdvanceParts,
  planAdvance,
  type Stream,
  streamParts,
} from "./parts.js";
import { decodeAdelantoSettings } from "./settings.js";
import { type AccountParams, type AccountScripts, accountScripts, vestingHash } from "./scripts.js";
import { mintTestUsdParts } from "./test-asset.js";

// The Adelanto client: builds every protocol transaction against a provider.
// Each method returns the built, UNSIGNED transaction; the caller signs with
// the wallet that pays (`await built.sign()`, `await built.submit()`). Give
// every wallet the same provider object as this client (see ChainProvider).

export type AdelantoInput = {
  provider: ChainProvider;
  /** "preview" | "preprod" | "mainnet", or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  /** The Settings instance the accounts are bound to. */
  settings: SettingsRef;
};

/**
 * An address in bech32. A CIP-30 wallet answers `getChangeAddress()` with the
 * address bytes in hex; Mesh wallets already answer in bech32.
 */
export function toBech32Address(address: string): string {
  if (!/^[0-9a-fA-F]+$/.test(address)) return address;
  const parsed = cst.Address.fromString(address);
  if (parsed === null) throw new Error(`Not an address: ${address}`);
  return parsed.toBech32();
}

/**
 * The payment key hash behind a wallet's change address, and that address in
 * bech32 (a CIP-30 api answers in hex).
 */
export async function walletKeyHash(wallet: TxWallet): Promise<{ keyHash: string; address: string }> {
  const address = toBech32Address(await wallet.getChangeAddress());
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");
  return { keyHash: pubKeyHash, address };
}

export class Adelanto {
  readonly networkId: number;
  readonly builder: TxBuilder;
  readonly vestingHash = vestingHash();
  readonly vestingAddress: string;

  constructor(private readonly input: AdelantoInput) {
    this.networkId = networkConfig(input.network).networkId;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.vestingAddress = vestingScriptAddress(this.networkId);
  }

  /** The scripts of an account. */
  account(params: AccountParams): AccountScripts {
    return accountScripts(params, this.networkId);
  }

  /** "Now" for a validity range: the chain's latest block time, on a slot start. */
  async now(): Promise<number> {
    return slotStart(this.builder, await chainTime(this.input.provider));
  }

  /** Open a Pay Account for the wallet's key. */
  async openAccount(wallet: TxWallet): Promise<{ built: BuiltTx; params: AccountParams }> {
    const { keyHash, address } = await walletKeyHash(wallet);
    const { utxos } = await this.builder.readPayer(wallet);
    const seed = utxos.find((u) => Object.keys(u.value).every((unit) => unit === "lovelace")) ?? utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");
    const params: AccountParams = {
      owner: keyHash,
      seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      settingsPolicyId: this.input.settings.policyId,
      settingsTokenName: this.input.settings.tokenName,
      vestingHash: this.vestingHash,
    };
    const built = await this.builder.build(
      openAccountParts({
        account: this.account(params),
        seedUtxo: seed,
        ownerKey: keyHash,
        ownerAddress: address,
      }),
      { payer: wallet },
    );
    return { built, params };
  }

  /** Stream `total` of the stream asset to an account over `[startTime, endTime]`. */
  async stream(
    employer: TxWallet,
    p: {
      accountHash: string;
      asset: Pick<Params, "streamPolicyId" | "streamAssetName">;
      total: bigint;
      startTime: number;
      endTime: number;
      recoveryTime: number;
    },
  ): Promise<BuiltTx> {
    const { keyHash } = await walletKeyHash(employer);
    return this.builder.build(
      streamParts({
        accountHash: p.accountHash,
        employerKey: keyHash,
        policyId: p.asset.streamPolicyId,
        assetName: p.asset.streamAssetName,
        total: p.total,
        startTime: p.startTime,
        endTime: p.endTime,
        recoveryTime: p.recoveryTime,
        networkId: this.networkId,
      }),
      { payer: employer },
    );
  }

  /** The account's state UTxO and decoded state. */
  async fetchState(params: AccountParams): Promise<{ utxo: UTxO; state: AccountState }> {
    const account = this.account(params);
    const utxos = await this.input.provider.fetchAddressUTxOs(account.stateAddress, account.nftUnit);
    const utxo = utxos.find((u) => u.output.plutusData !== undefined);
    if (utxo === undefined) throw new Error(`No state UTxO for account ${account.hash}`);
    return { utxo, state: decodeAccountState(utxo.output.plutusData!, this.networkId) };
  }

  /** The account's streams: vesting UTxOs whose beneficiary is the account. */
  async fetchStreams(accountHash: string): Promise<Stream[]> {
    const utxos = await this.input.provider.fetchAddressUTxOs(this.vestingAddress);
    return utxos.flatMap((utxo) => {
      const datum = utxo.output.plutusData ? decodeVestingDatum(utxo.output.plutusData) : null;
      return datum !== null &&
        datum.beneficiary.kind === "script" &&
        datum.beneficiary.hash === accountHash
        ? [{ utxo, datum }]
        : [];
    });
  }

  /**
   * Claim everything vested from the account's streams. `role` is who signs
   * and pays: the owner, or the lender while there is a lien.
   */
  async claim(
    wallet: TxWallet,
    params: AccountParams,
    asset: Pick<Params, "streamPolicyId" | "streamAssetName">,
    role: "owner" | "lender" = "owner",
  ): Promise<{ built: BuiltTx; plan: ClaimPlan }> {
    const account = this.account(params);
    const { utxo, state } = await this.fetchState(params);
    const streams = await this.fetchStreams(account.hash);
    if (streams.length === 0) throw new Error("This account has no streams to claim from");
    const { keyHash } = await walletKeyHash(wallet);
    const { parts, plan } = claimAccountParts({
      account,
      stateUtxo: utxo,
      state,
      streams,
      validFrom: await this.now(),
      signer: { role, keyHash },
      asset: { policyId: asset.streamPolicyId, assetName: asset.streamAssetName },
    });
    const built = await this.builder.build(parts, { payer: wallet });
    return { built, plan };
  }

  /** The current protocol parameters and the Settings UTxO that holds them. */
  async fetchParams(): Promise<{ utxo: UTxO; params: Params }> {
    const utxo = await findSettingsUtxo(this.input.provider, this.input.settings);
    if (utxo === undefined) throw new Error("Settings UTxO not found. Run settings-init first.");
    return { utxo, params: decodeAdelantoSettings(utxo.output.plutusData!).state.params };
  }

  /** What the account can borrow now, without building anything. */
  async quoteAdvance(params: AccountParams): Promise<{ collateral: bigint; limit: bigint; params: Params }> {
    const account = this.account(params);
    const [{ params: p }, streams, now] = await Promise.all([
      this.fetchParams(),
      this.fetchStreams(account.hash),
      this.now(),
    ]);
    const plan = planAdvance({
      state: { ownerAddress: "", lien: null },
      streams,
      params: p,
      ownerKey: params.owner,
      lender: { keyHash: "", address: "" },
      principal: 0n,
      validFrom: now,
    });
    return { collateral: plan.collateral, limit: plan.limit, params: p };
  }

  /**
   * Advance `principal` against the account's streams. The lender pays; the
   * returned transaction needs both signatures:
   *
   *   await built.sign({ signers: [lender, owner] });
   */
  async advance(
    lender: TxWallet,
    params: AccountParams,
    principal: bigint,
  ): Promise<{ built: BuiltTx; plan: AdvancePlan }> {
    const account = this.account(params);
    const [{ utxo, state }, settings, streams, now, lenderKey] = await Promise.all([
      this.fetchState(params),
      this.fetchParams(),
      this.fetchStreams(account.hash),
      this.now(),
      walletKeyHash(lender),
    ]);
    const { parts, plan } = openAdvanceParts({
      account,
      stateUtxo: utxo,
      state,
      streams,
      settingsUtxo: settings.utxo,
      params: settings.params,
      ownerKey: params.owner,
      lender: lenderKey,
      principal,
      validFrom: now,
    });
    const built = await this.builder.build(parts, { payer: lender });
    return { built, plan };
  }

  /**
   * Mint test tUSD (the admin's key controls the test policy), to `to` or
   * else to the admin's own change.
   */
  async mintTestUsd(admin: TxWallet, amount: bigint, to?: string): Promise<BuiltTx> {
    const { keyHash } = await walletKeyHash(admin);
    return this.builder.build(mintTestUsdParts(keyHash, amount, to), { payer: admin });
  }
}
