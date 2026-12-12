import type { MeshWallet, NetworkInput } from "@meshsdk/core";

import { Adelanto, walletKeyHash } from "./adelanto/client.js";
import type { AccountState, Lien } from "./adelanto/data.js";
import {
  type ClaimPlan,
  countsAsStream,
  MAX_CLAIM_STREAMS,
  planClaim,
  quantityOf,
  selectClaimStreams,
  type Stream,
  unitOf,
} from "./adelanto/parts.js";
import type { AccountParams } from "./adelanto/scripts.js";
import { type ChainEnv, DEPLOYMENT_FILE, type Deployment, type Provider, waitForTx } from "./node.js";
import { settingsRefFor } from "./settings.js";

// The lender's keeper (spec/adelanto.md §7, "Employer recovery"). After a
// stream's recovery_time its employer can take back whatever is unclaimed,
// lien or not, so a lender with an open advance should claim before then. A
// lender-triggered claim repays the lien first and pays the worker the rest in
// the same transaction. The keeper looks at each account, decides whether a
// claim is worth it now, and submits that claim as the lender.
//
//   decideClaim   pure: lien, streams, time and options in; claim or skip out
//   keeperPass    one look at every account, claiming where decideClaim says
//   runKeeper     keeperPass on an interval, until stopped
//
// The lender pays each claim's fee, and the ada the worker's output needs, so
// small claims are held back (`min`) unless a stream nears its recovery time.

const HOUR = 3_600_000;

export type KeeperOptions = {
  /** Claim when at least this much would go to the lender. */
  min: bigint;
  /** Claim whatever `min` says once a stream with something to claim is this close (ms) to its recovery time. */
  marginMs: number;
};

export const DEFAULT_KEEPER_OPTIONS: KeeperOptions = { min: 10n, marginMs: 24 * HOUR };

/** One stream of the account, as the decision sees it. Quantities are in the lien's asset. */
export type StreamView = {
  /** For display, e.g. "1a2b3c4d5e…#0". */
  id: string;
  /** What the stream still holds. */
  held: bigint;
  /** What a claim would release from it now. */
  claimable: bigint;
  recoveryTime: number;
  /**
   * Over the per-claim cap (`MAX_CLAIM_STREAMS`): a claim now leaves it for
   * the next one, so its pay does not count towards this claim's repayment.
   */
  later?: boolean;
};

export type DecideInput = {
  /** The chain's "now" (POSIX ms). */
  now: number;
  /** This lender's payment key hash. */
  lenderKey: string;
  lien: Pick<Lien, "lenderKey" | "debt"> | null;
  streams: StreamView[];
  options: KeeperOptions;
  /** The asset's name in messages. */
  label?: string;
};

export type KeeperDecision = {
  action: "claim" | "skip";
  reason: string;
  /** What a claim now would pay the lender. */
  repay: bigint;
  /** Loud notes: streams the employer may already take back. */
  warnings: string[];
};

/** "3.5 h", or "2.0 days" from two days up. */
export function formatDuration(ms: number): string {
  const h = Math.abs(ms) / HOUR;
  return h >= 48 ? `${(h / 24).toFixed(1)} days` : `${h.toFixed(1)} h`;
}

/**
 * Should this lender claim from the account now? In order:
 *
 *   1. No lien, or a lien of another lender: skip.
 *   2. Nothing would go to the lender: skip.
 *   3. A stream with something to claim is past its recovery time: claim.
 *   4. One reaches its recovery time within the margin: claim.
 *   5. The lender would get at least `min`: claim.
 *   6. The claim would repay the whole debt (and close the lien): claim.
 *   7. Otherwise skip, below the minimum.
 *
 * Any stream still holding pay past its recovery time adds a warning, whatever
 * the decision: its employer may take it back at any moment.
 */
