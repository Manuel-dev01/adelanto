import { randomUUID } from "node:crypto";

import { BlockfrostProvider, type BuiltTx, KoiosProvider, MeshWallet, output, type TxWallet } from "@meshsdk/core";
import { Adelanto, type AccountParams, settingsRefFor, strictUtxoReads, walletKeyHash } from "adelanto-off-chain";

import type { AccountRecord, AdvanceRecord, PublicConfig } from "../types";
import { applyAction, checkOffer, publicAdvance } from "./advances";
import { ConfigError, publicConfig, upstream } from "./config";
import { type DemoClaim, type DemoState, read, RequestError, type StoreData, update } from "./store";

// The demo wallet: a test wallet held by this server, so that someone with a
// single fresh wallet can try every part of Adelanto. It sends test money to
// a wallet, streams test pay to a Pay Account as an employer would, and funds
// advance requests as a lender would. Its mnemonic is ADELANTO_FAUCET_MNEMONIC,
// read here only: it is never sent, logged or put in an error. Without it,
// every demo route answers 404 and the app shows no demo buttons.
//
// Server instances share only the store, so the store keeps the bookkeeping:
//   • a short lock, so one demo-wallet transaction is built at a time;
//   • the wallet's inputs spent by recent transactions, left out of coin
//     selection while those transactions wait for a block;
//   • what was given to whom, for the per-wallet, per-account and daily caps.

export const DEMO = {
  /** "Get test money": tUSD and ada to the signer's address. */
  fund: { tusd: 1_000n, lovelace: 20_000_000n, collateralLovelace: 5_000_000n },
  /** "Start a demo pay stream": 300 tUSD over 30 minutes. */
  stream: { tusd: 300n, ms: 30 * 60_000, recoveryAfterMs: 14 * 86_400_000 },
  /** The largest advance the demo lender funds, in tUSD. */
  lendMax: 300n,
  /** Each wallet or account gets each kind once in this window, and the daily cap counts over it. */
  windowMs: 24 * 3_600_000,
  /** A lock older than this is taken to be from a request that died. */
  lockMs: 70_000,
  /** How long a submitted transaction's inputs stay out of coin selection. */
  spentMs: 10 * 60_000,
  /** How long a demo offer's inputs are kept for it, waiting for the worker to approve. */
  offerHoldMs: 60 * 60_000,
  /** Each kind's default daily cap (ADELANTO_FAUCET_DAILY_CAP). */
  dailyCap: 40,
} as const;

const MNEMONIC = "ADELANTO_FAUCET_MNEMONIC";

export const BUSY = "The demo wallet is busy, try again in a minute";

export type DemoKind = DemoClaim["kind"];

type Env = Record<string, string | undefined>;

/** Whether this server holds a demo wallet. */
export function demoEnabled(env: Env = process.env): boolean {
  return (env[MNEMONIC] ?? "").trim() !== "";
}

/** How many of each kind the demo wallet gives in a day (ADELANTO_FAUCET_DAILY_CAP, default 40). */
export function dailyCap(env: Env = process.env): number {
  const raw = (env.ADELANTO_FAUCET_DAILY_CAP ?? "").trim();
  const value = Number(raw);
  return raw !== "" && Number.isInteger(value) && value >= 0 ? value : DEMO.dailyCap;
}

/** Refuse a demo request on a server without a demo wallet. */
export function requireDemo(env: Env = process.env): void {
  if (!demoEnabled(env)) throw new RequestError("This server has no demo wallet", 404);
}

// Bookkeeping: pure changes to the store's data -----------------------------------

const ONCE: Record<DemoKind, string> = {
  fund: "This wallet already got test money from the demo wallet in the last 24 hours.",
  stream: "This Pay Account already got a demo pay stream in the last 24 hours.",
  lend: "The demo lender already funded an advance on this Pay Account in the last 24 hours.",
};

const SPENT_OUT = "The demo wallet has given out all it can for today. Try again tomorrow.";

const demoOf = (data: StoreData): DemoState => (data.demo ??= {});

/** `<tx hash>#<index>` of an output. */
export const outRef = (input: { txHash: string; outputIndex: number }): string =>
  `${input.txHash.toLowerCase()}#${input.outputIndex}`;

/**
 * Forget what has expired: a lock past its time, inputs past their hold,
 * claims older than the window, and a claim left pending by a request whose
 * lock is gone (it died before it finished).
 */
