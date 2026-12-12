// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MeshWallet } from "@meshsdk/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  BUSY,
  claimDemo,
  dailyCap,
  DEMO,
  demoEnabled,
  excludedInputs,
  faucetError,
  heldInputs,
  pruneDemo,
  releaseDemo,
  requireDemo,
  upstreamProvider,
  withFaucet,
} from "./demo";
import { read, RequestError, type StoreData } from "./store";

const empty = (): StoreData => ({ version: 1, accounts: [], advances: [] });
const KEY = "01".repeat(28);
const OTHER = "02".repeat(28);
const HOUR = 3_600_000;

function refused(run: () => unknown): RequestError {
  try {
    run();
  } catch (error) {
    if (error instanceof RequestError) return error;
    throw error;
  }
  throw new Error("expected a RequestError");
}

describe("demo wallet switch", () => {
  it("is off, and every demo request refused, when the mnemonic is unset or blank", () => {
    expect(demoEnabled({})).toBe(false);
    expect(demoEnabled({ ADELANTO_FAUCET_MNEMONIC: "  " })).toBe(false);
    expect(refused(() => requireDemo({})).status).toBe(404);
    expect(demoEnabled({ ADELANTO_FAUCET_MNEMONIC: "word ".repeat(24) })).toBe(true);
    expect(() => requireDemo({ ADELANTO_FAUCET_MNEMONIC: "word ".repeat(24) })).not.toThrow();
  });

  it("reads the daily cap, defaulting to 40", () => {
    expect(dailyCap({})).toBe(40);
    expect(dailyCap({ ADELANTO_FAUCET_DAILY_CAP: "5" })).toBe(5);
    expect(dailyCap({ ADELANTO_FAUCET_DAILY_CAP: "0" })).toBe(0);
    expect(dailyCap({ ADELANTO_FAUCET_DAILY_CAP: "-1" })).toBe(40);
    expect(dailyCap({ ADELANTO_FAUCET_DAILY_CAP: "lots" })).toBe(40);
  });
});

describe("demo wallet caps", () => {
  it("gives each key each kind once per 24 hours", () => {
    const data = empty();
    claimDemo(data, { kind: "fund", key: KEY }, 0, "a", 40);
    releaseDemo(data, "a", { spent: [], holdMs: 0 }, 1);
    const again = refused(() => claimDemo(data, { kind: "fund", key: KEY }, HOUR, "b", 40));
    expect(again.status).toBe(429);
    expect(again.message).toMatch(/already got test money/);
    // Another kind, and another key, are not held back.
    claimDemo(data, { kind: "stream", key: KEY }, HOUR, "c", 40);
    releaseDemo(data, "c", { spent: [], holdMs: 0 }, HOUR);
    claimDemo(data, { kind: "fund", key: OTHER }, HOUR, "d", 40);
    releaseDemo(data, "d", { spent: [], holdMs: 0 }, HOUR);
    // A day later the first key may ask again.
    claimDemo(data, { kind: "fund", key: KEY }, DEMO.windowMs + 1, "e", 40);
  });

  it("stops each kind at the daily cap, across keys", () => {
    const data = empty();
    for (let i = 0; i < 3; i++) {
      claimDemo(data, { kind: "fund", key: `k${i}` }, i, `l${i}`, 3);
      releaseDemo(data, `l${i}`, { spent: [], holdMs: 0 }, i);
    }
    const capped = refused(() => claimDemo(data, { kind: "fund", key: "k9" }, 10, "x", 3));
    expect(capped.status).toBe(429);
    expect(capped.message).toMatch(/all it can for today/);
    // Streams have their own count.
    claimDemo(data, { kind: "stream", key: "acct" }, 10, "y", 3);
    // Claims older than a day leave the count.
    releaseDemo(data, "y", { spent: [], holdMs: 0 }, 10);
    claimDemo(data, { kind: "fund", key: "k9" }, DEMO.windowMs + 5, "z", 3);
  });

  it("drops the claim of a request that failed", () => {
    const data = empty();
    claimDemo(data, { kind: "fund", key: KEY }, 0, "a", 40);
    releaseDemo(data, "a", null, 1);
    expect(data.demo?.claims).toEqual([]);
    claimDemo(data, { kind: "fund", key: KEY }, 2, "b", 40);
  });

  it("counts a demo offer only while it is offered or taken", () => {
    const data = empty();
    const advance = { id: "adv", accountId: "acct", principal: "100", status: "requested" as const, createdAt: 0, updatedAt: 0 };
    data.advances.push({ ...advance });
    claimDemo(data, { kind: "lend", key: "acct", ref: "adv" }, 0, "a", 40);
    releaseDemo(data, "a", { spent: [], holdMs: 0 }, 1);
    data.advances[0]!.status = "offered";
    expect(refused(() => claimDemo(data, { kind: "lend", key: "acct", ref: "adv2" }, 2, "b", 40)).status).toBe(429);
    data.advances[0]!.status = "completed";
    expect(refused(() => claimDemo(data, { kind: "lend", key: "acct", ref: "adv2" }, 2, "b", 40)).status).toBe(429);
    // Declined by the worker: they may ask the demo lender again.
    data.advances[0]!.status = "cancelled";
    claimDemo(data, { kind: "lend", key: "acct", ref: "adv2" }, 3, "c", 40);
  });
});

