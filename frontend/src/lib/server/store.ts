import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { AccountRecord, AdvanceRecord, OfferTx, TreasuryRecord } from "../types";

// A small JSON store for what the chain does not index: the parameters of
// registered Pay Accounts and treasuries, advance requests with the lender's partially
// signed transaction, and the nonces of signed requests (see signed.ts). Two backends, chosen by the environment only, never by a
// request:
//   • Redis over its REST API (Upstash, e.g. from the Vercel Marketplace) when
//     KV_REST_API_URL and KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL and
//     UPSTASH_REDIS_REST_TOKEN) are set: for hosting, where server instances
//     share nothing. A change is a compare-and-set on a version counter,
//     retried on conflict, so instances cannot overwrite each other.
//   • Otherwise one file, written whole and atomically (temp file, then
//     rename), with writes queued in this process.

type Advance = AdvanceRecord & { offerTx?: OfferTx };

type StoreData = {
  version: 1;
  accounts: Omit<AccountRecord, "source">[];
  advances: Advance[];
  /** Treasuries created in this app; absent in files written before them. */
  treasuries?: Omit<TreasuryRecord, "source">[];
  /** Nonces of signed requests already accepted, keyed `<signer key hash>:<nonce>`, with when their message expires (ms). */
  nonces?: Record<string, number>;
  /** The demo wallet's bookkeeping (see demo.ts); absent until it is first used. */
  demo?: DemoState;
};

/** What the demo wallet gave, and to whom: once per key per day, within a daily cap. */
type DemoClaim = {
  kind: "fund" | "stream" | "lend";
  /** The signer's key hash (fund) or the Pay Account id (stream, lend). */
  key: string;
  at: number;
  /** The advance it funded (lend). */
  ref?: string;
  /** The lock id of the request still building it. */
  pending?: string;
};

type DemoState = {
  /** Held while one request builds a demo-wallet transaction. */
  lock?: { id: string; until: number };
  /** Demo-wallet inputs spent by recent transactions, `<tx hash>#<index>`, with when to forget them (ms). */
  spent?: Record<string, number>;
  claims?: DemoClaim[];
};

/**
 * Caps that keep a public test store small. The global ones are a last
 * resort; the per-party ones keep a single key from filling them for everyone.
 */
export const LIMITS = {
  accounts: 500,
  advances: 2000,
  treasuries: 200,
  nonces: 10_000,
  /** Live (unexpired) signed-request nonces per signing key. */
  noncesPerSigner: 20,
  /** Accounts registered per owner key. */
  accountsPerOwner: 10,
  /** Treasuries registered per employer key. */
  treasuriesPerEmployer: 10,
  /** Advance records kept per account (the oldest cancelled ones make room). */
  advancesPerAccount: 50,
  /** Open offers per lender key. */
  offersPerLender: 10,
};

function dataDir(): string {
  const configured = (process.env.ADELANTO_DATA_DIR ?? "").trim();
  return configured ? path.resolve(configured) : path.join(process.cwd(), ".data");
}

const fileOf = () => path.join(dataDir(), "registry.json");

const empty = (): StoreData => ({ version: 1, accounts: [], advances: [] });

async function load(): Promise<StoreData> {
  try {
    const data = JSON.parse(await readFile(fileOf(), "utf-8")) as StoreData;
    if (data?.version !== 1 || !Array.isArray(data.accounts) || !Array.isArray(data.advances)) {
      throw new Error(`${fileOf()} is not an Adelanto registry`);
    }
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty();
    throw error;
  }
}

async function save(data: StoreData): Promise<void> {
  const file = fileOf();
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(data, null, 2));
  await rename(temp, file);
}

// Redis --------------------------------------------------------------------

type RedisConfig = { url: string; token: string };

export function redisConfig(env: NodeJS.ProcessEnv = process.env): RedisConfig | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  return url && token ? { url, token } : null;
}

// One hash tag, so both keys live on the same cluster slot for the script.
const DATA_KEY = "{adelanto}:registry";
const VERSION_KEY = "{adelanto}:version";

/** Set the data only if the version is still the one read; then bump it. */
const COMPARE_AND_SET = `
local v = redis.call('GET', KEYS[2]) or '0'
if v ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('SET', KEYS[2], tostring(tonumber(v) + 1))
return 1`;

export type RedisCall = (command: (string | number)[]) => Promise<unknown>;

function redisCall(config: RedisConfig): RedisCall {
  return async (command) => {
    const response = await fetch(config.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      body: JSON.stringify(command),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as { result?: unknown; error?: string };
    if (!response.ok || body.error !== undefined) {
      throw new Error(`The store did not answer: ${body.error ?? response.status}`);
    }
    return body.result;
  };
}

function parse(raw: unknown, where: string): StoreData {
  if (raw === null || raw === undefined) return empty();
  const data = JSON.parse(String(raw)) as StoreData;
  if (data?.version !== 1 || !Array.isArray(data.accounts) || !Array.isArray(data.advances)) {
    throw new Error(`${where} is not an Adelanto registry`);
  }
  return data;
}

async function redisRead(call: RedisCall): Promise<{ data: StoreData; version: string }> {
  const [raw, version] = (await call(["MGET", DATA_KEY, VERSION_KEY])) as [unknown, unknown];
  return { data: parse(raw, DATA_KEY), version: version === null || version === undefined ? "0" : String(version) };
}

/** `update` on Redis: read, change, compare-and-set; again on a conflict. */
export async function redisUpdate<T>(call: RedisCall, change: (data: StoreData) => T): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { data, version } = await redisRead(call);
    const result = change(data);
    const set = await call(["EVAL", COMPARE_AND_SET, 2, DATA_KEY, VERSION_KEY, version, JSON.stringify(data)]);
    if (Number(set) === 1) return result;
    await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
  }
  throw new RequestError("The store is busy. Try again.", 503);
}

export async function redisReadData(call: RedisCall): Promise<StoreData> {
  return (await redisRead(call)).data;
}

// Either backend ---------------------------------------------------------------

let queue: Promise<unknown> = Promise.resolve();

/** Read the store. */
export function read(): Promise<StoreData> {
  const config = redisConfig();
  if (config) return redisReadData(redisCall(config));
  return queue.then(load);
}

/** Read, change and write the store, one change at a time. */
export function update<T>(change: (data: StoreData) => T): Promise<T> {
  const config = redisConfig();
  if (config) return redisUpdate(redisCall(config), change);
  const next = queue.then(async () => {
    const data = await load();
    const result = change(data);
    await save(data);
    return result;
  });
  queue = next.catch(() => undefined);
  return next;
}

export const newId = (): string => randomUUID();

/** An error whose message is safe to show, with its HTTP status. */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type { Advance, DemoClaim, DemoState, StoreData };