export function pruneDemo(demo: DemoState, now: number): void {
  if (demo.lock !== undefined && demo.lock.until <= now) delete demo.lock;
  const spent = demo.spent ?? {};
  for (const [ref, until] of Object.entries(spent)) if (until <= now) delete spent[ref];
  demo.claims = (demo.claims ?? []).filter(
    (c) => now - c.at < DEMO.windowMs && (c.pending === undefined || c.pending === demo.lock?.id),
  );
}

/**
 * Does a claim count against the caps? A demo offer counts while it is
 * offered or once taken; one the worker declined, or that went back to
 * "requested", does not, so a worker can ask again after declining.
 */
function counts(data: StoreData, claim: DemoClaim): boolean {
  if (claim.pending !== undefined || claim.kind !== "lend") return true;
  const advance = data.advances.find((a) => a.id === claim.ref);
  return advance?.status === "offered" || advance?.status === "completed";
}

/**
 * Take the demo wallet for one request: refuse a key that already had this
 * kind in the window (429), a kind whose daily cap is reached (429), and a
 * wallet another request holds (429, BUSY); else hold the lock and record the
 * claim as pending.
 */
export function claimDemo(
  data: StoreData,
  claim: { kind: DemoKind; key: string; ref?: string },
  now: number,
  lockId: string,
  cap: number,
): void {
  const demo = demoOf(data);
  pruneDemo(demo, now);
  const live = (demo.claims ?? []).filter((c) => c.kind === claim.kind && counts(data, c));
  if (live.some((c) => c.key === claim.key)) throw new RequestError(ONCE[claim.kind], 429);
  if (live.length >= cap) throw new RequestError(SPENT_OUT, 429);
  if (demo.lock !== undefined) throw new RequestError(BUSY, 429);
  demo.lock = { id: lockId, until: now + DEMO.lockMs };
  (demo.claims ??= []).push({ ...claim, at: now, pending: lockId });
}

/**
 * Give the lock back. With an outcome, the claim stands and the inputs the
 * transaction spent stay out of coin selection for `holdMs`; without one
 * (the request failed), the claim is dropped.
 */
export function releaseDemo(
  data: StoreData,
  lockId: string,
  outcome: { spent: string[]; holdMs: number } | null,
  now: number,
): void {
  const demo = demoOf(data);
  if (demo.lock?.id === lockId) delete demo.lock;
  const claims = demo.claims ?? [];
  if (outcome === null) {
    demo.claims = claims.filter((c) => c.pending !== lockId);
    return;
  }
  for (const c of claims) if (c.pending === lockId) delete c.pending;
  const spent = (demo.spent ??= {});
  for (const ref of outcome.spent) spent[ref] = Math.max(spent[ref] ?? 0, now + outcome.holdMs);
}

/** The demo wallet's inputs that recent transactions spent (or a waiting offer holds). */
export function excludedInputs(data: StoreData, now: number): Set<string> {
  return new Set(Object.entries(data.demo?.spent ?? {}).flatMap(([ref, until]) => (until > now ? [ref] : [])));
}

// The demo wallet on chain ---------------------------------------------------------

export type Faucet = {
  config: PublicConfig;
  adelanto: Adelanto;
  /** Signs; never a payer, so the build sees only `payer`'s UTxOs. */
  wallet: MeshWallet;
  /** The wallet as a payer whose UTxOs leave out the excluded inputs. */
  payer: TxWallet;
  address: string;
  keyHash: string;
};

type AxiosDefaults = { defaults: { headers: Record<string, unknown> & { common: Record<string, string> } } };

/**
 * A Mesh provider for `baseUrl` that sends exactly `headers`. Given a URL,
 * Mesh's KoiosProvider always sets `Authorization: Bearer <token>`, which is
 * "Bearer undefined" without a token, and Koios refuses that with a 403; the
 * keyless public tier needs no Authorization header at all.
 */
export function upstreamProvider(
  kind: PublicConfig["provider"],
  baseUrl: string,
  headers: Record<string, string>,
): BlockfrostProvider | KoiosProvider {
  const provider = kind === "blockfrost" ? new BlockfrostProvider(baseUrl) : new KoiosProvider(baseUrl);
  const client = (provider as unknown as { _axiosInstance?: AxiosDefaults })._axiosInstance;
  if (client !== undefined) {
    delete client.defaults.headers.Authorization;
    delete client.defaults.headers.common.Authorization;
    Object.assign(client.defaults.headers.common, headers);
  }
  return provider;
}

