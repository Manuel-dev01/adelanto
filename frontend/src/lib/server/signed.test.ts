// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { deserializeAddress, MeshWallet } from "@meshsdk/core";
import { type RequestAuth, signRequest } from "adelanto-off-chain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { POST as advancePost } from "../../app/api/advances/[id]/route";
import { readSigned, requireSigner, type Signer, spendNonce, verifySigned } from "./signed";
import { LIMITS, read, RequestError, type StoreData, update } from "./store";

// Real CIP-8 signatures from throwaway wallets, made here (no network).

type TestWallet = { address: string; keyHash: string; sign: (request: Signed, now?: number) => Promise<RequestAuth> };
type Signed = { action: string; target: string; body: Record<string, unknown> };

async function throwaway(): Promise<TestWallet> {
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return {
    address,
    keyHash: deserializeAddress(address).pubKeyHash,
    sign: (request, now) => signRequest((payload) => wallet.signData(payload, address), address, request, now),
  };
}

async function refusal(promise: Promise<unknown>): Promise<RequestError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RequestError) return error;
    throw error;
  }
  throw new Error("expected a RequestError");
}

const NOW = Date.UTC(2026, 11, 11, 12);
const REQUEST: Signed = {
  action: "request-advance",
  target: "/api/advances",
  body: { accountId: "ab".repeat(28), principal: "100" },
};

let worker: TestWallet;
let other: TestWallet;
let dataDir: string;

beforeAll(async () => {
  [worker, other] = await Promise.all([throwaway(), throwaway()]);
  dataDir = await mkdtemp(path.join(tmpdir(), "adelanto-signed-"));
  process.env.ADELANTO_DATA_DIR = dataDir;
}, 30_000);

afterAll(async () => {
  delete process.env.ADELANTO_DATA_DIR;
  await rm(dataDir, { recursive: true, force: true });
});

