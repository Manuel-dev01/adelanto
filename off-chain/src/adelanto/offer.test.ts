import {
  certificate,
  collateral,
  cst,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  deserializeAddress,
  type IEvaluator,
  MeshWallet,
  mint,
  output,
  type PartEntry,
  pubKeyAddress,
  serializeAddressObj,
  serializeData,
  serializeNativeScript,
  serializeRewardAddress,
  spend,
  TxBuilder,
  type UTxO,
  withdrawal,
} from "@meshsdk/core";
import { vestingDatumToData, vestingScriptAddress } from "@contracts-library/meshjs";
import { beforeAll, describe, expect, it } from "vitest";

import { accountStateToData } from "./data.js";
import { checkOfferSpends, type OfferExpectation, type ResolveOutputs, verifyOffer } from "./offer.js";
import { advanceDebt, openAdvanceParts, type Stream, streamDatum } from "./parts.js";
import { accountScripts, hasPayAccount, vestingHash } from "./scripts.js";

// Offline: an offer built here with the honest builder (openAdvanceParts),
// signed by a throwaway lender, then altered the ways a dishonest lender
// could. No network: spent outputs are resolved from a table, and a stand-in
// evaluator prices the scripts (their logic is pay_account's own tests').

const OWNER = "a1".repeat(28);
const EMPLOYER = "c3".repeat(28);
const POLICY = "07".repeat(28);
const NAME = "74555344";
const UNIT = POLICY + NAME;
const OWNER_ADDRESS = serializeAddressObj(pubKeyAddress(OWNER), 0);
const PRINCIPAL = 100n;
const FEE_BPS = 200;
const DEBT = advanceDebt(PRINCIPAL, FEE_BPS);
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const NOW = T0 + DAY;

/** Prices every redeemer at a fixed budget, so the builder needs no node. */
const evaluator: IEvaluator = {
  evaluateTx: async (tx) => {
    const tags: Record<string, "SPEND" | "MINT" | "CERT" | "REWARD" | "VOTE" | "PROPOSE"> = {
      spend: "SPEND",
      mint: "MINT",
      certificate: "CERT",
      withdrawal: "REWARD",
      vote: "VOTE",
      propose: "PROPOSE",
    };
    const redeemers = cst.Transaction.fromCbor(cst.TxCBOR(tx)).witnessSet().redeemers()?.toCore() ?? [];
    return redeemers.map((r) => ({ index: r.index, tag: tags[r.purpose]!, budget: { mem: 1_000_000, steps: 400_000_000 } }));
  },
};

const utxo = (txByte: string, address: string, amount: [string, bigint][], plutusData?: string): UTxO => ({
  input: { txHash: txByte.repeat(32), outputIndex: 0 },
  output: {
    address,
    amount: amount.map(([unit, q]) => ({ unit, quantity: q.toString() })),
    ...(plutusData === undefined ? {} : { plutusData }),
  },
});