/** A chain provider on this server, from the same settings /api/provider forwards with. */
function serverProvider(config: PublicConfig) {
  const { baseUrl, headers } = upstream();
  return strictUtxoReads(upstreamProvider(config.provider, baseUrl, headers), config.provider);
}

async function openFaucet(excluded: ReadonlySet<string>): Promise<Faucet> {
  const config = publicConfig();
  const provider = serverProvider(config);
  let wallet: MeshWallet;
  try {
    wallet = new MeshWallet({
      networkId: config.networkId,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: (process.env[MNEMONIC] ?? "").trim().split(/\s+/) },
    });
    await wallet.init();
  } catch {
    // The error may quote the words; it is replaced, never logged.
    throw new ConfigError(`${MNEMONIC} is not a valid wallet mnemonic`);
  }
  const adelanto = new Adelanto({
    provider,
    network: config.network,
    settings: settingsRefFor(config.settings, config.networkId),
  });
  const { address, keyHash } = await walletKeyHash(wallet);
  const payer: TxWallet = {
    getChangeAddress: () => wallet.getChangeAddress(),
    getNetworkId: () => wallet.getNetworkId(),
    getUtxos: async () => (await wallet.getUtxos()).filter((u) => !excluded.has(outRef(u.input))),
  };
  return { config, adelanto, wallet, payer, address, keyHash };
}

/** Every input a transaction spends, and its collateral: what must stay unspent until it lands. */
export function heldInputs(built: Pick<BuiltTx, "inputs" | "collateral">): string[] {
  return [...built.inputs, ...(built.collateral?.inputs ?? [])].map(outRef);
}