export function decideClaim(input: DecideInput): KeeperDecision {
  const { now, lien, options } = input;
  const label = input.label ?? "tUSD";
  const skip = (reason: string, repay = 0n, warnings: string[] = []): KeeperDecision => ({
    action: "skip",
    reason,
    repay,
    warnings,
  });
  if (lien === null) return skip("no open advance");
  if (lien.lenderKey !== input.lenderKey) {
    return skip(`the advance is from another lender (${lien.lenderKey.slice(0, 10)}…)`);
  }

  // Streams that still back the lien: those holding some of its asset.
  const backing = input.streams.filter((s) => s.held > 0n);
  const warnings = backing
    .filter((s) => now >= s.recoveryTime)
    .map(
      (s) =>
        `stream ${s.id} passed its recovery time ${formatDuration(now - s.recoveryTime)} ago: ` +
        `the employer can take back its ${s.held} ${label} at any moment`,
    );
  const claimable = backing
    .filter((s) => !s.later)
    .reduce((sum, s) => sum + (s.claimable > 0n ? s.claimable : 0n), 0n);
  const repay = claimable < lien.debt ? claimable : lien.debt;
  const owed = `debt ${lien.debt} ${label}`;
  if (repay === 0n) return skip(`nothing to claim yet (${owed})`, 0n, warnings);

  const waiting = backing.filter((s) => s.later && s.claimable > 0n).length;
  const more =
    waiting === 0 ? "" : `; ${waiting} more stream${waiting === 1 ? " waits" : "s wait"} for the next claim`;
  const claim = (reason: string): KeeperDecision => ({ action: "claim", reason: reason + more, repay, warnings });
  const pays = `${repay} ${label} to the lender (${owed})`;
  const urgent = backing
    .filter((s) => s.claimable > 0n)
    .sort((a, b) => a.recoveryTime - b.recoveryTime)[0];
  if (urgent !== undefined && now >= urgent.recoveryTime) {
    return claim(`${pays}; stream ${urgent.id} is past its recovery time`);
  }
  if (urgent !== undefined && urgent.recoveryTime - now <= options.marginMs) {
    return claim(
      `${pays}; stream ${urgent.id} reaches its recovery time in ` +
        `${formatDuration(urgent.recoveryTime - now)}, within the ${formatDuration(options.marginMs)} margin`,
    );
  }
  if (repay >= options.min) return claim(`${pays}, at least the minimum ${options.min}`);
  if (repay === lien.debt) return claim(`${pays}, which repays the whole debt`);
  const next = backing.reduce<number | undefined>(
    (t, s) => (t === undefined || s.recoveryTime < t ? s.recoveryTime : t),
    undefined,
  );
  return skip(
    `${pays} is under the minimum ${options.min}` +
      (next === undefined ? "" : `; the next recovery time is in ${formatDuration(next - now)}`),
    repay,
    warnings,
  );
}

// ----------------------------------------------------------------- chain I/O

export type KeeperAccount = { name: string; params: AccountParams };

export type KeeperReport = {
  account: string;
  decision?: KeeperDecision;
  /** The claim's transaction, once confirmed. */
  txHash?: string;
  plan?: ClaimPlan;
  error?: string;
};

export type KeeperPassInput = {
  adelanto: Adelanto;
  /** The provider the lender wallet and `adelanto` share (see ChainProvider). */
  provider: Provider;
  lender: MeshWallet;
  accounts: KeeperAccount[];
  options: KeeperOptions;
  /** Decide and print, submit nothing. */
  dryRun?: boolean;
  log?: (line: string) => void;
  /** Stops the pass between accounts. */
  signal?: AbortSignal;
};

/**
 * The streams of an account, in the lien's asset, for decideClaim. Only
 * streams that count (`countsAsStream`) are shown: the claim never spends the
 * others, so they neither back the lien nor warrant a warning. Streams the
 * claim's own selection (`selectClaimStreams`) leaves for later are marked.
 */