describe.runIf(hasPayAccount())("advance offers", () => {
  const params = {
    owner: OWNER,
    seed: { txHash: "00".repeat(32), outputIndex: 0 },
    settingsPolicyId: "f6".repeat(28),
    settingsTokenName: "73657474696e6773",
    vestingHash: vestingHash(),
  };
  const account = accountScripts(params, 0);
  let lender: MeshWallet;
  let lenderAddress: string;
  let lenderKey: string;
  /** Every output an offer may spend, as the chain has it. */
  const chain = new Map<string, UTxO>();
  const resolve: ResolveOutputs = async (refs) =>
    refs.flatMap((r) => chain.get(`${r.txHash}#${r.outputIndex}`) ?? []);
  const add = (u: UTxO) => {
    chain.set(`${u.input.txHash}#${u.input.outputIndex}`, u);
    return u;
  };

  const stateUtxo = add(
    utxo(
      "e1",
      account.stateAddress,
      [
        ["lovelace", 2_000_000n],
        [account.nftUnit, 1n],
      ],
      serializeData(accountStateToData({ ownerAddress: OWNER_ADDRESS, lien: null }), "Mesh"),
    ),
  );
  const datum = streamDatum({
    accountHash: account.hash,
    employerKey: EMPLOYER,
    policyId: POLICY,
    assetName: NAME,
    total: 1_000n,
    startTime: T0,
    endTime: T0 + 10 * DAY,
    recoveryTime: T0 + 40 * DAY,
    networkId: 0,
  });
  const stream: Stream = {
    utxo: utxo(
      "e2",
      vestingScriptAddress(0),
      [
        ["lovelace", 2_000_000n],
        [UNIT, 1_000n],
      ],
      serializeData(vestingDatumToData(datum), "Mesh"),
    ),
    datum,
  };
  // Settings is only read; where it sits does not matter offline.
  const settingsUtxo = utxo("e3", serializeAddressObj(pubKeyAddress("f6".repeat(28)), 0), [["lovelace", 2_000_000n]]);
  /** A coin in the worker's own wallet, at the owner key. */
  const ownerCoin = add(utxo("e4", OWNER_ADDRESS, [["lovelace", 500_000_000n]]));
  let lenderCoin: UTxO;

  beforeAll(async () => {
    lender = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    await lender.init();
    lenderAddress = await lender.getChangeAddress();
    lenderKey = deserializeAddress(lenderAddress).pubKeyHash;
    lenderCoin = add(
      utxo("11", lenderAddress, [
        ["lovelace", 50_000_000n],
        [UNIT, 1_000n],
      ]),
    );
  });

  /**
   * An offer from the honest builder, `alter`ed, signed by the lender unless
   * `sign` is false, as `built.toJSON()` writes it.
   */
  async function offer(over: { alter?: (parts: PartEntry[]) => PartEntry[]; sign?: boolean } = {}) {
    const { parts } = openAdvanceParts({
      account,
      stateUtxo,
      state: { ownerAddress: OWNER_ADDRESS, lien: null },
      streams: [stream],
      settingsUtxo,
      params: { paused: false, maxAdvanceBps: 5000, feeBps: FEE_BPS, streamPolicyId: POLICY, streamAssetName: NAME },
      ownerKey: OWNER,
      lender: { keyHash: lenderKey, address: lenderAddress },
      principal: PRINCIPAL,
      validFrom: NOW,
    });
    const builder = new TxBuilder({
      network: "preprod",
      params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
      evaluator,
    });
    const built = await builder.build((over.alter ?? ((p) => p))(parts), {
      payer: { changeAddress: lenderAddress, utxos: [lenderCoin] },
    });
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
    resolve,
    ...over,
  });
  type AnyPart = { kind?: string; label?: string; credential?: { value: string } };
  const flat = (parts: PartEntry[]) => [parts].flat(9) as AnyPart[];

  describe("verifyOffer", () => {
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
      const other = serializeAddressObj(pubKeyAddress("c4".repeat(28)), 0);
      await expect(verifyOffer(expect_(await offer(), { lenderAddress: other }))).rejects.toThrow(/signed by the wallet/);
    });

    it("refuses an offer with a tampered hash", async () => {
      const json = await offer();
      await expect(verifyOffer(expect_({ ...json, txHash: "00".repeat(32) }))).rejects.toThrow(
        /not a transaction this app can read/,
      );
    });

    it("refuses an offer for other terms or another account", async () => {
      const json = await offer();
      await expect(verifyOffer(expect_(json, { debt: DEBT + 1n }))).rejects.toThrow(/terms/);
      await expect(verifyOffer(expect_(json, { principal: PRINCIPAL + 1n }))).rejects.toThrow(/principal/);
      await expect(verifyOffer(expect_(json, { asset: { policyId: POLICY, assetName: "" } }))).rejects.toThrow(/terms/);
      const another = accountScripts({ ...params, seed: { ...params.seed, outputIndex: 1 } }, 0);
      await expect(verifyOffer(expect_(json, { account: another }))).rejects.toThrow(/state/);
    });

    it("refuses an offer that does not require the worker's signature", async () => {
      const json = await offer({
        alter: (parts) => flat(parts).filter((p) => !(p.kind === "guard" && p.credential?.value === OWNER)) as PartEntry[],
      });
      await expect(verifyOffer(expect_(json))).rejects.toThrow(/both/);
    });

    it("refuses an offer that also spends the worker's coins", async () => {
      const json = await offer({ alter: (parts) => [...parts, spend.pubKey({ utxo: ownerCoin })] });
      await expect(verifyOffer(expect_(json))).rejects.toThrow(/spends coins from your own wallet/);
    });
  });

  describe("checkOfferSpends (server and approve screen)", () => {
    const check = async (json: Record<string, unknown>, resolveWith: ResolveOutputs = resolve) => {
      const built = await new TxBuilder({ network: "preprod" }).restore(json as never);
      return checkOfferSpends({
        tx: built.tx,
        partialTx: built.partialTx,
        account,
        ownerKey: OWNER,
        resolve: resolveWith,
      });
    };
    const ownerStake = () => serializeRewardAddress(OWNER, false, 0) as string;

    it("passes what the honest builder makes, keeping the state's ada", async () => {
      await expect(check(await offer())).resolves.toBeUndefined();
    });

    it("refuses a certificate: the worker's stake key deregistered, its deposit to the lender", async () => {
      const json = await offer({ alter: (parts) => [...parts, certificate.stakeDeregistration({ stake: ownerStake() })] });
      await expect(check(json)).rejects.toThrow(/\(a certificate\)\. An advance needs nothing of the kind/);
    });

    it("refuses a reward withdrawal from the worker's stake key", async () => {
      const json = await offer({
        alter: (parts) => [...parts, withdrawal.pubKey({ rewardAddress: ownerStake(), amount: 5_000_000n })],
      });
      await expect(check(json)).rejects.toThrow(/withdraws staking rewards/);
    });

    it("refuses a mint or a burn", async () => {
      const script = { type: "sig" as const, keyHash: lenderKey };
      const json = await offer({ alter: (parts) => [...parts, mint.native({ script, assets: { "74": 1n } })] });
      await expect(check(json)).rejects.toThrow(/mints or burns tokens/);
    });

    it("refuses an input at the worker's key", async () => {
      const json = await offer({ alter: (parts) => [...parts, spend.pubKey({ utxo: ownerCoin })] });
      await expect(check(json)).rejects.toThrow(/spends coins from your own wallet/);
    });

    it("refuses collateral at the worker's key", async () => {
      const json = await offer({ alter: (parts) => [...parts, collateral({ utxo: ownerCoin })] });
      await expect(check(json)).rejects.toThrow(/coins from your own wallet as collateral/);
    });

    it("refuses a coin the lender has not signed for (another of the worker's addresses)", async () => {
      const other = add(utxo("e5", serializeAddressObj(pubKeyAddress("d5".repeat(28)), 0), [["lovelace", 80_000_000n]]));
      const json = await offer({ alter: (parts) => [...parts, spend.pubKey({ utxo: other })] });
      await expect(check(json)).rejects.toThrow(/the lender has not signed for/);
    });

    it("refuses a script input other than the account's state", async () => {
      // A 1-of-1 native script on the worker's key, like a shared wallet.
      const script = { type: "sig" as const, keyHash: OWNER };
      const { address } = serializeNativeScript(script, undefined, 0);
      const coin = add(utxo("e6", address, [["lovelace", 30_000_000n]]));
      const json = await offer({ alter: (parts) => [...parts, spend.native({ utxo: coin, script })] });
      await expect(check(json)).rejects.toThrow(/held by a contract other than your Pay Account/);
    });

    it("refuses a state continuation with less ada than the state had", async () => {
      const lien = { lenderKey, lenderAddress, debt: DEBT, policyId: POLICY, assetName: NAME };
      const json = await offer({
        alter: (parts) =>
          flat(parts).map((p) =>
            p.kind === "output" && p.label === "state"
              ? output({
                  address: account.stateAddress,
                  value: { lovelace: 1_950_000n, [account.nftUnit]: 1n },
                  datum: { type: "inline", data: accountStateToData({ ownerAddress: OWNER_ADDRESS, lien }) },
                  label: "state",
                })
              : p,
          ) as PartEntry[],
      });
      await expect(check(json)).rejects.toThrow(/takes ada out of your Pay Account \(it holds 2 ada and would keep 1\.95\)/);
    });

    it("refuses an offer whose spent coins can't be found, or can't be read from the chain", async () => {
      const json = await offer();
      await expect(check(json, async () => [])).rejects.toThrow(/can't be found on chain/);
      const down: ResolveOutputs = async () => {
        throw new Error("provider down");
      };
      await expect(check(json, down)).rejects.toThrow(/Could not read the coins/);
    });

    it("reads the state's ada from the chain, not from the offer", async () => {
      // The chain says the state holds more than the offer was built against.
      const json = await offer();
      const richer: ResolveOutputs = async (refs) =>
        (await resolve(refs)).map((u) =>
          u.input.txHash === stateUtxo.input.txHash
            ? {
                ...u,
                output: {
                  ...u.output,
                  amount: [
                    { unit: "lovelace", quantity: "9000000" },
                    { unit: account.nftUnit, quantity: "1" },
                  ],
                },
              }
            : u,
        );
      await expect(check(json, richer)).rejects.toThrow(/takes ada out/);
    });
  });
});