/** A failure as a message fit to show; never the wallet's secrets. */
export function faucetError(error: unknown): Error {
  if (error instanceof RequestError || error instanceof ConfigError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (code === "INSUFFICIENT_FUNDS" || code === "INSUFFICIENT_COLLATERAL" || /insufficient|not enough funds/i.test(message)) {
    return new RequestError("The demo wallet has run out of test money for now. Try again later.", 503);
  }
  if (/badinputsutxo|already been spent|unknown (input|utxo)|inputs? (do not|does not) exist/i.test(message)) {
    return new RequestError("The demo wallet is catching up with the chain. Try again in a minute.", 503);
  }
  if (/over the limit|already has an open advance|paused/i.test(message)) return new RequestError(message, 409);
  console.error(`Demo wallet: ${typeof code === "string" ? `${code}: ` : ""}${message}`);
  return new RequestError(`The demo wallet could not send this: ${message.slice(0, 300)}`, 502);
}

type Done<T> = {
  result: T;
  /** Inputs to keep out of coin selection, and for how long. */
  spent: string[];
  holdMs: number;
  /** A change to the records made with the claim, in the same store update; its failure fails the request. */
  commit?: (data: StoreData, now: number) => void;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Take the lock, waiting a few seconds for another request to finish; then the inputs to leave out. */
async function acquire(
  claim: { kind: DemoKind; key: string; ref?: string },
  lockId: string,
  tries = [0, 2_000, 2_000, 2_000],
): Promise<Set<string>> {
  for (let i = 0; ; i++) {
    await wait(tries[i]!);
    try {
      return await update((data) => {
        const now = Date.now();
        claimDemo(data, claim, now, lockId, dailyCap());
        return excludedInputs(data, now);
      });
    } catch (error) {
      if (i + 1 >= tries.length || !(error instanceof RequestError && error.message === BUSY)) throw error;
    }
  }
}

/**
 * Run one demo-wallet action under the lock, with its claim recorded. A
 * failure drops the claim. A transaction that was submitted stands even if
 * recording its inputs fails afterwards (that is logged).
 */
export async function withFaucet<T>(
  claim: { kind: DemoKind; key: string; ref?: string },
  run: (faucet: Faucet) => Promise<Done<T>>,
): Promise<T> {
  requireDemo();
  const lockId = randomUUID();
  const excluded = await acquire(claim, lockId);
  const fail = () => update((data) => releaseDemo(data, lockId, null, Date.now())).catch(() => undefined);
  let done: Done<T>;
  try {
    done = await run(await openFaucet(excluded));
  } catch (error) {
    await fail();
    throw faucetError(error);
  }
  try {
    await update((data) => {
      const now = Date.now();
      done.commit?.(data, now);
      releaseDemo(data, lockId, { spent: done.spent, holdMs: done.holdMs }, now);
    });
  } catch (error) {
    if (done.commit !== undefined) {
      await fail();
      throw faucetError(error);
    }
    console.error(`Demo wallet: sent, but its inputs were not recorded: ${(error as Error).message}`);
  }
  return done.result;
}

// The three actions -----------------------------------------------------------------

export type DemoSent = { txHash: string };

/** Send test tUSD and ada to `address`, once a day per signing key. */
export function fundWallet(address: string, signerKey: string): Promise<DemoSent> {
  return withFaucet({ kind: "fund", key: signerKey }, async (faucet) => {
    const { lovelace, tusd, collateralLovelace } = DEMO.fund;
    const built = await faucet.adelanto.builder.build(
      [
        output({ address, value: { lovelace, [faucet.config.tusdUnit]: tusd } }),
        // A coin of ada alone, which a wallet can set aside as collateral.
        output({ address, value: { lovelace: collateralLovelace } }),
      ],
      { payer: faucet.payer },
    );
    await built.sign({ signers: faucet.wallet });
    await built.submit();
    return { result: { txHash: built.txHash }, spent: heldInputs(built), holdMs: DEMO.spentMs };
  });
}

/**
 * Stream 300 tUSD over 30 minutes to a Pay Account, with the demo wallet as
 * the employer, as the command line's `stream` does. It may recover what is
 * left 14 days after the end.
 */
export function streamToAccount(account: AccountRecord): Promise<DemoSent> {
  return withFaucet({ kind: "stream", key: account.id }, async (faucet) => {
    const { params } = await faucet.adelanto.fetchParams();
    const start = await faucet.adelanto.now();
    const end = start + DEMO.stream.ms;
    const built = await faucet.adelanto.stream(faucet.payer, {
      accountHash: faucet.adelanto.account(account.params as AccountParams).hash,
      asset: params,
      total: DEMO.stream.tusd,
      startTime: start,
      endTime: end,
      recoveryTime: end + DEMO.stream.recoveryAfterMs,
    });
    await built.sign({ signers: faucet.wallet });
    await built.submit();
    return { result: { txHash: built.txHash }, spent: heldInputs(built), holdMs: DEMO.spentMs };
  });
}

/**
 * Fund an advance request as a lender, as the command line's `offer` does:
 * build the advance with the demo wallet paying, sign it, and record it as
 * the request's offer through the same checks a lender's offer gets
 * (checkOffer, then applyAction). The worker then approves it in the app.
 */
export async function lendOnRequest(
  id: string,
  ownerKey: string,
  findAccount: (id: string) => Promise<AccountRecord | undefined>,
): Promise<{ txHash: string; advance: AdvanceRecord }> {
  requireDemo();
  const stored = (await read()).advances.find((a) => a.id === id);
  if (stored === undefined) throw new RequestError("No such advance", 404);
  const account = await findAccount(stored.accountId);
  if (account === undefined) throw new RequestError("This advance's account is not registered", 404);
  if (account.params.owner !== ownerKey) {
    throw new RequestError(
      "Only the worker who asked for this advance can ask the demo lender. Connect the wallet that owns this Pay Account.",
      403,
    );
  }
  if (stored.status !== "requested") throw new RequestError(`This advance is ${stored.status}`, 409);
  if (BigInt(stored.principal) > DEMO.lendMax) {
    throw new RequestError(`The demo lender funds up to ${DEMO.lendMax} tUSD. Cancel this request and ask for less.`, 409);
  }
  let recorded: AdvanceRecord | undefined;
  const txHash = await withFaucet({ kind: "lend", key: account.id, ref: id }, async (faucet) => {
    const { built, plan } = await faucet.adelanto.advance(
      faucet.payer,
      account.params as AccountParams,
      BigInt(stored.principal),
    );
    await built.sign({ signers: faucet.wallet });
    const body = { action: "offer", tx: built.toJSON(), lenderAddress: faucet.address, debt: plan.debt.toString() };
    await checkOffer(stored, account, body);
    return {
      result: built.txHash,
      spent: heldInputs(built),
      holdMs: DEMO.offerHoldMs,
      commit: (data, now) => {
        recorded = publicAdvance(applyAction(data, id, body, now, { signer: faucet.keyHash, owner: ownerKey }));
      },
    };
  });
  return { txHash, advance: recorded! };
}
