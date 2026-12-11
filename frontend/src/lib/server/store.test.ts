import { describe, expect, it } from "vitest";

import { type RedisCall, redisConfig, redisReadData, redisUpdate, RequestError } from "./store";

// An in-memory Redis answering the two commands the store sends: MGET, and
// EVAL of the compare-and-set script (emulated here, not run as Lua).
function fakeRedis(onEval?: (keys: Map<string, string>) => void) {
  const keys = new Map<string, string>();
  const call: RedisCall = async (command) => {
    const [name, ...args] = command.map(String);
    if (name === "MGET") return args.map((k) => keys.get(k) ?? null);
    if (name === "EVAL") {
      const [, , dataKey, versionKey, expected, value] = args;
      onEval?.(keys);
      const current = keys.get(versionKey!) ?? "0";
      if (current !== expected) return 0;
      keys.set(dataKey!, value!);
      keys.set(versionKey!, String(Number(current) + 1));
      return 1;
    }
    throw new Error(`unexpected command ${name}`);
  };
  return { call, keys };
}

const account = (id: string) => ({
  id,
  label: id,
  params: { owner: "", seed: { txHash: "", outputIndex: 0 }, settingsPolicyId: "", settingsTokenName: "", vestingHash: "" },
  createdAt: 0,
});

describe("Redis store", () => {
  it("reads an empty store before the first write", async () => {
    const { call } = fakeRedis();
    expect(await redisReadData(call)).toEqual({ version: 1, accounts: [], advances: [] });
  });

  it("writes a change and reads it back", async () => {
    const { call } = fakeRedis();
    const result = await redisUpdate(call, (data) => {
      data.accounts.push(account("a"));
      return data.accounts.length;
    });
    expect(result).toBe(1);
    expect((await redisReadData(call)).accounts.map((a) => a.id)).toEqual(["a"]);
  });

  it("retries when another instance wrote in between, keeping both changes", async () => {
    let raced = false;
    const { call } = fakeRedis((keys) => {
      if (raced) return;
      raced = true;
      // Another instance commits first.
      keys.set("{adelanto}:registry", JSON.stringify({ version: 1, accounts: [account("other")], advances: [] }));
      keys.set("{adelanto}:version", String(Number(keys.get("{adelanto}:version") ?? "0") + 1));
    });
    await redisUpdate(call, (data) => {
      data.accounts.push(account("mine"));
    });
    expect((await redisReadData(call)).accounts.map((a) => a.id)).toEqual(["other", "mine"]);
  });

  it("gives up with a busy error after repeated conflicts", async () => {
    const { call } = fakeRedis((keys) => {
      keys.set("{adelanto}:version", String(Number(keys.get("{adelanto}:version") ?? "0") + 1));
    });
    await expect(redisUpdate(call, () => undefined)).rejects.toBeInstanceOf(RequestError);
  });

  it("does not write when the change is refused", async () => {
    const { call, keys } = fakeRedis();
    await expect(
      redisUpdate(call, () => {
        throw new RequestError("no");
      }),
    ).rejects.toThrow("no");
    expect(keys.size).toBe(0);
  });

  it("is chosen only when both URL and token are set", () => {
    expect(redisConfig({ KV_REST_API_URL: "https://x.upstash.io/" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(
      redisConfig({ UPSTASH_REDIS_REST_URL: "https://x.upstash.io/", UPSTASH_REDIS_REST_TOKEN: "t" } as unknown as NodeJS.ProcessEnv),
    ).toEqual({ url: "https://x.upstash.io", token: "t" });
  });
});
