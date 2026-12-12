import type { BuiltTx, MeshWallet } from "@meshsdk/core";
import { vestedQuantity, vestingScriptAddress } from "@contracts-library/meshjs";

import { Adelanto, walletKeyHash } from "./adelanto/client.js";
import type { Params } from "./adelanto/data.js";
import { MAX_CLAIM_STREAMS, quantityOf, unitOf } from "./adelanto/parts.js";
import { type AccountParams, hasPayAccount } from "./adelanto/scripts.js";
import { AdelantoSettings, launchAdelantoSettings } from "./adelanto/settings.js";
import { TEST_USD_NAME, testUsdPolicy } from "./adelanto/test-asset.js";
import { decodeMemberSettings, Treasury, type TreasuryDeployment } from "./adelanto/treasury.js";
import { signRequest } from "./signed-request.js";
import {
  type ChainEnv,
  createProvider,
  createWallet,
  DEPLOYMENT_FILE,
  type Deployment,
  loadDeployment,
  loadEnv,
  type Provider,
  type Role,
  resolveNetwork,
  roleMnemonic,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
} from "./node.js";
import { keeperCommand, parseKeeperArgs } from "./keeper.js";

// The Adelanto command line (spec/adelanto.md §4). Each command builds,
// signs with the wallet of the role that acts, submits, and waits. Connection
// details come from ../.env (a running devnet, else Blockfrost); wallets from
// MNEMONIC (admin), EMPLOYER_MNEMONIC, WORKER_MNEMONIC and LENDER_MNEMONIC in
// .env.local. On a devnet every wallet used is topped up from the faucet.
//
//   npx tsx src/cli.ts status
//   npx tsx src/cli.ts settings-init [maxAdvanceBps] [feeBps] [applyDelayMs]
//   npx tsx src/cli.ts mint-tusd <amount> [employer|lender]
//   npx tsx src/cli.ts open-account [name]
//   npx tsx src/cli.ts stream <amount> <minutes> [name] [--from-treasury]
//   npx tsx src/cli.ts quote [name]
//   npx tsx src/cli.ts advance <amount> [name]
//   npx tsx src/cli.ts offer <request id> [app url]
//   npx tsx src/cli.ts claim [name] [lender]
//   npx tsx src/cli.ts treasury-init [maxFeeAda] [applyDelayMs]
//   npx tsx src/cli.ts treasury-deposit <amount> [ada]
//   npx tsx src/cli.ts treasury-status
//   npx tsx src/cli.ts keeper [--once] [--interval <s>] [--min <tUSD>] [--margin <h>] [--dry-run] [--accounts <names|all>] [--app <url>]

type Context = {
  env: ChainEnv;
  provider: Provider;
  network: Awaited<ReturnType<typeof resolveNetwork>>;
  wallet: (role: Role) => Promise<MeshWallet>;
};

async function connect(): Promise<Context> {
  if (!hasPayAccount()) {
    throw new Error("No pay_account in the blueprint. Build on-chain first: just build");
  }
  const result = loadEnv();
  if (!result.ok) {
    throw new Error(`Missing configuration: ${result.missing.join(", ")}. See .env.example.`);
  }
  const { env } = result;
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const wallets = new Map<Role, MeshWallet>();
  const wallet = async (role: Role) => {
    let w = wallets.get(role);
    if (w === undefined) {
      w = await createWallet(provider, roleMnemonic(role), env.networkId);
      wallets.set(role, w);
      const address = await w.getChangeAddress();
      // Fund a wallet from the faucet once, when it holds nothing yet.
      const funded = (await provider.fetchAddressUTxOs(address)).length > 0;
      if (!funded && (await topupOnDevnet(provider, address, "10000"))) {
        await topupOnDevnet(provider, address, "10"); // a small UTxO for collateral
        console.log(`Funded the ${role} (${address.slice(0, 20)}…) from the devnet faucet.`);
      }
    }
    return w;
  };
  return { env, provider, network, wallet };
}

function requireDeployment(): Deployment {
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(`No ${DEPLOYMENT_FILE}. Launch Settings first: just settings-init`);
  }
  return deployment;
}