describe("demo wallet lock", () => {
  it("lets one request build at a time, and answers BUSY to the others", () => {
    const data = empty();
    claimDemo(data, { kind: "fund", key: KEY }, 0, "a", 40);
    const busy = refused(() => claimDemo(data, { kind: "fund", key: OTHER }, 1, "b", 40));
    expect(busy.status).toBe(429);
    expect(busy.message).toBe(BUSY);
    // Only the holder releases it.
    releaseDemo(data, "b", null, 2);
    expect(data.demo?.lock?.id).toBe("a");
    releaseDemo(data, "a", { spent: [], holdMs: 0 }, 2);
    claimDemo(data, { kind: "fund", key: OTHER }, 3, "b", 40);
  });

  it("frees a lock left by a request that died, and drops its pending claim", () => {
    const data = empty();
    claimDemo(data, { kind: "fund", key: KEY }, 0, "a", 40);
    claimDemo(data, { kind: "fund", key: KEY }, DEMO.lockMs + 1, "b", 40);
    expect(data.demo?.lock?.id).toBe("b");
    expect(data.demo?.claims?.map((c) => c.pending)).toEqual(["b"]);
  });
});

describe("demo wallet inputs", () => {
  it("keeps spent inputs out of coin selection until their hold ends", () => {
    const data = empty();
    claimDemo(data, { kind: "fund", key: KEY }, 0, "a", 40);
    releaseDemo(data, "a", { spent: ["aa#0", "bb#1"], holdMs: DEMO.spentMs }, 0);
    expect(excludedInputs(data, 1)).toEqual(new Set(["aa#0", "bb#1"]));
    expect(excludedInputs(data, DEMO.spentMs + 1)).toEqual(new Set());
    pruneDemo(data.demo!, DEMO.spentMs + 1);
    expect(data.demo?.spent).toEqual({});
  });

  it("never shortens a longer hold (a waiting offer's inputs)", () => {
    const data = empty();
    releaseDemo(data, "a", { spent: ["aa#0"], holdMs: DEMO.offerHoldMs }, 0);
    releaseDemo(data, "b", { spent: ["aa#0"], holdMs: DEMO.spentMs }, 0);
    expect(excludedInputs(data, DEMO.spentMs + 1)).toEqual(new Set(["aa#0"]));
  });

  it("holds a transaction's inputs and collateral", () => {
    const utxo = (txHash: string, outputIndex: number) => ({ txHash, outputIndex }) as never;
    expect(heldInputs({ inputs: [utxo("AA", 0)], collateral: { inputs: [utxo("bb", 2)], total: 0n } })).toEqual([
      "aa#0",
      "bb#2",
    ]);
    expect(heldInputs({ inputs: [utxo("cc", 1)] })).toEqual(["cc#1"]);
  });
});

describe("demo wallet errors", () => {
  it("names a wallet out of funds or behind the chain in plain words", () => {
    const poor = Object.assign(new Error("not enough"), { code: "INSUFFICIENT_FUNDS" });
    expect(faucetError(poor).message).toMatch(/run out of test money/);
    expect(faucetError(new Error("BadInputsUTxO")).message).toMatch(/catching up/);
    expect((faucetError(new Error("A principal of 9 is over the limit of 2")) as RequestError).status).toBe(409);
    const known = new RequestError("x", 418);
    expect(faucetError(known)).toBe(known);
  });
});