describe("signed requests", () => {
  it("accepts the right party, and names its payment key hash", async () => {
    const auth = await worker.sign(REQUEST, NOW);
    const signer = await verifySigned(auth, REQUEST, NOW + 60_000);
    expect(signer.keyHash).toBe(worker.keyHash);
    expect(() => requireSigner(signer, [worker.keyHash], "no")).not.toThrow();
  });

  it("refuses another wallet's key", async () => {
    // Valid, but from someone who is not entitled: 403.
    const signer = await verifySigned(await other.sign(REQUEST, NOW), REQUEST, NOW);
    let error: unknown;
    try {
      requireSigner(signer, [worker.keyHash], "Only the owner");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(RequestError);
    expect((error as RequestError).status).toBe(403);
    // Another wallet's signature passed off as the worker's address: 401.
    const forged = { ...(await other.sign(REQUEST, NOW)), address: worker.address };
    expect((await refusal(verifySigned(forged, REQUEST, NOW))).status).toBe(401);
  });

  it("refuses a tampered body, another action or another target", async () => {
    const auth = await worker.sign(REQUEST, NOW);
    const tampered = { ...REQUEST, body: { ...REQUEST.body, principal: "1000" } };
    expect((await refusal(verifySigned(auth, tampered, NOW))).message).toMatch(/does not match/);
    expect((await refusal(verifySigned(auth, { ...REQUEST, action: "cancel" }, NOW))).status).toBe(401);
    expect((await refusal(verifySigned(auth, { ...REQUEST, target: "/api/accounts" }, NOW))).status).toBe(401);
    // The text changed after signing: the signature no longer covers it.
    const edited = { ...auth, message: auth.message.replace(/nonce: \w+/, `nonce: ${"0".repeat(32)}`) };
    expect((await refusal(verifySigned(edited, REQUEST, NOW))).message).toMatch(/not valid/);
  });

  it("refuses a message issued more than ten minutes away from now", async () => {
    const auth = await worker.sign(REQUEST, NOW - 11 * 60_000);
    expect((await refusal(verifySigned(auth, REQUEST, NOW))).message).toMatch(/expired/);
    const ahead = await worker.sign(REQUEST, NOW + 11 * 60_000);
    expect((await refusal(verifySigned(ahead, REQUEST, NOW))).status).toBe(401);
  });

  it("refuses a request without a signature", async () => {
    expect((await refusal(verifySigned(undefined, REQUEST, NOW))).status).toBe(401);
    expect((await refusal(verifySigned({ message: "hi" }, REQUEST, NOW))).status).toBe(401);
  });

  it("accepts a nonce once, and forgets it once its message has expired", () => {
    const data: StoreData = { version: 1, accounts: [], advances: [] };
    const signer: Signer = { keyHash: "aa", nonce: "11".repeat(16), expires: NOW + 1_000 };
    spendNonce(data, signer, NOW);
    expect(() => spendNonce(data, signer, NOW)).toThrow(/already used/);
    spendNonce(data, { ...signer, nonce: "22".repeat(16), expires: NOW + 5_000 }, NOW + 2_000);
    expect(Object.keys(data.nonces!)).toEqual([`aa:${"22".repeat(16)}`]);
  });

  it("keeps nonces per key: one key cannot fill the table for everyone", () => {
    const data: StoreData = { version: 1, accounts: [], advances: [] };
    const nonce = (i: number) => i.toString(16).padStart(32, "0");
    for (let i = 0; i < LIMITS.noncesPerSigner; i++) {
      spendNonce(data, { keyHash: "aa", nonce: nonce(i), expires: NOW + 60_000 }, NOW);
    }
    const flood = (() => {
      try {
        spendNonce(data, { keyHash: "aa", nonce: nonce(999), expires: NOW + 60_000 }, NOW);
      } catch (error) {
        return error as RequestError;
      }
    })();
    expect(flood?.status).toBe(429);
    // Another key is unaffected, and the same nonce from another key is its own.
    expect(() => spendNonce(data, { keyHash: "bb", nonce: nonce(0), expires: NOW + 60_000 }, NOW)).not.toThrow();
    // Once the flood's messages expire, the key may sign again.
    expect(() =>
      spendNonce(data, { keyHash: "aa", nonce: nonce(1000), expires: NOW + 200_000 }, NOW + 120_000),
    ).not.toThrow();
  });

  it("refuses a replayed request through the store", async () => {
    const auth = await worker.sign(REQUEST);
    const post = () =>
      new Request("http://localhost/api/advances", {
        method: "POST",
        body: JSON.stringify({ ...REQUEST.body, auth }),
      });
    const first = await readSigned(post(), REQUEST.target, { action: REQUEST.action });
    expect(first.body).toEqual(REQUEST.body);
    expect(first.signer.keyHash).toBe(worker.keyHash);
    const again = await refusal(readSigned(post(), REQUEST.target, { action: REQUEST.action }));
    expect(again.status).toBe(401);
    expect(again.message).toMatch(/already used/);
  });
});

describe("advance route", () => {
  it("lets the account's owner cancel, and refuses anyone else", async () => {
    const accountId = "cd".repeat(28);
    const id = "8d6f3f9e-2c1a-4b7e-9a51-0f2a3c4d5e6f";
    await update((data) => {
      data.accounts.push({
        id: accountId,
        label: "Test",
        createdAt: 0,
        params: {
          owner: worker.keyHash,
          seed: { txHash: "00".repeat(32), outputIndex: 0 },
          settingsPolicyId: "00".repeat(28),
          settingsTokenName: "",
          vestingHash: "00".repeat(28),
        },
      });
      data.advances.push({ id, accountId, principal: "100", status: "requested", createdAt: 0, updatedAt: 0 });
    });
    const target = `/api/advances/${id}`;
    const call = async (wallet: TestWallet | null) => {
      const body = { action: "cancel" };
      const auth = wallet ? await wallet.sign({ action: "cancel", target, body }) : undefined;
      const response = await advancePost(
        new Request(`http://localhost${target}`, { method: "POST", body: JSON.stringify({ ...body, auth }) }),
        { params: Promise.resolve({ id }) },
      );
      return { status: response.status, body: (await response.json()) as { error?: string } };
    };

    expect((await call(null)).status).toBe(401);
    const stranger = await call(other);
    expect(stranger.status).toBe(403);
    expect(stranger.body.error).toMatch(/Only the worker/);
    expect((await read()).advances.find((a) => a.id === id)?.status).toBe("requested");

    expect((await call(worker)).status).toBe(200);
    expect((await read()).advances.find((a) => a.id === id)?.status).toBe("cancelled");
  });

  it("refuses a junk offer with 400, and leaves the request open to real lenders", async () => {
    Object.assign(process.env, {
      CARDANO_NETWORK: "preprod",
      ADELANTO_SETTINGS_SEED_TX: "00".repeat(32),
      ADELANTO_SETTINGS_SEED_INDEX: "0",
      ADELANTO_SETTINGS_AUTH_KEY_HASH: "00".repeat(28),
      ADELANTO_TUSD_UNIT: `${"07".repeat(28)}74555344`,
    });
    const accountId = "ef".repeat(28);
    const id = "9d6f3f9e-2c1a-4b7e-9a51-0f2a3c4d5e6f";
    await update((data) => {
      data.accounts.push({
        id: accountId,
        label: "Test",
        createdAt: 0,
        params: {
          owner: worker.keyHash,
          seed: { txHash: "00".repeat(32), outputIndex: 1 },
          settingsPolicyId: "00".repeat(28),
          settingsTokenName: "",
          vestingHash: "00".repeat(28),
        },
      });
      data.advances.push({ id, accountId, principal: "100", status: "requested", createdAt: 0, updatedAt: 0 });
    });
    const target = `/api/advances/${id}`;
    const body = {
      action: "offer",
      tx: { kind: "BuiltTx", version: 1, txHash: "00".repeat(32), built: {} },
      lenderAddress: other.address,
      debt: "102",
    };
    const auth = await other.sign({ action: "offer", target, body });
    const response = await advancePost(
      new Request(`http://localhost${target}`, { method: "POST", body: JSON.stringify({ ...body, auth }) }),
      { params: Promise.resolve({ id }) },
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/not a transaction/);
    expect((await read()).advances.find((a) => a.id === id)?.status).toBe("requested");
  });
});