async function client(ctx: Context, deployment: Deployment) {
  const admin = await ctx.wallet("admin");
  const settings = new AdelantoSettings({
    provider: ctx.provider,
    wallet: admin,
    network: ctx.network,
    deployment: deployment.settings,
  });
  const adelanto = new Adelanto({ provider: ctx.provider, network: ctx.network, settings: settings.ref });
  return { settings, adelanto };
}

async function send(ctx: Context, built: BuiltTx, wallet: MeshWallet, label: string): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(ctx.provider, built.txHash, await wallet.getChangeAddress());
  console.log(`${label}\n  tx: ${built.txHash}`);
  return built.txHash;
}

function account(deployment: Deployment, name: string) {
  const params = deployment.accounts[name];
  if (params === undefined) {
    throw new Error(`No account "${name}" in ${DEPLOYMENT_FILE}. Open one: just open-account ${name}`);
  }
  return params;
}

const format = (q: bigint, unit: string) => (unit === "lovelace" ? `${q} lovelace` : `${q} tUSD`);

async function settingsInit(maxAdvanceBps: number, feeBps: number, applyDelay: number) {
  const ctx = await connect();
  const admin = await ctx.wallet("admin");
  const { keyHash } = await walletKeyHash(admin);
  const params: Params = {
    paused: false,
    maxAdvanceBps,
    feeBps,
    streamPolicyId: testUsdPolicy(keyHash).policyId,
    streamAssetName: TEST_USD_NAME,
  };
  const { built, deployment } = await launchAdelantoSettings({
    provider: ctx.provider,
    wallet: admin,
    network: ctx.network,
    params,
    applyDelay,
  });
  await send(ctx, built, admin, "Settings launched.");
  saveDeployment({ network: ctx.env.network, settings: deployment, accounts: {} });
  console.log(`  stream asset: tUSD (${params.streamPolicyId}${TEST_USD_NAME})`);
  console.log(`  max advance: ${maxAdvanceBps} bps, fee: ${feeBps} bps; saved to ${DEPLOYMENT_FILE}`);
}

async function mintTusd(amount: bigint, role: Role) {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { adelanto } = await client(ctx, deployment);
  const admin = await ctx.wallet("admin");
  const to = await (await ctx.wallet(role)).getChangeAddress();
  await send(ctx, await adelanto.mintTestUsd(admin, amount, to), admin, `Minted ${amount} tUSD to the ${role}.`);
}

async function quote(name: string) {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { adelanto } = await client(ctx, deployment);
  const { collateral, limit, params } = await adelanto.quoteAdvance(account(deployment, name));
  console.log(`Account "${name}" can borrow up to ${limit} tUSD now.`);
  console.log(`  collateral (unvested pay): ${collateral} tUSD`);
  console.log(`  max advance: ${params.maxAdvanceBps} bps of collateral, fee: ${params.feeBps} bps`);
}

async function advance(amount: bigint, name: string) {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { adelanto } = await client(ctx, deployment);
  const lender = await ctx.wallet("lender");
  const worker = await ctx.wallet("worker");
  const { built, plan } = await adelanto.advance(lender, account(deployment, name), amount);
  // Both sign: the worker agrees to the lien, the lender to paying.
  await built.sign({ signers: [lender, worker] });
  await built.submit();
  await waitForTx(ctx.provider, built.txHash, await worker.getChangeAddress());
  console.log(`Advanced ${amount} tUSD to "${name}".\n  tx: ${built.txHash}`);
  console.log(`  debt: ${plan.debt} tUSD, repaid from the next claims`);
}

/**
 * Fund an advance a worker requested in the web app, as the lender: build the
 * advance with the lender paying, sign as the lender, and post it to the app,
 * where the worker reviews it and signs with their wallet.
 */