export function streamViews(lien: Lien, state: AccountState, streams: Stream[], now: number): StreamView[] {
  const asset = { policyId: lien.policyId, assetName: lien.assetName };
  const unit = unitOf(lien.policyId, lien.assetName);
  const later = new Set(selectClaimStreams(streams, asset, now).later);
  return streams.filter((s) => countsAsStream(s, asset, now)).map((s) => ({
    id: `${s.utxo.input.txHash.slice(0, 10)}…#${s.utxo.input.outputIndex}`,
    held: quantityOf(s.utxo, unit),
    // The claim's own arithmetic, one stream at a time.
    claimable: planClaim(state, [s], now, asset).claimed,
    recoveryTime: s.datum.recoveryTime,
    later: later.has(s),
  }));
}

/**
 * Look at every account once: decide, and claim as the lender where the
 * decision says so, waiting for each claim to confirm. One line per account;
 * an error on one account is reported and the pass goes on.
 */
export async function keeperPass(p: KeeperPassInput): Promise<KeeperReport[]> {
  const log = p.log ?? console.log;
  const { keyHash: lenderKey } = await walletKeyHash(p.lender);
  const lenderAddress = await p.lender.getChangeAddress();
  const now = await p.adelanto.now();
  const reports: KeeperReport[] = [];
  for (const { name, params } of p.accounts) {
    if (p.signal?.aborted) break;
    const report: KeeperReport = { account: name };
    reports.push(report);
    try {
      const { state } = await p.adelanto.fetchState(params);
      const lien = state.lien;
      const mine = lien !== null && lien.lenderKey === lenderKey;
      const streams = mine
        ? await p.adelanto.fetchStreams(p.adelanto.account(params).hash, {
            asset: { policyId: lien.policyId, assetName: lien.assetName },
            now,
          })
        : [];
      const label = lien !== null && unitOf(lien.policyId, lien.assetName) === "lovelace" ? "lovelace" : "tUSD";
      const decision = decideClaim({
        now,
        lenderKey,
        lien,
        streams: mine ? streamViews(lien, state, streams, now) : [],
        options: p.options,
        label,
      });
      report.decision = decision;
      const act = decision.action === "claim" ? (p.dryRun ? "would claim" : "claim") : "skip";
      log(`${name}: ${act}: ${decision.reason}`);
      for (const w of decision.warnings) log(`  !!! WARNING (${name}): ${w}`);
      if (decision.action !== "claim" || p.dryRun || lien === null) continue;

      const asset = { streamPolicyId: lien.policyId, streamAssetName: lien.assetName };
      const { built, plan } = await p.adelanto.claim(p.lender, params, asset, "lender");
      await built.sign();
      await built.submit();
      await waitForTx(p.provider, built.txHash, lenderAddress);
      report.txHash = built.txHash;
      report.plan = plan;
      log(
        `  claimed ${plan.claimed} ${label}: ${plan.repay} to the lender, ${plan.ownerShare} to the worker; ` +
          (plan.next.lien ? `debt left ${plan.next.lien.debt}` : "lien cleared"),
      );
      if (plan.waiting.streams > 0) {
        const n = plan.waiting.streams;
        log(
          `  ${plan.waiting.amount} ${label} more waits in ${n} stream${n === 1 ? "" : "s"} for the next claim ` +
            `(one claim spends at most ${MAX_CLAIM_STREAMS} streams)`,
        );
      }
      log(`  tx: ${built.txHash}`);
    } catch (err) {
      report.error = err instanceof Error ? err.message : String(err);
      log(`${name}: error: ${report.error}`);
    }
  }
  return reports;
}

/** Resolve after `ms`, or as soon as `signal` aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * keeperPass every `intervalMs` (or once), re-reading the account list each
 * time, until `signal` aborts. Returns the last pass's reports. In a loop, a
 * pass that fails as a whole (listing the accounts, reading the chain's time)
 * is reported and retried at the next one; with `once` it throws.
 */
