import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { DEFAULT_KEEPER_OPTIONS, type KeeperOptions, keeperPass } from "../keeper.js";
import { resolveNetwork, waitForTx } from "../node.js";
import { Adelanto, walletKeyHash } from "./client.js";
import type { Params } from "./data.js";
import { unitOf } from "./parts.js";
import { hasPayAccount } from "./scripts.js";
import { AdelantoSettings, launchAdelantoSettings } from "./settings.js";
import { TEST_USD_NAME, testUsdPolicy } from "./test-asset.js";

// End-to-end lifecycle of Adelanto on a local Yaci devnet (spec/adelanto.md
// §4): Settings, tUSD, open a Pay Account, stream to it, claim through it,
// take an advance, repay it from routed claims (owner-triggered, then
// lender-triggered by the lender's keeper).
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
  it("runs a Pay Account through stream, claim, advance and repayment", async () => {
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

    // ---- Advance: a lender pays the worker now against the unvested pay.
    const lender = await newWallet(["10", "1000"]);
    await send(adelanto.mintTestUsd(employer.wallet, 5_000n, lender.address), employer.address);
    expect(await balance(lender.address, unit)).toBe(5_000n);

    const quote = await adelanto.quoteAdvance(opened.params);
    expect(quote.collateral).toBeGreaterThan(0n);
    expect(quote.limit).toBeGreaterThan(0n);
    // A little under the limit, since the limit falls as time passes.
    const principal = (quote.limit * 9n) / 10n;
    const advance = await adelanto.advance(lender.wallet, opened.params, principal);
    const workerBefore = await balance(worker.address, unit);
    await advance.built.sign({ signers: [lender.wallet, worker.wallet] });
    await advance.built.submit();
    await waitForTx(provider, advance.built.txHash, worker.address);

    expect(await balance(worker.address, unit)).toBe(workerBefore + principal);
    const debt = advance.plan.debt;
    expect(debt).toBeGreaterThan(principal);
    const lien = (await adelanto.fetchState(opened.params)).state.lien;
    expect(lien).toMatchObject({ lenderKey: (await walletKeyHash(lender.wallet)).keyHash, debt });
    const lenderAfterAdvance = await balance(lender.address, unit);

    // A second advance on the same account is refused off-chain (and on-chain).
    await expect(adelanto.advance(lender.wallet, opened.params, 1n)).rejects.toThrow(/already/);

    // ---- The worker claims: everything released goes to the lender first.
    await wait(10_000);
    const routed = await adelanto.claim(worker.wallet, opened.params, params);
    expect(routed.plan.repay).toBe(routed.plan.claimed);
    expect(routed.plan.ownerShare).toBe(0n);
    expect(routed.plan.next.lien?.debt).toBe(debt - routed.plan.repay);
    await send(routed.built, worker.address);
    expect(await balance(lender.address, unit)).toBe(lenderAfterAdvance + routed.plan.repay);
    expect((await adelanto.fetchState(opened.params)).state.lien?.debt).toBe(
      debt - routed.plan.repay,
    );

    // ---- After the stream ends the lender's keeper (src/keeper.ts) claims
    // the rest: the debt is repaid in full, the worker gets what is over, and
    // the lien clears.
    const end = start + 120_000;
    await poll(() => adelanto.now(), (now) => now >= end, 180);
    const workerBeforeFinal = await balance(worker.address, unit);
    const lenderBeforeFinal = await balance(lender.address, unit);
    const keep = (wallet: MeshWallet, options: Partial<KeeperOptions>, dryRun = false) =>
      keeperPass({
        adelanto,
        provider,
        lender: wallet,
        accounts: [{ name: "worker", params: opened.params }],
        options: { ...DEFAULT_KEEPER_OPTIONS, ...options },
        dryRun,
      });
    // Read-only passes first: the lien is not the worker's to collect, and a
    // dry run decides to claim but submits nothing.
    const [notMine] = await keep(worker.wallet, { min: 1n });
    expect(notMine?.decision).toMatchObject({ action: "skip", reason: expect.stringMatching(/another lender/) });
    const [dry] = await keep(lender.wallet, {}, true);
    expect(dry?.decision).toMatchObject({ action: "claim", repay: debt - routed.plan.repay });
    expect(dry?.txHash).toBeUndefined();
    expect((await adelanto.fetchState(opened.params)).state.lien?.debt).toBe(debt - routed.plan.repay);
    // The stream's recovery time (start + 10 min) is within the default 24 h
    // margin, so the keeper claims whatever the minimum.
    const [kept] = await keep(lender.wallet, { min: 1_000_000n });
    expect(kept?.error).toBeUndefined();
    expect(kept?.decision).toMatchObject({ action: "claim", reason: expect.stringMatching(/recovery time/) });
    expect(kept?.txHash).toMatch(/^[0-9a-f]{64}$/);
    const final = { plan: kept!.plan! };
    expect(final.plan.repay).toBe(debt - routed.plan.repay);
    expect(final.plan.ownerShare).toBeGreaterThan(0n);
    expect(final.plan.next.lien).toBeNull();

    expect(await balance(lender.address, unit)).toBe(lenderBeforeFinal + final.plan.repay);
    expect(await balance(worker.address, unit)).toBe(workerBeforeFinal + final.plan.ownerShare);
    expect((await adelanto.fetchState(opened.params)).state.lien).toBeNull();
    expect(await adelanto.fetchStreams(account.hash)).toHaveLength(0);
    // The lender got back the principal plus the fee, and the stream paid
    // out exactly what the employer locked.
    expect(lenderBeforeFinal + final.plan.repay - (lenderAfterAdvance + principal)).toBe(debt - principal);
    expect(
      claim.plan.claimed + routed.plan.claimed + final.plan.claimed,
    ).toBe(1_000n);
  }, 900_000);
});