// The whole sequence through the file store, with the demo wallet's keys but
// no chain: lock, claim, release, inputs.
describe("withFaucet", () => {
  const saved = { ...process.env };
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "adelanto-demo-"));
    Object.assign(process.env, {
      ADELANTO_DATA_DIR: dir,
      ADELANTO_FAUCET_MNEMONIC: (MeshWallet.brew() as string[]).join(" "),
      ADELANTO_FAUCET_DAILY_CAP: "",
      CARDANO_NETWORK: "preprod",
      ADELANTO_SETTINGS_SEED_TX: "5a".repeat(32),
      ADELANTO_SETTINGS_SEED_INDEX: "0",
      ADELANTO_SETTINGS_AUTH_KEY_HASH: "da".repeat(28),
      ADELANTO_SETTINGS_APPLY_DELAY: "0",
      ADELANTO_TUSD_UNIT: `${"60".repeat(28)}74555344`,
      BLOCKFROST_PROJECT_ID: "",
      KV_REST_API_URL: "",
      UPSTASH_REDIS_REST_URL: "",
    });
  });

  afterEach(async () => {
    process.env = { ...saved };
    await rm(dir, { recursive: true, force: true });
  });

  it("records the claim and the spent inputs, and frees the lock", async () => {
    const result = await withFaucet({ kind: "fund", key: KEY }, async (faucet) => {
      expect(faucet.address).toMatch(/^addr_test1/);
      expect(faucet.keyHash).toMatch(/^[0-9a-f]{56}$/);
      return { result: "sent", spent: ["aa#0"], holdMs: DEMO.spentMs };
    });
    expect(result).toBe("sent");
    const { demo } = await read();
    expect(demo?.lock).toBeUndefined();
    expect(demo?.claims).toMatchObject([{ kind: "fund", key: KEY }]);
    expect(demo?.claims?.[0]?.pending).toBeUndefined();
    expect(Object.keys(demo?.spent ?? {})).toEqual(["aa#0"]);
  });

  it("leaves the inputs it holds out of the next build", async () => {
    await withFaucet({ kind: "fund", key: KEY }, async () => ({ result: 1, spent: ["aa#0"], holdMs: DEMO.spentMs }));
    await withFaucet({ kind: "fund", key: OTHER }, async (faucet) => {
      // The payer is the wallet with those inputs taken out; here it has no UTxOs to read.
      expect(typeof faucet.payer.getChangeAddress).toBe("function");
      return { result: 2, spent: [], holdMs: 0 };
    });
    const data = await read();
    expect(excludedInputs(data, Date.now())).toEqual(new Set(["aa#0"]));
  });

  it("answers BUSY while another request holds the wallet", async () => {
    let finish: () => void = () => undefined;
    const first = withFaucet({ kind: "fund", key: KEY }, () =>
      new Promise<{ result: number; spent: string[]; holdMs: number }>((resolve) => {
        finish = () => resolve({ result: 1, spent: [], holdMs: 0 });
      }),
    );
    await new Promise((r) => setTimeout(r, 200));
    const second = withFaucet({ kind: "fund", key: OTHER }, async () => ({ result: 2, spent: [], holdMs: 0 }));
    await expect(second).rejects.toMatchObject({ message: BUSY, status: 429 });
    finish();
    await first;
  }, 15_000);

  it("drops the claim when the build fails, and keeps the secret out of the error", async () => {
    const words = process.env.ADELANTO_FAUCET_MNEMONIC!;
    const failed = withFaucet({ kind: "fund", key: KEY }, async () => {
      throw new Error("boom");
    });
    await expect(failed).rejects.toMatchObject({ status: 502 });
    await expect(failed).rejects.not.toMatchObject({ message: expect.stringContaining(words.split(" ")[0]!) });
    const { demo } = await read();
    expect(demo?.claims).toEqual([]);
    expect(demo?.lock).toBeUndefined();
  });

  it("refuses a bad mnemonic without quoting it", async () => {
    process.env.ADELANTO_FAUCET_MNEMONIC = "secretword1 secretword2";
    const failed = withFaucet({ kind: "fund", key: KEY }, async () => ({ result: 1, spent: [], holdMs: 0 }));
    await expect(failed).rejects.toThrow(/not a valid wallet mnemonic/);
    await expect(failed).rejects.not.toThrow(/secretword/);
    expect((await read()).demo?.claims).toEqual([]);
  });
});

describe("upstreamProvider", () => {
  type Headers = Record<string, unknown> & { common: Record<string, string> };
  const headersOf = (provider: unknown): Headers =>
    (provider as { _axiosInstance: { defaults: { headers: Headers } } })._axiosInstance.defaults.headers;

  it("sends no Authorization header to keyless Koios (Mesh alone would send Bearer undefined)", () => {
    const headers = headersOf(upstreamProvider("koios", "https://preprod.koios.rest/api/v1", {}));
    expect(headers.Authorization).toBeUndefined();
    expect(headers.common.Authorization).toBeUndefined();
  });

  it("sends the Koios token when one is set", () => {
    const headers = headersOf(
      upstreamProvider("koios", "https://preprod.koios.rest/api/v1", { Authorization: "Bearer t" }),
    );
    expect(headers.common.Authorization).toBe("Bearer t");
    expect(headers.Authorization).toBeUndefined();
  });

  it("sends the Blockfrost key headers", () => {
    const headers = headersOf(upstreamProvider("blockfrost", "https://example.test/api/v0", { project_id: "k" }));
    expect(headers.common.project_id).toBe("k");
  });
});
