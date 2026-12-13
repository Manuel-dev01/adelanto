# Adelanto

[![CI](https://github.com/Manuel-dev01/adelanto/actions/workflows/ci.yml/badge.svg)](https://github.com/Manuel-dev01/adelanto/actions/workflows/ci.yml) [![Devnet end-to-end](https://github.com/Manuel-dev01/adelanto/actions/workflows/devnet.yml/badge.svg)](https://github.com/Manuel-dev01/adelanto/actions/workflows/devnet.yml)

**Your pay, the moment you earn it, and an advance when you need it sooner.**

Adelanto ("advance" in Spanish) is earned-wage access on Cardano. An employer streams a worker's pay second by second in a stablecoin, and the worker can withdraw what they have earned at any time. When the worker needs money before payday, a lender advances part of the pay that has not been earned yet. From then on, every withdrawal repays the lender first until the advance is cleared. The chain enforces that order: the worker cannot route pay around the lender, and the lender can never take more than it is owed.

Adelanto is built on the [ContractsLibrary](https://github.com/input-output-hk/contracts-library). Pay streams are the library's **linear vesting** contract, unmodified, and protocol parameters live in a library **Settings** instance. Adelanto adds one validator, the worker's **Pay Account**, which the streams name as their beneficiary.

It runs on **preprod** (see [Preprod deployment](#preprod-deployment)), and the stream asset is a test token, tUSD. The hosted web app is at **https://adelanto-sandy.vercel.app** (preprod; connect a wallet set to Preprod).

**Demo video (4 min):** https://youtu.be/BlbLCD-eKzk. It is the whole flow on the hosted app, and every step is a real preprod transaction.

![The Adelanto landing page](docs/img/landing.png)

## Contents

- [Try it in 10 minutes](#try-it-in-10-minutes)
- [Run it locally](#run-it-locally)
- [How it works](#how-it-works)
- [Repository map](#repository-map)
- [How it uses cardano-init and the ContractsLibrary](#how-it-uses-cardano-init-and-the-contractslibrary)
- [Security](#security)
- [Preprod deployment](#preprod-deployment)
- [Documentation](#documentation)
- [Business model](#business-model)
- [Limitations and roadmap](#limitations-and-roadmap)
- [Pre-existing and third-party code](#pre-existing-and-third-party-code)
- [How AI was used](#how-ai-was-used)
- [Team](#team)

## Try it in 10 minutes

On the hosted app, **https://adelanto-sandy.vercel.app/try** walks you through the whole protocol with one fresh Lace wallet and no command line, in about ten minutes. A demo wallet held by the app's server plays the employer and the lender, with test money only.

1. Install [Lace](https://www.lace.io) and switch it to the Preprod network.
2. Connect, and press **Get test money**. The demo wallet sends 1,000 tUSD and 25 tADA, once a day per wallet.
3. Allow collateral (about 5 tADA, which stays yours). Lace asks for it with a prompt the first time the app needs it; approve it.
4. Open a Pay Account on the Worker page.
5. Press **Start a demo pay stream**. Acting as an employer would, the demo wallet streams 300 tUSD over 30 minutes to the account, and you watch it arrive.
6. Withdraw what has been earned.
7. Ask for an advance and press **Ask the demo lender**. It funds the request as a lender would, and you approve it. An advance is capped at half the pay not yet earned, so with the demo stream ask for a few tens of tUSD (the page shows your limit).
8. Withdraw again. The lender is repaid first, in the same transaction, and the rest comes to you.

<img src="docs/img/try.png" width="560" alt="The /try guide, with the steps done so far ticked">

Each demo action is allowed once per wallet or account per day, with a daily cap across everyone (`ADELANTO_FAUCET_DAILY_CAP`, default 40). The demo wallet is set with `ADELANTO_FAUCET_MNEMONIC` on the server only (see `frontend/.env.example`). Without it, these buttons do not appear and the app works without the demo shortcuts. Repayments of demo advances go back to the demo wallet. Locally, the same works with `just frontend` once a funded test wallet is set there. [docs/walkthrough.md](docs/walkthrough.md) goes through each step with screenshots and what you should see.

## Run it locally

**Prerequisites**

| Tool | Version | Needed for |
|---|---|---|
| [`just`](https://just.systems) | 1.x (developed with 1.59.0) | every command |
| [Aiken](https://aiken-lang.org) | 1.1.24 (pinned in `on-chain/aiken.toml`) | the on-chain build and tests |
| [Node.js](https://nodejs.org) | 22 or later (`engines` in both packages) | off-chain, frontend |
| [Yaci DevKit](https://devkit.yaci.xyz) | 0.12.0 (`npm install -g @bloxbean/yaci-devkit@0.12.0`) | the devnet end-to-end test in `just test`. Linux x64 or macOS arm64; on Windows use WSL2 |

`cardano-init doctor` checks these tools and says how to install what is missing. To use the web app you need a CIP-30 browser wallet (Lace, Eternl, …) set to preprod, with some test ada from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).

**Build, test, run**

```bash
git clone https://github.com/Manuel-dev01/adelanto.git
cd adelanto
just build      # on-chain (writes blueprint/plutus.json), off-chain, frontend
just test       # library pins, Aiken tests, off-chain and frontend tests, then the full lifecycle on a local Yaci devnet
just frontend   # the web app on http://localhost:3000, against preprod
```

| Command | Time on a fresh clone | Success looks like |
|---|---|---|
| `just build` | 3 to 7 minutes (installs dependencies) | `✓ Build complete` |
| `just test` | about 9 minutes | `✓ All tests passed`: 103 Aiken tests, 123 off-chain tests (4 of them on the devnet), 149 frontend tests, and the devnet smoke test |
| `just frontend` | a couple of minutes the first time, while the app installs and compiles | Next.js serves http://localhost:3000 |

**The first devnet run on a machine downloads Yaci DevKit's node components (about 2.6 GB) and can outlast the test's 150 s start-up wait.** If it does, run `just -f devnet/Justfile dev` once until the devnet is up, stop it with Ctrl-C and `just -f devnet/Justfile clean`, then run `just test` again ([docs/testing.md](docs/testing.md#devnet-end-to-end)). `just test` fails if Yaci DevKit is missing, rather than skipping the end-to-end test. Run `CARDANO_INIT_REQUIRE_DEVNET= just test` to skip it on purpose. [docs/testing.md](docs/testing.md) shows how to run each suite on its own.

`just frontend` copies `frontend/.env.example` to `frontend/.env.local` on its first run, and the app works with that file as is. It talks to preprod through [Koios](https://koios.rest), which needs no key. You can set a `KOIOS_TOKEN` (for higher rate limits) or a `BLOCKFROST_PROJECT_ID` there, and either stays on the server. To use a [Demeter](https://demeter.run) Blockfrost port instead (free for this hackathon), set `BLOCKFROST_URL` to the port's endpoint and `BLOCKFROST_PROJECT_ID` to its API key. The CLI reads the same two variables from `off-chain/.env.local`.

The app has a page per role:

- **Employer**: stream pay to a Pay Account.
- **Treasury**: create an employer treasury, deposit into it and fund streams from it.
- **Worker**: open a Pay Account, watch pay vest, withdraw and ask for an advance.
- **Lender**: quote and sign advances, and trigger repayments.

The [command line](docs/cli.md) drives the same protocol with one wallet per role (in `off-chain/.env.local`, see `off-chain/.env.example`), for example:

```bash
just -f off-chain/Justfile settings-init          # launch Settings; saves off-chain/adelanto.json
just -f off-chain/Justfile open-account           # the worker's Pay Account
just -f off-chain/Justfile stream 1000 60         # 1,000 tUSD over 60 minutes
just -f off-chain/Justfile advance 200            # lender pays 200 now; the account owes 204
just -f off-chain/Justfile claim                  # repays the lender first, then the worker
```

With a local devnet running (`just -f devnet/Justfile dev`), the CLI uses it instead and funds every wallet from its faucet.

## How it works

```mermaid
flowchart LR
  E[Employer] -- "lock pay stream<br/>(library vesting)" --> S[(Pay stream<br/>beneficiary = Pay Account)]
  S -- "claim, authorized by<br/>the Pay Account" --> PA{{Pay Account<br/>state + lien}}
  PA -- "earned pay" --> W[Worker]
  L[Lender] -- "advance principal" --> W
  PA -- "repayment first,<br/>while a lien is open" --> L
  ST[(Settings<br/>max advance, fee, paused)] -. read at advance .-> PA
```

1. **Open a Pay Account.** The worker mints the account's NFT into a state UTxO and registers the account's stake credential. One script hash serves as the NFT policy, the state address, the credential that authorizes claims and the account id.
2. **Stream pay.** The employer locks tUSD with the library's vesting `lock`, with the Pay Account as beneficiary. No Adelanto code runs.
3. **Withdraw (claim).** The vesting contract releases what has vested only when the Pay Account's script runs (withdraw-0 authorization). That script spends the account's state in the same transaction and decides where the money goes.
4. **Advance.** The worker and the lender both sign. The lender pays the principal to the worker, and the account records a lien of principal plus fee. The limit is a share (from Settings) of the pay still to vest in the account's streams, valued with the library's own vesting math and capped by what each stream really holds.
5. **Repay.** While the lien is open, every claim pays the lender first, until the debt is zero and the lien clears. The lender may trigger a claim itself, and then the worker's share must reach the worker in the same transaction.

| Withdrawing while an advance is open: the lender first, the rest to you | The same Pay Account on a phone |
|---|---|
| <img src="docs/img/withdraw-split.png" width="480" alt="The Withdraw sheet: of 869 tUSD, 102 to the lender first and 767 to the worker"> | <img src="docs/img/mobile-worker.png" width="220" alt="The Worker page on a phone, in the dark theme"> |

<details>
<summary>The same four moments as the landing page tells them</summary>

<img src="docs/img/landing-how.png" width="600" alt="The landing page's How it works section: stream, withdraw, advance, auto-repay">

</details>

The full protocol, with every transaction shape, is in [`spec/adelanto.md`](spec/adelanto.md). The components, the data flows and the trust boundaries are in [docs/architecture.md](docs/architecture.md).

## Repository map

| Component | Tool | What it holds |
|---|---|---|
| [`on-chain/`](on-chain) | Aiken | `pay_account` (mint, spend, withdraw and publish under one hash), the accounting rules and the tests |
| [`off-chain/`](off-chain) | MeshJS v2 | Transaction parts for every action, a client, the CLI and the lender's keeper |
| [`frontend/`](frontend) | Next.js | Employer, treasury, worker and lender pages, the `/try` guide, CIP-30 wallets, and server routes (provider proxy, signed registry, demo wallet) |
| [`devnet/`](devnet) | Yaci DevKit | The local chain the end-to-end tests run on |
| [`deployments/`](deployments) | JSON | The preprod deployment record, checked against a fresh build |
| [`spec/`](spec) | Markdown | The protocol specification the code is checked against |
| [`docs/`](docs) | Markdown | Architecture, walkthrough, testing, deployment, CLI |
| [`pitch/`](pitch) | HTML, PDF | The pitch deck |

The components meet only through `blueprint/plutus.json`, the root `.env`, and, for the frontend, the off-chain package's public API. The frontend is the one exception to the template's "blueprint and `.env` only" rule: it imports the built `adelanto-off-chain` package, so the browser and the CLI build transactions with the same code, which is also the code the devnet test runs. See [`AGENTS.md`](AGENTS.md).

## How it uses cardano-init and the ContractsLibrary

**cardano-init.** The first commit is the untouched project generated by `cardano-init` (Aiken + MeshJS + Yaci DevKit, with the contracts-library option). Adelanto replaced the generated gift-card example and kept the build and test orchestration, the blueprint and `.env` seams, and the devnet end-to-end harness. It added the frontend as one more component with its own `build`, `test` and `clean`.

**ContractsLibrary** (`contracts-library-aiken` v0.2.0 and `@contracts-library/meshjs` v0.2.0, pinned together). `just check-versions`, the first step of `just test`, fails if the Aiken and npm pins ever differ.

| Library part | How Adelanto uses it |
|---|---|
| Linear vesting, **Use** | Every pay stream is the library's vesting contract, unchanged: its schedule, its claim and its locker recovery. Streams are created with `lockParts` and claimed with `claimParts`. The deployment uses the library's published `linear_vesting` script at its published hash. [`off-chain/src/deployment.test.ts`](off-chain/src/deployment.test.ts) checks that, and that a fresh build still gives every deployed hash and id. |
| Linear vesting, **Compose** | `pay_account` values collateral with `linear.vested_quantity` and `bundle_well_formed`, so an advance is measured exactly as the vesting contract will release it. |
| Authorization model, **Compose** | The stream's beneficiary is a script. `pay_account` authorizes claims with a withdraw-0 (`withdraw_zero.accept_registration`, `registerWithdrawalScript`) and routes the money. |
| Settings, **Use** and **Compose** | Parameters (paused, max advance, fee, stream asset) live in a Settings instance. They are launched and changed with `launchParts`, `proposeParts` and `applyParts`, and read on-chain with `settings/utils.get_settings_datum`. |
| Smart wallet, **Use** | The employer treasury ([`spec/treasury.md`](spec/treasury.md)): `smart_wallet` with `full_recipient_allow_list` (vesting address only), `recipient_datum_check` (stream datum, employer as locker) and `fee_cap`, with the members in a second Settings instance. A treasury spend plus `lockParts` funds a stream in one transaction. |

**Library candidate issues this touches.** Adelanto is one data point for several of the library's open exploration issues:

- [#39 Streaming Payments / Payroll](https://github.com/input-output-hk/contracts-library/issues/39) asks whether payroll is a distinct contract or a configuration of linear vesting. Here it is a configuration: every pay stream is the library's linear vesting, unmodified, with a script as beneficiary, and a partial withdrawal is the library's claim with its continuation.
- [#35 Lending](https://github.com/input-output-hk/contracts-library/issues/35): Adelanto is a narrow, peer-to-peer case. The collateral is unvested pay, valued with `linear.vested_quantity` and capped by what each stream actually holds (spec I9). Debt and collateral are the same asset, so no price oracle is needed, and the beneficiary script routes repayment instead of relying on liquidation.
- [#42 Emergency Pause / Circuit-Breaker](https://github.com/input-output-hk/contracts-library/issues/42): `paused` in Settings, read as a reference input, blocks new advances only. Claims never read Settings, so a pause cannot trap pay (spec I1).
- [#11 Pluggable authorization credential](https://github.com/input-output-hk/contracts-library/issues/11): the Pay Account is a script credential standing in for the worker's key as the stream's beneficiary, satisfied with withdraw-0. The treasury is the smart wallet with three of its withdrawal scripts. [`FEEDBACK.md`](FEEDBACK.md) has measured costs of the withdraw-0 path on preprod.

## Security

The spec lists the invariants (§6), the threat model and the assumptions (§7), what must be accepted (C1–C26), what must be rejected (R1–R29) and the properties checked on generated transactions (P1–P9). Every item is a test:

- **On-chain unit tests** for each C and R item (`pay_account.test.ak`, `advance.test.ak`, `escape.test.ak`). The lien-claim controls run the library vesting validator and the withdraw-0 on the same transaction as `spend`.
- **Property tests** (P1–P9) on fuzzed numbers and on whole generated transactions run through all three scripts. `just -f on-chain/Justfile pbt` runs them at 1,000 samples.
- **An attack test on a devnet.** Two hand-built claims that bypass the off-chain checks are submitted: one against a forged state with no lien, and one where the lender drops the worker's share. The node itself rejects both with a script failure, and accepts the honest claim built the same way.
- **Offer checks.** The server and the worker's approve screen refuse a lender's offer that would spend the worker's coins, carry a certificate, withdrawal or mint, or drain the account's state. They check against inputs read from the chain.
- **Signed requests.** Every change to the app's records is signed by the right wallet (CIP-8), with a one-time nonce.
- **A deployment drift test.** A fresh build must give exactly the hashes and ids deployed on preprod.

[docs/testing.md](docs/testing.md) maps each spec item to its test file, and [docs/architecture.md](docs/architecture.md#trust-boundaries) says what the chain enforces, what the server checks and what is trusted.

Before the final deployment, an adversarial review of the validator, done separately from the code it reviewed, found three ways around the lien:

- re-locking released pay in a new stream;
- hiding it in a decoy stream spent in the same claim;
- a lender-triggered claim keeping assets other than the lien asset.

Each was proved with a failing test and fixed (R23–R28). [`FEEDBACK.md`](FEEDBACK.md) has the story.

The ContractsLibrary is pre-release and not audited, and neither is Adelanto.

## Preprod deployment

The protocol was deployed with the CLI on **preprod**, through Koios. The validator is the one at commit `de5393a`. The deployment record (scripts, parameters, addresses and the setup transactions) is [`deployments/preprod.json`](deployments/preprod.json). [docs/deployment.md](docs/deployment.md) has every transaction table: this CLI run, a second run through the web app with Lace, and the employer treasury.

| What | Id | Address |
|---|---|---|
| Pay Account (`pay_account`, applied for the demo worker): NFT policy, state address and stake credential | `93812cf7065f417a712ce67c52aa57bbe45012b882b453e125e637ac` | [`addr_test1wzfczt8hqe05z7n39nn8c54227a7g5qjhzptg5lpyhnr0tqmkt73x`](https://preprod.cardanoscan.io/address/addr_test1wzfczt8hqe05z7n39nn8c54227a7g5qjhzptg5lpyhnr0tqmkt73x) |
| `pay_account` before its parameters are applied (blueprint) | `edeec023a2b59819f2611c0204d61852875fa87f8350e63f50369a5b` | parameterized per worker |
| Library linear vesting (every pay stream) | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | [`addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`](https://preprod.cardanoscan.io/address/addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq) |
| Library Settings (policy of the parameter NFT, token `settings`) | `7f27c1de1d7b64da4df5ba4d29edf8cd4c04691a5f99931cc701b7ef` | [`addr_test1wplj0sw7r4akfkjd7kay620dlrx5cprfrf0enycucuqm0mc9j4cvr`](https://preprod.cardanoscan.io/address/addr_test1wplj0sw7r4akfkjd7kay620dlrx5cprfrf0enycucuqm0mc9j4cvr) |
| tUSD, the test stream asset (native script of the admin key) | policy `60b8a10a4dec1e1ffe43cd3048c23e0d7519c7f38d8e260478cdf05d`, name `tUSD` | |
| Employer treasury (library `smart_wallet`; NFT policy, token `treasury`) | `6769129876e3e32aa6df93b31214826722b1a59881bbb881940d716f` | [`addr_test1wpnkjy5cwm37x24xm7fmxys5sfnj9vd9nzqmhwypjsxhzmct2ru0s`](https://preprod.cardanoscan.io/address/addr_test1wpnkjy5cwm37x24xm7fmxys5sfnj9vd9nzqmhwypjsxhzmct2ru0s) |

Settings: advances are limited to 50% of unvested pay, with a 2% fee, not paused, and a one-hour delay between proposing and applying a change.

**The demo lifecycle**

| Step | What happened | Transaction |
|---|---|---|
| Launch Settings | Parameter NFT minted with the values above | [`6e64e515…`](https://preprod.cardanoscan.io/transaction/6e64e5159110dcee826b599482895ad4b9f913f8544cdfe2dfe0d8dd8970ab95) |
| Mint tUSD | 10,000 to the employer, 5,000 to the lender | [`c0e9c02e…`](https://preprod.cardanoscan.io/transaction/c0e9c02efc3a7ea8c903b60b7defb592cfdca1f859e2b00225ce10a790d76329), [`25b703d9…`](https://preprod.cardanoscan.io/transaction/25b703d95970aac6de2374f1cf44f596e12ca62a5ea117976237bfabed92b5ac) |
| Open the Pay Account | NFT minted to the state, stake credential registered | [`da8d4d9a…`](https://preprod.cardanoscan.io/transaction/da8d4d9a03ae0adadf7cc5fce02ebe0753e1ba592cf9636e9a29a6bab9280f03) |
| Stream pay | 1,000 tUSD over 60 minutes, library `lock` | [`30a3cf27…`](https://preprod.cardanoscan.io/transaction/30a3cf27aa0f7dae4cef40bced5bcc074c6097105c1343fc252871e561797f2a) |
| Claim, no lien | 81 tUSD to the worker | [`6f5a832a…`](https://preprod.cardanoscan.io/transaction/6f5a832a9d28bd57c4b09441cfad0ffe8a050e635c8439981e8916c6892640cb) |
| Advance | Lender pays 200 tUSD to the worker; lien of 204 (limit then 441) | [`355504d0…`](https://preprod.cardanoscan.io/transaction/355504d0d29eff1b51196a44e4f1f0cd7bad9958dfb4292a6fdb013cca4c80ed) |
| Claim, routed | All 121 released goes to the lender; 83 still owed | [`7710125c…`](https://preprod.cardanoscan.io/transaction/7710125cfc77362a458f2c6b145a54cad6772c8b1d33b16fd5fd0779042d144b) |
| Claim, triggered by the lender | 798 released: 83 to the lender, 715 to the worker; the lien clears | [`61cbed82…`](https://preprod.cardanoscan.io/transaction/61cbed824a7c195520b0bdc473df8b9c8b7a7eac8292d5e536e9fbfbaed93e6e) |

The stream paid out exactly 1,000 tUSD (81 + 121 + 798). The lender lent 200 and got back 204.

## Documentation

| Document | What it covers |
|---|---|
| [docs/walkthrough.md](docs/walkthrough.md) | A full lifecycle step by step, in the hosted app (with screenshots) and on the command line against a local devnet or preprod |
| [docs/architecture.md](docs/architecture.md) | Components and boundaries, what comes from the ContractsLibrary, the on-chain design, sequence diagrams for every action, trust boundaries, provider access, stores, configuration, the testing architecture, limits |
| [docs/testing.md](docs/testing.md) | Every test suite: what it proves, how to run it alone, expected counts and durations, CI |
| [docs/deployment.md](docs/deployment.md) | The preprod deployment with all its transactions, how to redeploy, hosting with a prebuilt Vercel deploy, and the demo wallet |
| [docs/cli.md](docs/cli.md) | Every CLI command, its arguments and who signs, plus the keeper's flags |
| [docs/business-model.md](docs/business-model.md) | Revenue lines, risk, illustrative unit economics, first users, regulation |
| [spec/adelanto.md](spec/adelanto.md) | The protocol specification: state, transactions, invariants, threat model, and the C, R and P items the tests are named after |
| [spec/treasury.md](spec/treasury.md) | The employer treasury, a library smart wallet whose funds can only leave into pay streams |
| [FEEDBACK.md](FEEDBACK.md) | The friction log: a timeline from scaffold to preprod, and each problem met with the time it cost |
| [pitch/](pitch) | The pitch deck ([PDF](pitch/adelanto-pitch.pdf) and its [HTML source](pitch/adelanto-pitch.html)) |
| [AGENTS.md](AGENTS.md) | The contributor guide that cardano-init generates for coding agents: the golden rules of the component seams, the layout and the commands, kept up to date with the code |
| [CLAUDE.md](CLAUDE.md) | Includes `AGENTS.md`, and nothing else |
| [devnet/README.md](devnet/README.md) | The Yaci DevKit component: its tasks, how the CLI connects to it, funding test wallets |

## Business model

Withdrawing earned pay is free: Adelanto charges nothing, and the worker pays only the network fee, 0.62–0.69 tADA per withdrawal on preprod (about $0.08). Incumbent earned-wage-access apps charge for exactly that speed. The revenue comes from:

- **the advance fee**, set in Settings (2% on preprod), added to the lien and repaid from the next withdrawals. It is live in the contracts, and today it all goes to the lender;
- **a lending book**, with Adelanto as the first lender;
- **an employer plan** priced per active worker per month (streaming, treasury, dashboard);
- later, **a protocol share** of each advance fee once outside lenders join.

The risk is low because repayment comes first out of pay already locked in the stream, which the chain enforces. The main open risk is employer recovery after a stream's recovery time, which lenders price by vetting employers. The first users are remote workers and contractors already paid in stablecoins. The numbers, sources, comparisons and regulatory notes are in [docs/business-model.md](docs/business-model.md).

## Limitations and roadmap

- **Locker trust.** A stream's employer can recover unclaimed pay after the stream's recovery time, so the lender must vet the employers it lends against. The lender's keeper (`just -f off-chain/Justfile keeper`) claims before then. It runs with the lender's own key; a permissionless keeper is future work.
- **One advance at a time** per account, repaid only through claims.
- **Test asset.** The demo stream asset is a test token. With ada as the stream asset, the value of a debt would move with the price of ada.
- **The app's server keeps records the chain does not index** (account and treasury registries, the advance hand-off). Every change is wallet-signed, but a "completed" record is a party's word, and the transaction on chain is the truth. Per-key limits keep one wallet from filling the store, but a flood from many throwaway keys would need platform rate limiting.
- **Offers.** Withdrawing an offer removes it from the app, but the signed transaction stays valid until one of the coins it spends is spent.
- **Withdrawals** spend at most 8 pay streams each, those releasing the most first. The rest comes with the next withdrawal.
- **Advance size.** A worker can ask for up to the limit as it will be in 15 minutes, because the limit falls as pay is earned.
- **Employer recovery has no button in the app yet.** The app shows the recovery date, and the library's vesting cancel works from code.
- **Treasury.** It pins where money goes and who can recover it, but not which Pay Account or schedule a stream names. It has no tUSD spending limit, and its admin can still close it ([`spec/treasury.md`](spec/treasury.md) §7).
- **Next:** a pooled lender vault, parameters governed by a DAO, an audit, and formal proofs of the spec's invariants.

The full list, with the details of each limit, is in [docs/architecture.md](docs/architecture.md#limits-and-assumptions). The friction met while building, with the time each problem cost, is in [`FEEDBACK.md`](FEEDBACK.md).

## Pre-existing and third-party code

| Code | Where it is | Licence |
|---|---|---|
| The project scaffold generated by [cardano-init](https://github.com/input-output-hk/cardano-init) (first commit): Justfiles, `AGENTS.md`, the devnet harness (`devnet/`), the off-chain blueprint loader and Settings helpers, the gift-card example (since removed) | whole repo, first commit | Apache-2.0 |
| [contracts-library-aiken](https://github.com/input-output-hk/contracts-library-aiken) v0.2.0 (vesting, Settings, withdraw-0) | on-chain dependency | Apache-2.0 |
| [`@contracts-library/meshjs`](https://github.com/input-output-hk/contracts-library) v0.2.0 (vesting, Settings and smart wallet builders, the precompiled validators) | off-chain dependency | Apache-2.0 |
| [Mesh SDK](https://github.com/MeshJS/mesh) v2.0.1 | off-chain and frontend dependency | Apache-2.0 |
| [Aiken stdlib](https://github.com/aiken-lang/stdlib) v4.0.0 and [fuzz](https://github.com/aiken-lang/fuzz) v3.0.0 | on-chain dependencies | Apache-2.0 |
| [Next.js](https://github.com/vercel/next.js), React | frontend dependencies | MIT |
| [Phosphor Icons](https://github.com/phosphor-icons/react) (`@phosphor-icons/react` 2.1.10) | frontend dependency (icons) | MIT |
| [Familjen Grotesk](https://fonts.google.com/specimen/Familjen+Grotesk) and [JetBrains Mono](https://fonts.google.com/specimen/JetBrains+Mono), loaded with `next/font/google` (served from the app, no CDN at runtime) | `frontend/src/app/layout.tsx` | SIL Open Font License 1.1 |
| City photo used behind the hero sections, referenced by URL from Unsplash ([image](https://images.unsplash.com/photo-1477959858617-67f85cf4f1df)) | `frontend/src/app/globals.css` | [Unsplash License](https://unsplash.com/license) |

The test fixtures follow the shape of the library's own vesting tests; no code was copied from them.

## How AI was used

The project was built with Claude Code as a pair programmer, working from the `AGENTS.md` that `cardano-init` generates. Claude wrote most of the code, ran the tools and drafted the docs. Separate Claude agents built the first version of the frontend and did the adversarial review of the validator. Every design decision that affects security was confirmed by me before it was made. [`FEEDBACK.md`](FEEDBACK.md) records where the AI got Cardano and Mesh details right, where it got them wrong, and what that cost.

## Team

Olamiye Emmanuel (solo) · GitHub [Manuel-dev01](https://github.com/Manuel-dev01)
