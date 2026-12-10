import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { resolveNetwork, waitForTx } from "../node.js";
import { Adelanto, walletKeyHash } from "./client.js";
import type { Params } from "./data.js";
import { unitOf } from "./parts.js";
import { hasPayAccount } from "./scripts.js";
import { AdelantoSettings, launchAdelantoSettings } from "./settings.js";
import { TEST_USD_NAME, testUsdPolicy } from "./test-asset.js";

// End-to-end lifecycle of Adelanto on a local Yaci devnet (spec/adelanto.md
// §4): Settings, tUSD, open a Pay Account, stream to it, claim through it.
// Runs only when a devnet is up (INDEXER_URL) and the blueprint carries
// pay_account; the devnet component's `just test` provides both. Under
// CARDANO_INIT_REQUIRE_DEVNET a skip with a live devnet is a failure.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasPayAccount();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasPayAccount()) {
  describe("Adelanto on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but the blueprint has no pay_account; build on-chain first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

(canRun ? describe : describe.skip)("Adelanto on a Yaci devnet", () => {
  it("streams pay to a Pay Account and claims it through the account", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // Fresh throwaway wallets, funded by the devnet faucet (amounts in ADA).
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
      return { wallet, address, words };
    };
    const employer = await newWallet(["10", "10000", "10000"]);
    const worker = await newWallet(["10", "1000"]);

    const network = await resolveNetwork(
      {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: employer.words,
      },
      provider,
    );

    const send = async (built: BuiltTx | Promise<BuiltTx>, address?: string) => {
      const tx = await built;
      await tx.sign();
      await tx.submit();
      await waitForTx(provider, tx.txHash, address);
      return tx.txHash;
    };
    const balance = async (address: string, unit: string) =>
      (await provider.fetchAddressUTxOs(address))
        .flatMap((u) => u.output.amount)
        .filter((a) => a.unit === unit)
        .reduce((sum, a) => sum + BigInt(a.quantity), 0n);

    // The employer is also the Settings admin and the tUSD admin here.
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

    const launch = await launchAdelantoSettings({
      provider,
      wallet: employer.wallet,
      network,
      params,
    });
    await send(launch.built, employer.address);
    const settings = new AdelantoSettings({
      provider,
      wallet: employer.wallet,
      network,
      deployment: launch.deployment,
    });
    expect((await settings.read()).params).toEqual(params);

    const adelanto = new Adelanto({ provider, network, settings: settings.ref });

    // tUSD for the employer.
    await send(adelanto.mintTestUsd(employer.wallet, 10_000n), employer.address);
    expect(await balance(employer.address, unit)).toBe(10_000n);

    // The worker opens a Pay Account.
    const opened = await adelanto.openAccount(worker.wallet);
    await send(opened.built, worker.address);
    const account = adelanto.account(opened.params);
    const { state } = await adelanto.fetchState(opened.params);
    expect(state).toEqual({ ownerAddress: worker.address, lien: null });

    // The employer streams 1,000 tUSD to the account over two minutes.
    const start = await adelanto.now();
    await send(
      adelanto.stream(employer.wallet, {
        accountHash: account.hash,
        asset: params,
        total: 1_000n,
        startTime: start,
        endTime: start + 120_000,
        recoveryTime: start + 600_000,
      }),
      employer.address,
    );
    expect(await adelanto.fetchStreams(account.hash)).toHaveLength(1);

    // Some pay vests; the worker claims it through the account.
    await wait(20_000);
    const before = await balance(worker.address, unit);
    const claim = await adelanto.claim(worker.wallet, opened.params, params);
    expect(claim.plan.claimed).toBeGreaterThan(0n);
    expect(claim.plan.claimed).toBeLessThan(1_000n);
    await send(claim.built, worker.address);

    expect(await balance(worker.address, unit)).toBe(before + claim.plan.ownerShare);
    const [left] = await adelanto.fetchStreams(account.hash);
    expect(left).toBeDefined();
    expect(BigInt(left!.utxo.output.amount.find((a) => a.unit === unit)!.quantity)).toBe(
      1_000n - claim.plan.claimed,
    );
    expect((await adelanto.fetchState(opened.params)).state.lien).toBeNull();
  }, 600_000);
});
