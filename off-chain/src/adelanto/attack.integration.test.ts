import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  MeshWallet,
  type PartEntry,
  TxBuilder,
  TxBuildError,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { resolveNetwork, waitForTx } from "../node.js";
import { Adelanto, walletKeyHash } from "./client.js";
import type { AccountState, Params } from "./data.js";
import { claimAccountParts, type StreamAsset, unitOf } from "./parts.js";
import { hasPayAccount } from "./scripts.js";
import { AdelantoSettings, launchAdelantoSettings } from "./settings.js";
import { TEST_USD_NAME, testUsdPolicy } from "./test-asset.js";

// The ledger itself refuses claims that go around `pay_account` (spec §9 R10,
// R13) on a local Yaci devnet. While a lien is open, two claims are built by
// hand from the same parts the client uses, past the client's own checks:
//
//   - the worker's, against a forged state with no lien: everything released
//     goes to the worker, nothing to the lender, and the lien is dropped;
//   - the lender's, with the owner's share left out: the lender keeps it.
//
// Each is built twice. With the builder's evaluator, it fails in `spend` of
// the state UTxO and nowhere else. Then without any evaluator, with a fixed
// script budget, signed and submitted: the node runs the scripts and refuses
// it. Last, the honest claim, built the same way (fixed budget, no
// evaluator), is accepted: the budget is enough, so the refusals were the
// scripts' verdict.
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
  describe("pay_account bypasses on a Yaci devnet", () => {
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

type Part = Exclude<PartEntry, false | null | undefined | readonly PartEntry[]>;

/** The parts of an entry, flattened, without the empty ones. */
function flatParts(entry: PartEntry): Part[] {
  if (entry === false || entry === null || entry === undefined) return [];
  if (Array.isArray(entry)) return entry.flatMap((e: PartEntry) => flatParts(e));
  return [entry as Part];
}

/**
 * The parts with a fixed budget on every script redeemer, so that a builder
 * without an evaluator can build them: the scripts then run only on the node.
 */
function withBudget(parts: Part[], budget: { mem: string; steps: string }): Part[] {
  return parts.map((part) => {
    const witness = (part as { witness?: { type: string; redeemer?: object } }).witness;
    if (witness?.type !== "plutus") return part;
    return { ...part, witness: { ...witness, redeemer: { ...witness.redeemer, exUnits: budget } } } as Part;
  });
}

/** Everything an error says, its causes included. */
function errorText(error: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  let e: unknown = error;
  while (e !== undefined && e !== null && !seen.has(e)) {
    seen.add(e);
    if (e instanceof Error) {
      parts.push(e.message);
      e = (e as { cause?: unknown }).cause;
    } else {
      parts.push(typeof e === "string" ? e : JSON.stringify(e));
      break;
    }
  }
  return parts.join(" <- ");
}

(canRun ? describe : describe.skip)("pay_account bypasses on a Yaci devnet", () => {
  it("the node refuses claims that skip the lender or the owner, and accepts the honest one", async () => {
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
      return { wallet, address };
    };
    const employer = await newWallet(["10", "10000"]);
    const worker = await newWallet(["10", "1000"]);
    const lender = await newWallet(["10", "1000"]);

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
        .flatMap((u: UTxO) => u.output.amount)
        .filter((a) => a.unit === unit)
        .reduce((sum, a) => sum + BigInt(a.quantity), 0n);

    // ---- Setup: Settings, tUSD, an account, a stream and an open advance.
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
    const settings = new AdelantoSettings({
      provider,
      wallet: employer.wallet,
      network,
      deployment: launch.deployment,
    });
    const adelanto = new Adelanto({ provider, network, settings: settings.ref });

    await send(adelanto.mintTestUsd(employer.wallet, 1_000n), employer.address);
    await send(adelanto.mintTestUsd(employer.wallet, 1_000n, lender.address), employer.address);

    const opened = await adelanto.openAccount(worker.wallet);
    await send(opened.built, worker.address);
    const account = adelanto.account(opened.params);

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

    // A small advance (debt 102), so a claim soon releases more than the
    // debt and a lender-triggered claim owes the worker a share.
    const advance = await adelanto.advance(lender.wallet, opened.params, 100n);
    await advance.built.sign({ signers: [lender.wallet, worker.wallet] });
    await advance.built.submit();
    await waitForTx(provider, advance.built.txHash, worker.address);
    const debt = advance.plan.debt;
    expect(debt).toBe(102n);
    expect((await adelanto.fetchState(opened.params)).state.lien?.debt).toBe(debt);

    // Wait until more than the debt has vested.
    await poll(() => adelanto.now(), (now) => now >= start + 30_000, 120);

    const { keyHash: workerKey } = await walletKeyHash(worker.wallet);
    const { keyHash: lenderKey } = await walletKeyHash(lender.wallet);
    const pp = await provider.fetchProtocolParameters();
    // A third of the transaction's script budget for each of its three
    // redeemers (state, stream, withdraw-0): many times what they use.
    const budget = {
      mem: String(Math.floor(Number(pp.maxTxExMem) / 3)),
      steps: String(Math.floor(Number(pp.maxTxExSteps) / 3)),
    };
    const unevaluated = new TxBuilder({ network, provider, evaluator: null });

    /** The claim's parts at the chain's "now", as `role`, from `state`. */
    const claimParts = async (role: "owner" | "lender", forge: (s: AccountState) => AccountState) => {
      const { utxo: stateUtxo, state } = await adelanto.fetchState(opened.params);
      const lien = state.lien!;
      const asset: StreamAsset = { policyId: lien.policyId, assetName: lien.assetName };
      const validFrom = await adelanto.now();
      const streams = await adelanto.fetchStreams(account.hash, { asset, now: validFrom });
      const claim = claimAccountParts({
        account,
        stateUtxo,
        state: forge(state),
        streams,
        validFrom,
        signer: { role, keyHash: role === "owner" ? workerKey : lenderKey },
        asset,
      });
      expect(claim.streams).toHaveLength(1);
      return { ...claim, parts: flatParts(claim.parts), honest: planHonest(state, claim.plan.claimed) };
    };
    const planHonest = (state: AccountState, claimed: bigint) => {
      const repay = claimed < state.lien!.debt ? claimed : state.lien!.debt;
      return { repay, ownerShare: claimed - repay };
    };

    /** The builder's evaluator refuses the parts, in the state's `spend` only. */
    const refusedByEvaluator = async (parts: Part[], payer: MeshWallet) => {
      const err = await adelanto.builder.build(parts, { payer }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(TxBuildError.is(err, "EVALUATION_FAILED")).toBe(true);
      const { failures } = (err as TxBuildError<"EVALUATION_FAILED">).details;
      expect(failures.length).toBe(1);
      expect(failures[0]).toMatchObject({ part: "spend", label: "state" });
      return failures;
    };

    /** Built with no evaluator, signed and submitted: the node refuses it. */
    const refusedByNode = async (parts: Part[], payer: MeshWallet) => {
      const built = await unevaluated.build(withBudget(parts, budget), { payer });
      await built.sign();
      const err = await provider.submitTx(built.signedTx!).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeDefined();
      const text = errorText(err);
      // A phase-2 (script) failure, as the ledger reports it.
      expect(text).toMatch(/PlutusFailure|ValidationTagMismatch|FailedUnexpectedly/);
      return text;
    };

    const stateBefore = await adelanto.fetchState(opened.params);
    const lenderBefore = await balance(lender.address, unit);
    const workerBefore = await balance(worker.address, unit);

    // ---- Attack 1: the worker claims as if there were no lien (R10, R12).
    const stripped = await claimParts("owner", (s) => ({ ...s, lien: null }));
    expect(stripped.plan.repay).toBe(0n);
    expect(stripped.parts.some((p) => p.label === "repayment")).toBe(false);
    expect(stripped.honest.repay).toBe(debt);
    await refusedByEvaluator(stripped.parts, worker.wallet);
    const nodeSaid1 = await refusedByNode(stripped.parts, worker.wallet);
    console.log("Refused by the node (worker skips the lender):", nodeSaid1.slice(0, 600));

    // ---- Attack 2: the lender's claim keeps the worker's share (R13).
    const lenderClaim = await claimParts("lender", (s) => s);
    expect(lenderClaim.plan.ownerShare).toBeGreaterThan(0n);
    const keepsShare = lenderClaim.parts.filter((p) => p.label !== "owner share");
    expect(keepsShare.length).toBe(lenderClaim.parts.length - 1);
    await refusedByEvaluator(keepsShare, lender.wallet);
    const nodeSaid2 = await refusedByNode(keepsShare, lender.wallet);
    console.log("Refused by the node (lender keeps the worker's share):", nodeSaid2.slice(0, 600));

    // Nothing moved: the same state UTxO, the lien and every balance as before.
    const stateAfter = await adelanto.fetchState(opened.params);
    expect(stateAfter.utxo.input).toEqual(stateBefore.utxo.input);
    expect(stateAfter.state.lien?.debt).toBe(debt);
    expect(await balance(lender.address, unit)).toBe(lenderBefore);
    expect(await balance(worker.address, unit)).toBe(workerBefore);

    // ---- Control: the honest worker claim, built the same way (fixed
    // budget, no evaluator), is accepted by the node and repays the lender.
    const honest = await claimParts("owner", (s) => s);
    expect(honest.plan.repay).toBe(debt);
    const built = await unevaluated.build(withBudget(honest.parts, budget), { payer: worker.wallet });
    await send(built, worker.address);
    expect((await adelanto.fetchState(opened.params)).state.lien).toBeNull();
    expect(await balance(lender.address, unit)).toBe(lenderBefore + debt);
    expect(await balance(worker.address, unit)).toBe(workerBefore + honest.plan.ownerShare);
  }, 600_000);
});