export async function runKeeper(
  p: Omit<KeeperPassInput, "accounts"> & {
    accounts: () => Promise<KeeperAccount[]>;
    once: boolean;
    intervalMs: number;
  },
): Promise<KeeperReport[]> {
  const log = p.log ?? console.log;
  for (;;) {
    log(`[${new Date().toISOString()}] keeper pass${p.dryRun ? " (dry run)" : ""}`);
    let reports: KeeperReport[] = [];
    try {
      const accounts = await p.accounts();
      if (accounts.length === 0) log("no accounts to watch");
      reports = await keeperPass({ ...p, accounts });
    } catch (err) {
      if (p.once) throw err;
      log(`keeper pass failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (p.once || p.signal?.aborted) return reports;
    await sleep(p.intervalMs, p.signal);
    if (p.signal?.aborted) return reports;
  }
}

// ------------------------------------------------------------ command line

export const KEEPER_USAGE =
  "usage: keeper [--once] [--interval <seconds>] [--min <tUSD>] [--margin <hours>] [--dry-run] " +
  "[--accounts <name,name,...|all>] [--app <url>]";

export type KeeperArgs = {
  once: boolean;
  intervalMs: number;
  dryRun: boolean;
  /** Names in adelanto.json, or every account there. */
  accounts: "all" | string[];
  /** A web app whose registry (/api/accounts) adds accounts, read-only. */
  app?: string;
  options: KeeperOptions;
};

/** Parse the keeper's flags (`--flag value` or `--flag=value`). */
export function parseKeeperArgs(argv: string[]): KeeperArgs {
  const args: KeeperArgs = {
    once: false,
    intervalMs: 300_000,
    dryRun: false,
    accounts: "all",
    options: { ...DEFAULT_KEEPER_OPTIONS },
  };
  const fail = (why: string): never => {
    throw new Error(`${why}\n${KEEPER_USAGE}`);
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i]!.split(/=(.*)/s, 2) as [string, string | undefined];
    const value = (): string => {
      const v = inline ?? argv[++i];
      if (v === undefined || v === "") fail(`${flag} needs a value`);
      return v!;
    };
    const number = (what: string, min: number): number => {
      const raw = value();
      const n = Number(raw);
      if (!Number.isFinite(n) || n < min) fail(`${flag} takes ${what}, not "${raw}"`);
      return n;
    };
    switch (flag) {
      case "--once":
        args.once = true;
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--interval":
        args.intervalMs = Math.round(number("a number of seconds of at least 1", 1) * 1000);
        break;
      case "--margin":
        args.options.marginMs = Math.round(number("a number of hours of at least 0", 0) * HOUR);
        break;
      case "--min": {
        const raw = value();
        if (!/^\d+$/.test(raw)) fail(`--min takes a whole number of tUSD, not "${raw}"`);
        args.options.min = BigInt(raw);
        break;
      }
      case "--accounts": {
        const raw = value();
        const names = raw.split(",").map((n) => n.trim()).filter((n) => n !== "");
        if (names.length === 0) fail("--accounts needs a name, or all");
        args.accounts = names.includes("all") ? "all" : names;
        break;
      }
      case "--app": {
        const raw = value();
        try {
          new URL(raw);
        } catch {
          fail(`--app takes the web app's URL, not "${raw}"`);
        }
        args.app = raw;
        break;
      }
      default:
        fail(`Unknown keeper option "${argv[i]}"`);
    }
  }
  return args;
}

/** Account parameters from the web app's registry, if they are well formed. */
function appAccountParams(value: unknown): AccountParams | null {
  const p = value as Partial<AccountParams> | null;
  const hex = (s: unknown, bytes?: number) =>
    typeof s === "string" && /^([0-9a-f]{2})*$/.test(s) && (bytes === undefined || s.length === bytes * 2);
  return p !== null &&
    typeof p === "object" &&
    hex(p.owner, 28) &&
    hex(p.seed?.txHash, 32) &&
    Number.isSafeInteger(p.seed?.outputIndex) &&
    hex(p.settingsPolicyId, 28) &&
    hex(p.settingsTokenName) &&
    hex(p.vestingHash, 28)
    ? (p as AccountParams)
    : null;
}

