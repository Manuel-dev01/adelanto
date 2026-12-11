import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeDatum,
  MeshWallet,
  output,
  type PlutusScript,
  resolveScriptHash,
  TxBuildError,
  YaciProvider,
} from "@meshsdk/core";
import { vestingDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { resolveNetwork, waitForTx } from "../node.js";
import { Adelanto, walletKeyHash } from "./client.js";
import type { Params } from "./data.js";
import { STREAM_MIN_LOVELACE, streamDatum, unitOf } from "./parts.js";
import { hasPayAccount } from "./scripts.js";
import { AdelantoSettings, launchAdelantoSettings } from "./settings.js";
import { TEST_USD_NAME, testUsdPolicy } from "./test-asset.js";
import { Treasury } from "./treasury.js";

// The employer treasury on a local Yaci devnet (spec/treasury.md): create
// the smart wallet and its members' Settings, deposit tUSD, fund a stream to
// a Pay Account from it in one transaction, show that a spend to any other
// address (or a stream with another locker) is refused, and claim from the
// treasury-funded stream as usual. Gated like adelanto.integration.test.ts:
// runs only with a devnet (INDEXER_URL) and pay_account in the blueprint.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasPayAccount();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasPayAccount()) {
  describe("Adelanto treasury on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but the blueprint has no pay_account; build on-chain first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bigintJson = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

(canRun ? describe : describe.skip)("Adelanto treasury on a Yaci devnet", () => {
  it("funds a stream from the treasury, refuses other spends, and the worker claims", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    const newWallet = async (ada: string[]) => {
      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      for (const amount of ada) await provider.addressTopup(address, amount);
      await poll(
        () => provider.fetchAddressUTxOs(address),
        (utxos) => utxos.length >= ada.length,
      );
      return { wallet, address };
    };
    // The employer: Settings and tUSD admin, treasury admin and its 1-of-1 member.
    const employer = await newWallet(["10", "10000"]);
    const worker = await newWallet(["10", "1000"]);

    const network = await resolveNetwork(
      { network: "preprod", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl } },
      provider,
    );
    const send = async (built: BuiltTx | Promise<BuiltTx>, address?: string) => {
      const tx = await built;
      await tx.sign();
      await tx.submit();
      await waitForTx(provider, tx.txHash, address);
      return tx;
    };
    const balance = async (address: string, unit: string) =>
      (await provider.fetchAddressUTxOs(address))
        .flatMap((u) => u.output.amount)
        .filter((a) => a.unit === unit)
        .reduce((sum, a) => sum + BigInt(a.quantity), 0n);

    // Adelanto as usual: Settings, tUSD for the employer, a Pay Account.
    const { keyHash: employerKey } = await walletKeyHash(employer.wallet);
    const tusd = testUsdPolicy(employerKey);
    const params: Params = {
      paused: false,
      maxAdvanceBps: 5000,
      feeBps: 200,
      streamPolicyId: tusd.policyId,
      streamAssetName: TEST_USD_NAME,
    };
    const unit = unitOf(params.streamPolicyId, params.streamAssetName);
    const launch = await launchAdelantoSettings({ provider, wallet: employer.wallet, network, params });
    await send(launch.built, employer.address);
    const settings = new AdelantoSettings({ provider, wallet: employer.wallet, network, deployment: launch.deployment });
    const adelanto = new Adelanto({ provider, network, settings: settings.ref });
    await send(adelanto.mintTestUsd(employer.wallet, 2_000n), employer.address);
    const opened = await adelanto.openAccount(worker.wallet);
    await send(opened.built, worker.address);
    const account = adelanto.account(opened.params);

    // ---- Create the treasury: members' Settings (1-of-1), then the wallet.
    const treasury = new Treasury({ provider, network });
    const members = await treasury.launchSettings(employer.wallet);
    await send(members.built, employer.address);
    const created = await treasury.create(employer.wallet, members.settings);
    await send(created.built, employer.address);
    const deployment = created.deployment;
    const scripts = treasury.scripts(deployment);
    const fresh = await treasury.fetch(deployment);
    expect(fresh.balance(scripts.nftUnit)).toBe(1n);
    expect(deserializeDatum(fresh.utxo.output.plutusData!)).toBeDefined();

    // ---- Deposit 1,500 tUSD and 20 ada (for stream ada and fees).
    await send(
      treasury.deposit(employer.wallet, deployment, [
        { unit, quantity: "1500" },
        { unit: "lovelace", quantity: "20000000" },
      ]),
      employer.address,
    );
    const funded = await treasury.fetch(deployment);
    expect(funded.balance(unit)).toBe(1_500n);
    expect(await balance(employer.address, unit)).toBe(500n);

    // ---- Fund a stream of 400 tUSD over two minutes to the Pay Account.
    const start = await adelanto.now();
    const schedule = {
      accountHash: account.hash,
      total: 400n,
      startTime: start,
      endTime: start + 120_000,
      recoveryTime: start + 600_000,
    };
    const asset = { policyId: params.streamPolicyId, assetName: params.streamAssetName };
    // The same stream locked from the employer's key wallet, built only to
    // compare: the treasury's must be the same output.
    const fromKey = await adelanto.stream(employer.wallet, { ...schedule, asset: params });
    const employerAda = await balance(employer.address, "lovelace");
    const fundTx = await send(treasury.fundStream(employer.wallet, deployment, { ...schedule, ...asset }));
    await waitForTx(provider, fundTx.txHash, scripts.address);

    // One transaction: the treasury paid the stream, its ada and the fee; the
    // operator only signed and put up collateral. No other output exists.
    const after = await treasury.fetch(deployment);
    expect(after.balance(unit)).toBe(1_100n);
    expect(after.lovelace).toBe(funded.lovelace - STREAM_MIN_LOVELACE - fundTx.fee);
    expect(await balance(employer.address, "lovelace")).toBe(employerAda);
    expect(fundTx.outputs.map((o) => o.address).sort()).toEqual([scripts.address, adelanto.vestingAddress].sort());

    // The stream is shaped exactly like one locked from a key wallet.
    const lockedFromKey = fromKey.outputs.find((o) => o.address === adelanto.vestingAddress)!;
    const lockedFromTreasury = fundTx.outputs.find((o) => o.address === adelanto.vestingAddress)!;
    expect(lockedFromTreasury.value).toEqual(lockedFromKey.value);
    expect(lockedFromTreasury.datum).toEqual(lockedFromKey.datum);
    const streams = await adelanto.fetchStreams(account.hash);
    expect(streams).toHaveLength(1);
    const [s] = streams;
    expect(s!.datum).toEqual(streamDatum({ ...schedule, ...asset, employerKey, networkId: 0 }));
    expect(s!.utxo.output.plutusData).toBe(
      lockedFromKey.datum?.type === "inline" ? lockedFromKey.datum.data.content : undefined,
    );
    expect(s!.utxo.output.amount).toHaveLength(2);

    // ---- The restrictions: money leaves only into pay streams. A refused
    // spend fails when its scripts are evaluated, before anything is signed,
    // and only delegated restriction scripts (withdraw-0) fail: the wallet's
    // own spend and the member's signature are fine.
    const refusal = async (spend: Promise<BuiltTx>, by: PlutusScript) => {
      const err = await spend.then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(TxBuildError.is(err, "EVALUATION_FAILED")).toBe(true);
      const { failures } = (err as TxBuildError<"EVALUATION_FAILED">).details;
      expect(failures.length).toBeGreaterThan(0);
      expect(failures.every((f) => f.part === "withdrawal")).toBe(true);
      expect(failures.some((f) => f.message.includes(resolveScriptHash(by.code, by.version)))).toBe(true);
      return failures;
    };
    // 100 tUSD to the employer's own key address.
    const toEmployer = treasury.spend(employer.wallet, deployment, () => [
      output({ address: employer.address, value: { lovelace: 2_000_000n, [unit]: 100n }, label: "payout" }),
    ]);
    const refusedPayout = await refusal(toEmployer, scripts.recipients);
    console.log("Refused (payout to a key address):", JSON.stringify(refusedPayout, bigintJson).slice(0, 600));
    // So is a stream whose locker is not the employer (the operator could
    // recover it after its recovery time).
    const otherLocker = treasury.spend(employer.wallet, deployment, () => [
      output({
        address: adelanto.vestingAddress,
        value: { lovelace: STREAM_MIN_LOVELACE, [unit]: 100n },
        datum: {
          type: "inline",
          data: vestingDatumToData(
            streamDatum({ ...schedule, ...asset, total: 100n, employerKey: opened.params.owner, networkId: 0 }),
          ),
        },
      }),
    ]);
    const refusedLocker = await refusal(otherLocker, scripts.streamCheck);
    console.log("Refused (stream with another locker):", JSON.stringify(refusedLocker, bigintJson).slice(0, 600));
    expect((await treasury.fetch(deployment)).balance(unit)).toBe(1_100n);

    // ---- The treasury-funded stream counts as collateral and claims as usual.
    const quote = await adelanto.quoteAdvance(opened.params);
    expect(quote.collateral).toBeGreaterThan(0n);
    await wait(20_000);
    const before = await balance(worker.address, unit);
    const claim = await adelanto.claim(worker.wallet, opened.params, params);
    expect(claim.plan.claimed).toBeGreaterThan(0n);
    expect(claim.plan.claimed).toBeLessThan(400n);
    await send(claim.built, worker.address);
    expect(await balance(worker.address, unit)).toBe(before + claim.plan.ownerShare);
  }, 600_000);
});
