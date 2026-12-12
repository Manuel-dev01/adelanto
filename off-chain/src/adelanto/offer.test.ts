import {
  DEFAULT_PROTOCOL_PARAMETERS,
  deserializeAddress,
  guard,
  MeshWallet,
  output,
  pubKeyAddress,
  serializeAddressObj,
  TxBuilder,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { accountStateToData, accountTag } from "./data.js";
import { type OfferExpectation, verifyOffer } from "./offer.js";
import { advanceDebt } from "./parts.js";
import { accountScripts, hasPayAccount, vestingHash } from "./scripts.js";

// Offline: an offer-shaped transaction built and signed here, no network.

const OWNER = "a1".repeat(28);
const POLICY = "07".repeat(28);
const NAME = "74555344";
const UNIT = POLICY + NAME;
const OWNER_ADDRESS = serializeAddressObj(pubKeyAddress(OWNER), 0);
const PRINCIPAL = 100n;
const DEBT = advanceDebt(PRINCIPAL, 200);

describe.runIf(hasPayAccount())("verifyOffer", () => {
  const account = accountScripts(
    {
      owner: OWNER,
      seed: { txHash: "00".repeat(32), outputIndex: 0 },
      settingsPolicyId: "f6".repeat(28),
      settingsTokenName: "73657474696e6773",
      vestingHash: vestingHash(),
    },
    0,
  );
  let lender: MeshWallet;
  let lenderAddress: string;
  let lenderKey: string;

  beforeAll(async () => {
    lender = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    await lender.init();
    lenderAddress = await lender.getChangeAddress();
    lenderKey = deserializeAddress(lenderAddress).pubKeyHash;
  });

  /** An OpenAdvance-shaped transaction, signed by the lender unless `sign` is false. */
  async function offer(over: { debt?: bigint; principal?: bigint; signers?: string[]; sign?: boolean } = {}) {
    const builder = new TxBuilder({ network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS });
    const lien = { lenderKey, lenderAddress, debt: over.debt ?? DEBT, policyId: POLICY, assetName: NAME };
    const built = await builder.build(
      [
        output({
          address: account.stateAddress,
          value: { lovelace: 2_000_000n, [account.nftUnit]: 1n },
          datum: { type: "inline", data: accountStateToData({ ownerAddress: OWNER_ADDRESS, lien }) },
        }),
        output({
          address: OWNER_ADDRESS,
          value: { [UNIT]: over.principal ?? PRINCIPAL },
          datum: { type: "inline", data: accountTag(account.hash) },
        }),
        (over.signers ?? [OWNER, lenderKey]).map((keyHash) => guard.pubKey({ keyHash })),
      ],
      {
        payer: {
          changeAddress: lenderAddress,
          utxos: [
            {
              input: { txHash: "11".repeat(32), outputIndex: 0 },
              output: {
                address: lenderAddress,
                amount: [
                  { unit: "lovelace", quantity: "50000000" },
                  { unit: UNIT, quantity: "1000" },
                  { unit: account.nftUnit, quantity: "1" },
                ],
              },
            },
          ],
        },
      },
    );
    if (over.sign !== false) await built.sign({ signers: lender });
    return JSON.parse(JSON.stringify(built));
  }

  const expect_ = (json: unknown, over: Partial<OfferExpectation> = {}): OfferExpectation => ({
    json,
    network: "preprod",
    account,
    ownerKey: OWNER,
    principal: PRINCIPAL,
    debt: DEBT,
    lenderAddress,
    asset: { policyId: POLICY, assetName: NAME },
    ...over,
  });

  it("accepts the lender's signed offer for this account and these terms", async () => {
    const json = await offer();
    await expect(verifyOffer(expect_(json))).resolves.toEqual({ txHash: json.txHash });
  });

  it("refuses junk shaped like a BuiltTx", async () => {
    const junk = { kind: "BuiltTx", version: 1, txHash: "00".repeat(32), built: {} };
    await expect(verifyOffer(expect_(junk))).rejects.toThrow(/not a transaction this app can read/);
    await expect(verifyOffer(expect_("hello"))).rejects.toThrow(/not a transaction this app can read/);
  });

  it("refuses an offer the lender did not sign, or signed for another lender", async () => {
    await expect(verifyOffer(expect_(await offer({ sign: false })))).rejects.toThrow(/signed by the wallet/);
    const other = serializeAddressObj(pubKeyAddress("c3".repeat(28)), 0);
    await expect(verifyOffer(expect_(await offer(), { lenderAddress: other }))).rejects.toThrow(/signed by the wallet/);
  });

  it("refuses an offer with a tampered hash", async () => {
    const json = await offer();
    await expect(verifyOffer(expect_({ ...json, txHash: "00".repeat(32) }))).rejects.toThrow(/not a transaction this app can read/);
  });

  it("refuses an offer for other terms or another account", async () => {
    const json = await offer();
    await expect(verifyOffer(expect_(json, { debt: DEBT + 1n }))).rejects.toThrow(/terms/);
    await expect(verifyOffer(expect_(json, { principal: PRINCIPAL + 1n }))).rejects.toThrow(/principal/);
    await expect(verifyOffer(expect_(json, { asset: { policyId: POLICY, assetName: "" } }))).rejects.toThrow(/terms/);
    const another = accountScripts(
      {
        owner: OWNER,
        seed: { txHash: "00".repeat(32), outputIndex: 1 },
        settingsPolicyId: "f6".repeat(28),
        settingsTokenName: "73657474696e6773",
        vestingHash: vestingHash(),
      },
      0,
    );
    await expect(verifyOffer(expect_(json, { account: another }))).rejects.toThrow(/state/);
  });

  it("refuses an offer that does not require the worker's signature", async () => {
    await expect(verifyOffer(expect_(await offer({ signers: [lenderKey] })))).rejects.toThrow(/both/);
  });
});