async function offer(id: string, appUrl: string) {
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(new URL(path, appUrl), {
      ...init,
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  };
  type Advance = { id: string; accountId: string; principal: string; status: string };
  type Account = { id: string; params: AccountParams };
  const { advance: request } = await call<{ advance: Advance }>(`/api/advances/${encodeURIComponent(id)}`);
  if (request.status !== "requested") throw new Error(`Advance ${id} is ${request.status}, not waiting for a lender`);
  const { accounts } = await call<{ accounts: Account[] }>("/api/accounts");
  const params = accounts.find((a) => a.id === request.accountId)?.params;
  if (params === undefined) throw new Error(`The app does not list the account ${request.accountId}`);

  const ctx = await connect();
  const { adelanto } = await client(ctx, requireDeployment());
  const lender = await ctx.wallet("lender");
  const { built, plan } = await adelanto.advance(lender, params, BigInt(request.principal));
  await built.sign({ signers: lender });
  // The app takes an offer only with the lender's signature over it (CIP-8).
  const { address } = await walletKeyHash(lender);
  const target = `/api/advances/${encodeURIComponent(id)}`;
  const body = { action: "offer", tx: built.toJSON(), lenderAddress: address, debt: plan.debt.toString() };
  const auth = await signRequest((payload) => lender.signData(payload, address), address, {
    action: "offer",
    target,
    body,
  });
  await call(target, { method: "POST", body: JSON.stringify({ ...body, auth }) });
  console.log(`Offered ${request.principal} tUSD to account ${request.accountId.slice(0, 12)}…, owed ${plan.debt}.`);
  console.log(`  tx (signed by the lender, waiting for the worker): ${built.txHash}`);
}

async function openAccount(name: string) {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { adelanto } = await client(ctx, deployment);
  const worker = await ctx.wallet("worker");
  const { built, params } = await adelanto.openAccount(worker);
  await send(ctx, built, worker, `Pay Account "${name}" opened.`);
  deployment.accounts[name] = params;
  saveDeployment(deployment);
  const scripts = adelanto.account(params);
  console.log(`  account id: ${scripts.hash}\n  state address: ${scripts.stateAddress}`);
}

async function stream(amount: bigint, minutes: number, name: string) {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { adelanto, settings } = await client(ctx, deployment);
  const employer = await ctx.wallet("employer");
  const { params } = await settings.read();
  const scripts = adelanto.account(account(deployment, name));
  const start = await adelanto.now();
  const end = start + minutes * 60_000;
  const built = await adelanto.stream(employer, {
    accountHash: scripts.hash,
    asset: params,
    total: amount,
    startTime: start,
    endTime: end,
    // The employer can recover unclaimed pay one day after the stream ends.
    recoveryTime: end + 24 * 60 * 60_000,
  });
  await send(ctx, built, employer, `Streaming ${amount} to "${name}" until ${new Date(end).toISOString()}.`);
}

function requireTreasury(deployment: Deployment): TreasuryDeployment {
  if (deployment.treasury === undefined) {
    throw new Error(`No treasury in ${DEPLOYMENT_FILE}. Create one: just treasury-init`);
  }
  return deployment.treasury;
}

async function streamFromTreasury(amount: bigint, minutes: number, name: string) {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { adelanto, settings } = await client(ctx, deployment);
  const treasuryDeployment = requireTreasury(deployment);
  // The employer is the payroll operator: the treasury's 1-of-1 member.
  const operator = await ctx.wallet("employer");
  const { params } = await settings.read();
  const scripts = adelanto.account(account(deployment, name));
  const start = await adelanto.now();
  const end = start + minutes * 60_000;
  const treasury = new Treasury({ provider: ctx.provider, network: ctx.network });
  const built = await treasury.fundStream(operator, treasuryDeployment, {
    accountHash: scripts.hash,
    policyId: params.streamPolicyId,
    assetName: params.streamAssetName,
    total: amount,
    startTime: start,
    endTime: end,
    recoveryTime: end + 24 * 60 * 60_000,
  });
  await built.sign();
  await built.submit();
  await waitForTx(ctx.provider, built.txHash, treasury.scripts(treasuryDeployment).address);
  console.log(`Streaming ${amount} from the treasury to "${name}" until ${new Date(end).toISOString()}.`);
  console.log(`  tx: ${built.txHash}\n  fee (paid by the treasury): ${built.fee} lovelace`);
}

async function treasuryInit(maxFeeAda: number, applyDelay: number) {
  const ctx = await connect();
  const deployment = requireDeployment();
  if (deployment.treasury !== undefined) {
    throw new Error(`${DEPLOYMENT_FILE} already has a treasury. Remove its "treasury" entry to create another.`);
  }
  const employer = await ctx.wallet("employer");
  const treasury = new Treasury({ provider: ctx.provider, network: ctx.network });
  const members = await treasury.launchSettings(employer, { applyDelay });
  await send(ctx, members.built, employer, "Treasury members' Settings launched (the employer, 1-of-1).");
  const { built, deployment: treasuryDeployment } = await treasury.create(employer, members.settings, {
    maxFee: Math.round(maxFeeAda * 1_000_000),
  });
  await send(ctx, built, employer, "Treasury created.");
  deployment.treasury = treasuryDeployment;
  saveDeployment(deployment);
  const scripts = treasury.scripts(treasuryDeployment);
  console.log(`  address: ${scripts.address}`);
  console.log(`  pays only into: ${adelantoVestingNote(ctx)}; fee cap ${treasuryDeployment.maxFee} lovelace`);
  console.log(`  saved to ${DEPLOYMENT_FILE}`);
}

/** What the treasury's restrictions allow, for display. */
function adelantoVestingNote(ctx: Context): string {
  return `streams to Pay Accounts at ${vestingScriptAddress(ctx.env.networkId)}, locked by the employer`;
}

async function treasuryDeposit(amount: bigint, ada: number) {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { settings } = await client(ctx, deployment);
  const treasuryDeployment = requireTreasury(deployment);
  const employer = await ctx.wallet("employer");
  const { params } = await settings.read();
  const unit = unitOf(params.streamPolicyId, params.streamAssetName);
  const deposit = [
    ...(amount > 0n ? [{ unit, quantity: amount.toString() }] : []),
    ...(ada > 0 ? [{ unit: "lovelace", quantity: String(Math.round(ada * 1_000_000)) }] : []),
  ];
  const treasury = new Treasury({ provider: ctx.provider, network: ctx.network });
  const built = await treasury.deposit(employer, treasuryDeployment, deposit);
  await send(ctx, built, employer, `Deposited ${format(amount, unit)} and ${ada} ada into the treasury.`);
}

async function treasuryStatus() {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { settings } = await client(ctx, deployment);
  const treasuryDeployment = requireTreasury(deployment);
  const { params } = await settings.read();
  const unit = unitOf(params.streamPolicyId, params.streamAssetName);
  const treasury = new Treasury({ provider: ctx.provider, network: ctx.network });
  const scripts = treasury.scripts(treasuryDeployment);
  const state = await treasury.fetch(treasuryDeployment);
  const config = decodeMemberSettings((await treasury.fetchSettings(treasuryDeployment)).output.plutusData!);
  console.log(`Treasury (${scripts.address}):`);
  console.log(`  holds: ${format(state.balance(unit), unit)}, ${state.lovelace} lovelace`);
  console.log(`  members: ${config.threshold} of [${config.members.join(", ")}]`);
  console.log(`  pays only into: ${adelantoVestingNote(ctx)}; fee cap ${treasuryDeployment.maxFee} lovelace`);
}

async function claim(name: string, role: "owner" | "lender") {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { adelanto, settings } = await client(ctx, deployment);
  const wallet = await ctx.wallet(role === "owner" ? "worker" : "lender");
  const { params } = await settings.read();
  const { built, plan } = await adelanto.claim(wallet, account(deployment, name), params, role);
  const unit = unitOf(params.streamPolicyId, params.streamAssetName);
  await send(ctx, built, wallet, `Claimed ${format(plan.claimed, unit)} from "${name}".`);
  if (plan.repay > 0n) console.log(`  to the lender: ${format(plan.repay, unit)}`);
  console.log(`  to the worker: ${format(plan.ownerShare, unit)}`);
  console.log(plan.next.lien ? `  debt left: ${plan.next.lien.debt}` : "  no lien");
  if (plan.waiting.streams > 0) {
    console.log(
      `  ${format(plan.waiting.amount, unit)} more waits in ${plan.waiting.streams} stream(s): claim again to take it (one claim spends at most ${MAX_CLAIM_STREAMS} streams)`,
    );
  }
}

async function status() {
  if (!hasPayAccount()) {
    console.log("No pay_account in the blueprint yet. Build it first: just build");
    return;
  }
  const deployment = loadDeployment();
  if (deployment === null) {
    console.log(`No ${DEPLOYMENT_FILE} yet. Launch Settings first: just settings-init`);
    return;
  }
  const ctx = await connect();
  const { adelanto, settings } = await client(ctx, deployment);
  const { params, pending } = await settings.read();
  const unit = unitOf(params.streamPolicyId, params.streamAssetName);
  console.log(`Settings (${settings.ref.policyId}):`);
  console.log(`  paused: ${params.paused}, max advance: ${params.maxAdvanceBps} bps, fee: ${params.feeBps} bps`);
  if (pending) console.log(`  pending change, applicable after ${new Date(pending.applyAfter).toISOString()}`);
  const now = await adelanto.now();
  for (const [name, params_] of Object.entries(deployment.accounts)) {
    const scripts = adelanto.account(params_);
    const { state } = await adelanto.fetchState(params_);
    console.log(`Account "${name}" (${scripts.hash}):`);
    console.log(state.lien ? `  lien: owes ${state.lien.debt} to ${state.lien.lenderAddress}` : "  no lien");
    for (const s of await adelanto.fetchStreams(scripts.hash)) {
      const total = s.datum.vesting.find((a) => unitOf(a.policyId, a.assetName) === unit)?.total ?? 0n;
      const held = quantityOf(s.utxo, unit);
      const vested = vestedQuantity(total, s.datum.startTime, s.datum.endTime, now);
      console.log(
        `  stream ${s.utxo.input.txHash.slice(0, 10)}…: ${held} locked, ${vested}/${total} vested, ends ${new Date(s.datum.endTime).toISOString()}`,
      );
    }
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const args = rest.filter((a) => !a.startsWith("--"));
  const asLender = flags.has("--as") || rest.includes("lender");
  const positional = args.filter((a) => a !== "lender");

  switch (command) {
    case undefined:
    case "status":
      await status();
      break;
    case "settings-init":
      await settingsInit(Number(args[0] ?? 5000), Number(args[1] ?? 200), Number(args[2] ?? 0));
      break;
    case "mint-tusd": {
      if (args[0] === undefined) throw new Error("usage: mint-tusd <amount> [employer|lender]");
      const to = args[1] ?? "employer";
      if (to !== "employer" && to !== "lender") throw new Error("mint-tusd mints to the employer or the lender");
      await mintTusd(BigInt(args[0]), to);
      break;
    }
    case "quote":
      await quote(args[0] ?? "worker");
      break;
    case "advance":
      if (args[0] === undefined) throw new Error("usage: advance <amount> [account]");
      await advance(BigInt(args[0]), args[1] ?? "worker");
      break;
    case "offer":
      if (args[0] === undefined) throw new Error("usage: offer <request id> [app url]");
      await offer(args[0], args[1] ?? "http://localhost:3000");
      break;
    case "open-account":
      await openAccount(args[0] ?? "worker");
      break;
    case "stream":
      if (args.length < 2) throw new Error("usage: stream <amount> <minutes> [account] [--from-treasury]");
      await (flags.has("--from-treasury") ? streamFromTreasury : stream)(
        BigInt(args[0]!),
        Number(args[1]),
        args[2] ?? "worker",
      );
      break;
    case "treasury-init":
      await treasuryInit(Number(args[0] ?? 3), Number(args[1] ?? 0));
      break;
    case "treasury-deposit":
      if (args[0] === undefined) throw new Error("usage: treasury-deposit <amount> [ada]");
      await treasuryDeposit(BigInt(args[0]), Number(args[1] ?? 20));
      break;
    case "treasury-status":
      await treasuryStatus();
      break;
    case "claim":
      await claim(positional[0] ?? "worker", asLender ? "lender" : "owner");
      break;
    case "keeper": {
      // The lender's keeper (src/keeper.ts); flags are checked before connecting.
      const keeperArgs = parseKeeperArgs(rest);
      await keeperCommand(keeperArgs, await connect(), requireDeployment());
      break;
    }
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | settings-init | mint-tusd | open-account | stream | claim | quote | advance | offer | treasury-init | treasury-deposit | treasury-status | keeper`,
      );
  }
}

main().catch((err) => {
  // The message, then what caused it (a ledger rejection carries the
  // node's reasons there).
  for (let e: unknown = err, depth = 0; e !== undefined && depth < 5; depth++) {
    if (!(e instanceof Error)) {
      console.error(typeof e === "string" ? e : JSON.stringify(e, null, 2));
      break;
    }
    console.error(depth === 0 ? e.message : `caused by: ${e.message}`);
    const details = (e as { details?: unknown }).details;
    if (details !== undefined) console.error(JSON.stringify(details, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
    e = e.cause;
  }
  process.exit(1);
});
