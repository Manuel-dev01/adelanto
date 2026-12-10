import type { BuiltTx, MeshWallet } from "@meshsdk/core";
import { vestedQuantity } from "@contracts-library/meshjs";

import { Adelanto, walletKeyHash } from "./adelanto/client.js";
import type { Params } from "./adelanto/data.js";
import { quantityOf, unitOf } from "./adelanto/parts.js";
import { hasPayAccount } from "./adelanto/scripts.js";
import { AdelantoSettings, launchAdelantoSettings } from "./adelanto/settings.js";
import { TEST_USD_NAME, testUsdPolicy } from "./adelanto/test-asset.js";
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

// The Adelanto command line (spec/adelanto.md §4). Each command builds,
// signs with the wallet of the role that acts, submits, and waits. Connection
// details come from ../.env (a running devnet, else Blockfrost); wallets from
// MNEMONIC (admin), EMPLOYER_MNEMONIC, WORKER_MNEMONIC and LENDER_MNEMONIC in
// .env.local. On a devnet every wallet used is topped up from the faucet.
//
//   npx tsx src/cli.ts status
//   npx tsx src/cli.ts settings-init [maxAdvanceBps] [feeBps] [applyDelayMs]
//   npx tsx src/cli.ts mint-tusd <amount>
//   npx tsx src/cli.ts open-account [name]
//   npx tsx src/cli.ts stream <amount> <minutes> [name]
//   npx tsx src/cli.ts claim [name] [--as lender]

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
      if (await topupOnDevnet(provider, address, "10000")) {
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

async function mintTusd(amount: bigint) {
  const ctx = await connect();
  const deployment = requireDeployment();
  const { adelanto } = await client(ctx, deployment);
  const admin = await ctx.wallet("admin");
  const employer = await ctx.wallet("employer");
  const to = await employer.getChangeAddress();
  await send(ctx, await adelanto.mintTestUsd(admin, amount, to), admin, `Minted ${amount} tUSD to the employer.`);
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
    case "mint-tusd":
      if (args[0] === undefined) throw new Error("usage: mint-tusd <amount>");
      await mintTusd(BigInt(args[0]));
      break;
    case "open-account":
      await openAccount(args[0] ?? "worker");
      break;
    case "stream":
      if (args.length < 2) throw new Error("usage: stream <amount> <minutes> [account]");
      await stream(BigInt(args[0]!), Number(args[1]), args[2] ?? "worker");
      break;
    case "claim":
      await claim(positional[0] ?? "worker", asLender ? "lender" : "owner");
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | settings-init | mint-tusd | open-account | stream | claim`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
