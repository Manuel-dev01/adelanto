import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { applyCborEncoding, resolveScriptHash, serializePlutusScript } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { type AccountParams, accountScripts, hasPayAccount, vestingHash } from "./adelanto/scripts.js";
import { TEST_USD_NAME, testUsdPolicy } from "./adelanto/test-asset.js";
import { type TreasuryDeployment, treasuryScripts } from "./adelanto/treasury.js";
import { bundledBlueprint } from "./blueprint.js";
import { type SettingsDeployment, settingsRefFor } from "./settings.js";

// The scripts deployed on preprod (deployments/preprod.json, the hashes in
// the README) must still be the ones this code builds. If the on-chain code,
// the library pin or a derivation changes any of them, this fails: the
// addresses in the README and every existing account would no longer match.
// Offline: the blueprint and the library's precompiled scripts only.

type PreprodRecord = {
  settings: SettingsDeployment;
  accounts: { worker: AccountParams };
  payAccountBlueprintHash: string;
  accountIds: { worker: string };
  tusdUnit: string;
  treasury: TreasuryDeployment;
  treasuryIds: {
    walletHash: string;
    address: string;
    membersSettingsPolicy: string;
    membersSettingsAddress: string;
    fullRecipientAllowList: string;
    recipientDatumCheck: string;
    feeCap: string;
  };
};

const here = dirname(fileURLToPath(import.meta.url));
const record = JSON.parse(
  readFileSync(resolve(here, "..", "..", "deployments", "preprod.json"), "utf-8"),
) as PreprodRecord;
const PREPROD = 0;

describe("the preprod deployment record", () => {
  it.runIf(hasPayAccount())("pay_account in the blueprint has the deployed hash, before parameters", () => {
    const entries = bundledBlueprint!.validators.filter((v) => v.title.startsWith("pay_account.pay_account."));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.hash, entry.title).toBe(record.payAccountBlueprintHash);
      // The blueprint's code is CBOR-encoded once; a script hash is taken over it wrapped once more.
      expect(resolveScriptHash(applyCborEncoding(entry.compiledCode), "V3"), entry.title).toBe(
        record.payAccountBlueprintHash,
      );
    }
  });

  it.runIf(hasPayAccount())("the worker's account, with its parameters applied, is the deployed one", () => {
    expect(accountScripts(record.accounts.worker, PREPROD).hash).toBe(record.accountIds.worker);
  });

  it("the stream validator is the library's linear vesting at its published hash", () => {
    expect(vestingHash()).toBe(record.accounts.worker.vestingHash);
  });

  it("the Settings the account reads derive from the recorded Settings deployment", () => {
    const ref = settingsRefFor(record.settings, PREPROD);
    expect(ref.policyId).toBe(record.accounts.worker.settingsPolicyId);
    expect(ref.tokenName).toBe(record.accounts.worker.settingsTokenName);
  });

  it("tUSD is the test policy of the Settings admin's key", () => {
    expect(testUsdPolicy(record.settings.authKeyHash).policyId + TEST_USD_NAME).toBe(record.tusdUnit);
  });

  it("the employer treasury's scripts derive from its recorded deployment", () => {
    const scripts = treasuryScripts(record.treasury, PREPROD);
    const hashOf = (s: { code: string; version: "V1" | "V2" | "V3" }) => resolveScriptHash(s.code, s.version);
    expect({
      walletHash: scripts.walletHash,
      address: scripts.address,
      membersSettingsPolicy: scripts.settings.policyId,
      membersSettingsAddress: scripts.settings.address,
      fullRecipientAllowList: hashOf(scripts.recipients),
      recipientDatumCheck: hashOf(scripts.streamCheck),
      feeCap: hashOf(scripts.feeCap),
    }).toEqual(record.treasuryIds);
    expect(serializePlutusScript(scripts.wallet, undefined, PREPROD).address).toBe(record.treasuryIds.address);
  });
});