/** What the CLI hands the keeper: its chain connection and the lender's wallet. */
export type KeeperContext = {
  env: ChainEnv;
  provider: Provider;
  network: NetworkInput;
  wallet: (role: "lender") => Promise<MeshWallet>;
};

/**
 * `keeper`: run as the lender (LENDER_MNEMONIC). Watches the accounts in
 * adelanto.json (all, or those named), plus with `app` every account the web
 * app's registry lists for the same Settings, and claims for the lender as
 * decideClaim says. The first Ctrl-C stops after the current step (a claim in
 * flight is waited for), a second one exits at once.
 */
export async function keeperCommand(args: KeeperArgs, ctx: KeeperContext, deployment: Deployment): Promise<void> {
  const settings = settingsRefFor(deployment.settings, ctx.env.networkId);
  const adelanto = new Adelanto({ provider: ctx.provider, network: ctx.network, settings });
  const lender = await ctx.wallet("lender");
  const { keyHash } = await walletKeyHash(lender);

  let local: KeeperAccount[];
  if (args.accounts === "all") {
    local = Object.entries(deployment.accounts).map(([name, params]) => ({ name, params }));
  } else {
    local = args.accounts.map((name) => {
      const params = deployment.accounts[name];
      if (params === undefined) throw new Error(`No account "${name}" in ${DEPLOYMENT_FILE}`);
      return { name, params };
    });
  }

  const accounts = async (): Promise<KeeperAccount[]> => {
    if (args.app === undefined) return local;
    const url = new URL("/api/accounts", args.app);
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`${url}: ${response.status} ${await response.text()}`);
    const body = (await response.json()) as { accounts?: { id?: unknown; label?: unknown; params?: unknown }[] };
    const seen = new Set(local.map((a) => adelanto.account(a.params).hash));
    const listed: KeeperAccount[] = [];
    for (const entry of body.accounts ?? []) {
      // Registry data is not trusted: take well-formed accounts bound to our
      // Settings and the library vesting, each once.
      const params = appAccountParams(entry.params);
      if (params === null) continue;
      if (params.settingsPolicyId !== settings.policyId || params.settingsTokenName !== settings.tokenName) continue;
      if (params.vestingHash !== adelanto.vestingHash) continue;
      const hash = adelanto.account(params).hash;
      if (seen.has(hash)) continue;
      seen.add(hash);
      const label = typeof entry.label === "string" ? entry.label.slice(0, 40) : "account";
      listed.push({ name: `app:${label} (${hash.slice(0, 8)}…)`, params });
    }
    return [...local, ...listed];
  };

  console.log(`Keeper for lender ${keyHash} on ${ctx.env.network}${args.dryRun ? ", dry run (submits nothing)" : ""}.`);
  console.log(
    `  claims when at least ${args.options.min} tUSD would go to the lender, or a stream is within ` +
      `${formatDuration(args.options.marginMs)} of its recovery time` +
      (args.once ? "; one pass" : `; every ${args.intervalMs / 1000} s, Ctrl-C to stop`),
  );

  const stop = new AbortController();
  const onSigint = () => {
    if (stop.signal.aborted) process.exit(130);
    console.log("Stopping after the current step (Ctrl-C again to quit now) ...");
    stop.abort();
  };
  process.on("SIGINT", onSigint);
  try {
    const reports = await runKeeper({
      adelanto,
      provider: ctx.provider,
      lender,
      accounts,
      options: args.options,
      dryRun: args.dryRun,
      once: args.once,
      intervalMs: args.intervalMs,
      signal: stop.signal,
    });
    // A single pass is scriptable: fail it when an account failed.
    if (args.once && reports.some((r) => r.error !== undefined)) process.exitCode = 1;
  } finally {
    process.off("SIGINT", onSigint);
  }
  if (stop.signal.aborted) console.log("Keeper stopped.");
}
