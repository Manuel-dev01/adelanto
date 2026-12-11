import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { AccountRecord, AdvanceRecord, OfferTx, TreasuryRecord } from "../types";

// A small JSON store for what the chain does not index: the parameters of
// registered Pay Accounts and treasuries, and advance requests with the lender's partially
// signed transaction. One file, written whole and atomically (temp file, then
// rename), with writes queued in this process. The location comes from the
// environment only, never from a request.

type Advance = AdvanceRecord & { offerTx?: OfferTx };

type StoreData = {
  version: 1;
  accounts: Omit<AccountRecord, "source">[];
  advances: Advance[];
  /** Treasuries created in this app; absent in files written before them. */
  treasuries?: Omit<TreasuryRecord, "source">[];
};

/** Caps that keep a public test store small. */
export const LIMITS = { accounts: 500, advances: 2000, treasuries: 200 };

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

let queue: Promise<unknown> = Promise.resolve();

/** Read the store. */
export function read(): Promise<StoreData> {
  return queue.then(load);
}

/** Read, change and write the store, one change at a time. */
export function update<T>(change: (data: StoreData) => T): Promise<T> {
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

export type { Advance, StoreData };
