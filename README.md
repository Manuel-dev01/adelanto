# Adelanto

[![CI](https://github.com/Manuel-dev01/adelanto/actions/workflows/ci.yml/badge.svg)](https://github.com/Manuel-dev01/adelanto/actions/workflows/ci.yml) [![Devnet end-to-end](https://github.com/Manuel-dev01/adelanto/actions/workflows/devnet.yml/badge.svg)](https://github.com/Manuel-dev01/adelanto/actions/workflows/devnet.yml)

**Your pay, the moment you earn it, and an advance when you need it sooner.**

Adelanto ("advance" in Spanish) is earned-wage access on Cardano. An employer streams a worker's pay second by second in a stablecoin. The worker can withdraw what they have earned at any time. When they need money before payday, a lender advances part of the pay that has not been earned yet, and from then on every withdrawal repays the lender first until the advance is cleared. The chain enforces that order: the worker cannot route pay around the lender, and the lender can never take more than it is owed.

It is built on the [ContractsLibrary](https://github.com/input-output-hk/contracts-library): pay streams are the library's **linear vesting** contract, unmodified, and protocol parameters live in a library **Settings** instance. Adelanto adds one validator, the worker's **Pay Account**, which the streams name as their beneficiary.

Runs on **preprod** (see [Deployment](#preprod-deployment)). The stream asset is a test token, tUSD. Hosted web app: **https://adelanto-sandy.vercel.app** (preprod; connect a wallet set to Preprod).

**Team:** Olamiye Emmanuel (solo) · GitHub [Manuel-dev01](https://github.com/Manuel-dev01)

---

## Quick start

Prerequisites: [`just`](https://just.systems), [Aiken](https://aiken-lang.org) 1.1.24, Node.js 22, and [Yaci DevKit](https://devkit.yaci.xyz) for the local end-to-end test. `cardano-init doctor` checks them and says how to install what is missing. To use the web app you need a CIP-30 browser wallet (Lace, Eternl, …) set to preprod, with some test ada from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).

```bash
just build      # on-chain (writes blueprint/plutus.json), off-chain, frontend
just test       # library pins, Aiken tests, off-chain and frontend tests, then the full lifecycle on a local Yaci devnet
just frontend   # the web app on http://localhost:3000, against preprod
```

`just frontend` copies `frontend/.env.example` to `frontend/.env.local` on its first run. The first start installs and compiles the app, which takes a couple of minutes; on a fresh clone `just build` takes about 7 minutes and `just test` about 5. `just test` fails if Yaci DevKit is missing rather than skipping the end-to-end test; `CARDANO_INIT_REQUIRE_DEVNET= just test` skips it on purpose. It works as is: it talks to preprod through [Koios](https://koios.rest), which needs no key. A `KOIOS_TOKEN` (higher rate limits) or a `BLOCKFROST_PROJECT_ID` can be set there; either stays on the server. To use a [Demeter](https://demeter.run) Blockfrost port instead (free for this hackathon), set `BLOCKFROST_URL` to the port's endpoint and `BLOCKFROST_PROJECT_ID` to its API key. The CLI reads the same two variables from `off-chain/.env.local`.

**Hosting.** The hosted app is this same frontend on Vercel, reading preprod through Koios with no key. Server instances there share no disk, so the account registry and advance hand-offs live in Redis (Upstash, set through `KV_REST_API_URL` and `KV_REST_API_TOKEN`); locally they stay in a JSON file. Vercel cannot run Aiken, so the app is built locally from a clean clone and uploaded prebuilt: `just build`, then from the repo root `vercel build --prod` and `vercel deploy --prebuilt --prod`, after `vercel link` in `frontend/` and copying its `.vercel/` folder to the repo root with `"rootDirectory": "frontend"` in its `project.json` settings.

The app has a page per role: **Employer** (stream pay to a Pay Account), **Treasury** (create an employer treasury, deposit into it and fund streams from it), **Worker** (open a Pay Account, watch pay vest, withdraw, ask for an advance) and **Lender** (quote and sign advances, trigger repayments). Connect a CIP-30 wallet such as Lace or Eternl set to Preprod.

The command line drives the same protocol (wallets in `off-chain/.env.local`, see `off-chain/.env.example`):

```bash
just -f off-chain/Justfile settings-init          # launch Settings; saves off-chain/adelanto.json
just -f off-chain/Justfile mint-tusd 10000        # test token for the employer
just -f off-chain/Justfile open-account           # the worker's Pay Account
just -f off-chain/Justfile stream 1000 60         # 1,000 tUSD over 60 minutes
just -f off-chain/Justfile claim                  # withdraw what has been earned
just -f off-chain/Justfile mint-tusd 5000 lender  # test token for the lender
just -f off-chain/Justfile quote                  # how much the worker can borrow now
just -f off-chain/Justfile advance 200            # lender pays 200 now; the account owes 204
just -f off-chain/Justfile claim                  # repays the lender first, then the worker
just -f off-chain/Justfile claim worker lender    # the lender can trigger a withdrawal too
just -f off-chain/Justfile keeper --dry-run       # as the lender: claim before a stream's recovery time (--once, --min, --margin)
just -f off-chain/Justfile offer <request id>     # as the lender, fund an advance a worker requested in the web app
just -f off-chain/Justfile status

# Employer treasury (spec/treasury.md): a library smart wallet that pays only into pay streams
just -f off-chain/Justfile treasury-init          # members' Settings (employer, 1-of-1) + the wallet
just -f off-chain/Justfile treasury-deposit 2000  # 2,000 tUSD and 20 ada (stream deposits, fees)
just -f off-chain/Justfile treasury-stream 500 60 # fund a stream from the treasury, one transaction
just -f off-chain/Justfile treasury-status
```

With a local devnet running (`just -f devnet/Justfile dev`) the CLI uses it instead and funds every wallet from its faucet.

## Try it with one wallet

On the hosted app, **https://adelanto-sandy.vercel.app/try** walks through the whole protocol with one fresh Lace wallet and no command line, in about ten minutes. A demo wallet held by the app's server plays the employer and the lender, with test money only:

1. Install [Lace](https://www.lace.io) and switch it to the Preprod network.
2. Connect, and press **Get test money**: the demo wallet sends 1,000 tUSD and 25 tADA (once a day per wallet).
3. Set collateral in Lace (5 tADA), which it needs to sign script transactions.
4. Open a Pay Account on the Worker page.
5. Press **Start a demo pay stream**: the demo wallet streams 300 tUSD over 30 minutes to the account, as an employer would, and you watch it arrive.
6. Withdraw what has been earned.
7. Ask for an advance and press **Ask the demo lender**: it funds the request as a lender would (up to 300 tUSD), and you approve it.
8. Withdraw again: the lender is repaid first, in the same transaction, and the rest comes to you.

Each demo action is once per wallet or account per day, with a daily cap across everyone (`ADELANTO_FAUCET_DAILY_CAP`, default 40). The demo wallet is set with `ADELANTO_FAUCET_MNEMONIC` on the server only (see `frontend/.env.example`); without it these buttons do not appear and the app behaves as before. Repayments of demo advances go back to the demo wallet. Locally, the same works with `just frontend` once a funded test wallet is set there.

---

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

1. **Open a Pay Account.** The worker mints the account's NFT into a state UTxO and registers the account's stake credential. One script hash is the NFT policy, the state address, the credential that authorizes claims, and the account id.
2. **Stream pay.** The employer locks tUSD with the library's vesting `lock`, with the Pay Account as beneficiary. No Adelanto code runs.
3. **Withdraw (claim).** The vesting contract releases what has vested only when the Pay Account's script runs (withdraw-0 authorization). That script spends the account's state in the same transaction and decides where the money goes.
4. **Advance.** Worker and lender both sign. The lender pays the principal to the worker; the account records a lien of principal plus fee. The limit is a share (from Settings) of the pay still to vest in the account's streams, valued with the library's own vesting math and capped by what each stream really holds.
5. **Repay.** While the lien is open, every claim pays the lender first, until the debt is zero and the lien clears. The lender may trigger a claim itself; then the worker's share must reach the worker in the same transaction.

The full protocol, with every transaction shape, is in [`spec/adelanto.md`](spec/adelanto.md).

### Repository

| Component | Tool | What it holds |
|---|---|---|
| [`on-chain/`](on-chain) | Aiken | `pay_account` (mint, spend, withdraw, publish under one hash), the accounting rules, and the tests |
| [`off-chain/`](off-chain) | MeshJS v2 | Transaction parts for every action, a client, and the CLI |
| [`frontend/`](frontend) | Next.js | Employer, worker and lender views; CIP-30 wallets; a server-side provider proxy |
| [`devnet/`](devnet) | Yaci DevKit | The local chain the end-to-end test runs on |
| [`spec/`](spec) | Markdown | The protocol specification the code is checked against |

The components meet only through `blueprint/plutus.json`, the root `.env`, and (for the frontend) the off-chain package's public API. The frontend is the one exception to the template's "blueprint and `.env` only" rule: it imports the built `adelanto-off-chain` package, so the browser and the CLI build transactions with the same code, the code the devnet test runs. See [`AGENTS.md`](AGENTS.md).

---

## How it uses the tools

**cardano-init.** The first commit is the untouched project from `cardano-init` (Aiken + MeshJS + Yaci DevKit, with the contracts-library option). Adelanto replaced the generated gift-card example, kept the build and test orchestration, the blueprint and `.env` seams and the devnet end-to-end harness, and added the frontend as one more component with its own `build`, `test` and `clean`.

**ContractsLibrary** (`contracts-library-aiken` v0.2.0 and `@contracts-library/meshjs` v0.2.0, pinned together; `just check-versions`, the first step of `just test`, fails if the Aiken and npm pins ever differ):

| Library part | How Adelanto uses it |
|---|---|
| Linear vesting, **Use** | Every pay stream is the library's vesting contract, unchanged: its schedule, its claim and its locker recovery. Streams are created with `lockParts` and claimed with `claimParts`. The deployment uses the library's published `linear_vesting` script at its published hash; [`off-chain/src/deployment.test.ts`](off-chain/src/deployment.test.ts) checks that, and that a fresh build still gives every deployed hash and id. |
| Linear vesting, **Compose** | `pay_account` values collateral with `linear.vested_quantity` and `bundle_well_formed`, so an advance is measured exactly as the vesting contract will release it. |
| Authorization model, **Compose** | The stream's beneficiary is a script; `pay_account` authorizes claims with a withdraw-0 (`withdraw_zero.accept_registration`, `registerWithdrawalScript`) and routes the money. |
| Settings, **Use** and **Compose** | Parameters (paused, max advance, fee, stream asset) live in a Settings instance, launched and changed with `launchParts`, `proposeParts` and `applyParts`, and read on-chain with `settings/utils.get_settings_datum`. |
| Smart wallet, **Use** | The employer treasury ([`spec/treasury.md`](spec/treasury.md)): `smart_wallet` with `full_recipient_allow_list` (vesting address only), `recipient_datum_check` (stream datum, employer as locker) and `fee_cap`; members in a second Settings instance. A treasury spend plus `lockParts` funds a stream in one transaction. |

**Library candidate issues this touches.** Adelanto is one data point for several of the library's open exploration issues:

- [#39 Streaming Payments / Payroll](https://github.com/input-output-hk/contracts-library/issues/39) asks whether payroll is a distinct contract or a configuration of linear vesting. Here it is a configuration: every pay stream is the library's linear vesting, unmodified, with a script as beneficiary, and a partial withdrawal is the library's claim with its continuation.
- [#35 Lending](https://github.com/input-output-hk/contracts-library/issues/35): a narrow, peer-to-peer case. The collateral is unvested pay, valued with `linear.vested_quantity` and capped by what each stream actually holds (spec I9). Debt and collateral are the same asset, so no price oracle is needed, and repayment is routed by the beneficiary script instead of a liquidation.
- [#42 Emergency Pause / Circuit-Breaker](https://github.com/input-output-hk/contracts-library/issues/42): `paused` in Settings, read as a reference input, blocks new advances only. Claims never read Settings, so a pause cannot trap pay (spec I1).
- [#11 Pluggable authorization credential](https://github.com/input-output-hk/contracts-library/issues/11): the Pay Account is a script credential standing in for the worker's key as the stream's beneficiary, satisfied with withdraw-0; the treasury is the smart wallet with three of its withdrawal scripts. [`FEEDBACK.md`](FEEDBACK.md) has measured costs of the withdraw-0 path on preprod.

---

## Security

The spec lists the invariants (§6), the threat model and the assumptions (§7), what must be accepted (C1–C26) and what must be rejected (R1–R29), and properties checked on generated transactions (P1–P9). Every item is a test:

| Where | What |
|---|---|
| [`on-chain/validators/pay_account.test.ak`](on-chain/validators/pay_account.test.ak) | Open, publish, withdraw and claims without a lien (C1–C9, R1–R8), and a claim composed with the library vesting validator |
| [`on-chain/validators/advance.test.ak`](on-chain/validators/advance.test.ak) | Routed claims and advances (C10–C23, R9–R23), including payments to the right key under someone else's stake credential. The lien-claim controls run the library vesting validator and the withdraw-0 on the same transaction as `spend` |
| [`on-chain/validators/escape.test.ak`](on-chain/validators/escape.test.ak) | Claims that try to slip out of a lien or take the worker's pay (C24–C26, R24–R29) |
| [`on-chain/validators/properties.test.ak`](on-chain/validators/properties.test.ak) | Properties on generated transactions run through all three scripts: a routed claim is accepted, one unit short is rejected, an advance at the limit is accepted and one over is rejected (P5–P8). `just -f on-chain/Justfile pbt` runs them at 1,000 samples |
| [`on-chain/lib/adelanto/rules.test.ak`](on-chain/lib/adelanto/rules.test.ak) | Fuzzed properties: the lender is never paid more than the debt, the worker's share is never negative, collateral only falls with time, the fee rounds up, debt stays within collateral (P1–P4, P9) |
| [`off-chain/src/adelanto/adelanto.integration.test.ts`](off-chain/src/adelanto/adelanto.integration.test.ts) | The whole lifecycle on a Yaci devnet, inside `just test` |
| [`off-chain/src/adelanto/attack.integration.test.ts`](off-chain/src/adelanto/attack.integration.test.ts) | On a Yaci devnet, two hand-built claims that bypass the off-chain checks (one against a forged state with no lien, one where the lender drops the worker's share) are submitted, and the node itself rejects both with a script failure; the honest claim built the same way is accepted |
| [`off-chain/src/deployment.test.ts`](off-chain/src/deployment.test.ts) | A fresh build gives exactly the hashes and ids deployed on preprod (`deployments/preprod.json`) |
| [`off-chain/src/adelanto/treasury.integration.test.ts`](off-chain/src/adelanto/treasury.integration.test.ts) | The treasury on a Yaci devnet: a stream funded from it, a payout elsewhere and a stream with another locker refused, a claim from the funded stream |

An adversarial review of the validator, done separately from the code it reviewed, found three ways around the lien before the final deployment: re-locking released pay in a new stream, hiding it in a decoy stream spent in the same claim, and a lender-triggered claim keeping assets other than the lien asset. Each was proved with a failing test and fixed (R23–R28); [`FEEDBACK.md`](FEEDBACK.md) has the story.

The ContractsLibrary is pre-release and not audited, and neither is Adelanto.

---

## Preprod deployment

Deployed with the CLI on **preprod**, through Koios. The validator is the one at commit `de5393a`. The deployment record (scripts, parameters, addresses and the setup transactions) is [`deployments/preprod.json`](deployments/preprod.json); the demo transactions are linked in the tables below.

**Scripts and assets**

| What | Id | Address |
|---|---|---|
| Pay Account (`pay_account`, applied for the demo worker): NFT policy, state address and stake credential | `93812cf7065f417a712ce67c52aa57bbe45012b882b453e125e637ac` | [`addr_test1wzfczt8hqe05z7n39nn8c54227a7g5qjhzptg5lpyhnr0tqmkt73x`](https://preprod.cardanoscan.io/address/addr_test1wzfczt8hqe05z7n39nn8c54227a7g5qjhzptg5lpyhnr0tqmkt73x) |
| `pay_account` before its parameters are applied (blueprint) | `edeec023a2b59819f2611c0204d61852875fa87f8350e63f50369a5b` | parameterized per worker |
| Library linear vesting (every pay stream) | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | [`addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`](https://preprod.cardanoscan.io/address/addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq) |
| Library Settings (policy of the parameter NFT, token `settings`) | `7f27c1de1d7b64da4df5ba4d29edf8cd4c04691a5f99931cc701b7ef` | [`addr_test1wplj0sw7r4akfkjd7kay620dlrx5cprfrf0enycucuqm0mc9j4cvr`](https://preprod.cardanoscan.io/address/addr_test1wplj0sw7r4akfkjd7kay620dlrx5cprfrf0enycucuqm0mc9j4cvr) |
| tUSD, the test stream asset (native script of the admin key) | policy `60b8a10a4dec1e1ffe43cd3048c23e0d7519c7f38d8e260478cdf05d`, name `tUSD` | |

Settings: advances limited to 50% of unvested pay, a 2% fee, not paused, and a one-hour delay between proposing and applying a change.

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

The stream paid out exactly 1,000 tUSD (81 + 121 + 798); the lender lent 200 and got back 204.

**Through the web app**

A second run on Dec 11, with the worker in Lace through the web app (Pay Account `e503843fd6dbadc0544e54d3ae2be0bfcaee677163bb0d1263706ce4`). The streams came from the demo employer's key and the advance was funded by the demo lender.

| Step | What happened | Transaction |
|---|---|---|
| Open the Pay Account | The worker opens it from the Worker page in Lace | [`8443cc20…`](https://preprod.cardanoscan.io/transaction/8443cc20fee9dd9ed4c2103f9fc9ca6b4bc5033355559ce2bfc92035cd051353) |
| Stream pay | 500 tUSD over 1 hour | [`ba2614e0…`](https://preprod.cardanoscan.io/transaction/ba2614e0ee0387c78da72b5e8de06a7348e5b6996c1be7e8a60a7700e3b4cf4b) |
| Withdraw, no advance | 491 tUSD to the worker (9 still to vest) | [`9fa895aa…`](https://preprod.cardanoscan.io/transaction/9fa895aa4fd54485fcd524e345673f6397265aa725026974ab2edaf3797c29b4) |
| Stream pay | 1,000 tUSD over 2 hours | [`42b40508…`](https://preprod.cardanoscan.io/transaction/42b405081822f0a0817f53b7e3f83166d197b0b71972e80c1958f4e52b17349a) |
| Advance | The worker asks for 150 tUSD; the lender signs the offer and the worker approves it in Lace. 150 tUSD to the worker, lien of 153 | [`6b76f8a4…`](https://preprod.cardanoscan.io/transaction/6b76f8a4f041c7a1f0f222413e649748ed810b534aa8c1ee0c524794dfb641d8) |
| Withdraw, routed | 569 released from both streams (560 + 9): 153 to the lender, 416 to the worker; the lien clears | [`7dcf3859…`](https://preprod.cardanoscan.io/transaction/7dcf3859b7fe579aa4720308a4e45e9e7a08ac11e3cef36bd9c774a02ed72e4a) |

**The employer treasury** ([`spec/treasury.md`](spec/treasury.md))

| What | Id | Address |
|---|---|---|
| Treasury wallet (library `smart_wallet`; NFT policy, token `treasury`) | `6769129876e3e32aa6df93b31214826722b1a59881bbb881940d716f` | [`addr_test1wpnkjy5cwm37x24xm7fmxys5sfnj9vd9nzqmhwypjsxhzmct2ru0s`](https://preprod.cardanoscan.io/address/addr_test1wpnkjy5cwm37x24xm7fmxys5sfnj9vd9nzqmhwypjsxhzmct2ru0s) |
| Members' Settings (library `settings`, the employer 1-of-1) | `2684b465f2bb6c7af23b01cd1973a7a4507cab47bf32beede31aa4dd` | [`addr_test1wqngfdr972akc7hj8vqu6xtn57j9ql9tg7ln90hduvd2fhgtn7q70`](https://preprod.cardanoscan.io/address/addr_test1wqngfdr972akc7hj8vqu6xtn57j9ql9tg7ln90hduvd2fhgtn7q70) |
| Spender scripts: `full_recipient_allow_list`, `recipient_datum_check`, `fee_cap` (3 ada) | `1dc030fb…`, `2e0ea108…`, `2b1bd1c8…` (full hashes in the record) | withdraw-0 |

| Step | What happened | Transaction |
|---|---|---|
| Set up members | Members' Settings NFT minted: the employer, 1 of 1 | [`79face1f…`](https://preprod.cardanoscan.io/transaction/79face1fa8e57181aed09a7840a91b2d5067c8f2234d3ef717fa2e7866347d8f) |
| Create the treasury | Wallet NFT minted, with its three spending rules | [`577dd00a…`](https://preprod.cardanoscan.io/transaction/577dd00a889aa473ff2b8ebcc04dfb012d692097dbcc1e17f629f99d83c9f73c) |
| Deposit | 3,000 tUSD and 30 tADA from the employer | [`06a260bb…`](https://preprod.cardanoscan.io/transaction/06a260bbf20f24f162c31bb9619bfa9d8b186eb64ab2de690685733c57506543) |
| Fund a stream | 500 tUSD over 60 minutes to the demo worker's Pay Account, in one transaction; the treasury paid the 0.86 tADA fee and the stream's deposit | [`f711b0c1…`](https://preprod.cardanoscan.io/transaction/f711b0c14fc720f916846e29897af7d84bbaeadf0ab81fbaa0e8b4ee5cb0a21a) |

The funded stream sits at the vesting address with the same datum shape as any other, and the worker's account counts it like the first one. The Treasury page lists this treasury (it is in `frontend/.env.example`) once the employer's wallet is connected.

---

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

The project was built with Claude Code as a pair programmer, working from the `AGENTS.md` that `cardano-init` generates. Claude wrote most of the code, ran the tools, and drafted the docs. Separate Claude agents built the first version of the frontend and did the adversarial review of the validator. Every design decision that affects security was confirmed by me before it was made. [`FEEDBACK.md`](FEEDBACK.md) records where the AI got Cardano and Mesh details right, where it got them wrong, and what that cost.

## Business model

Earned pay is free to withdraw: Adelanto charges nothing, and the worker pays the network fee, 0.62–0.69 tADA per withdrawal on preprod (about $0.08). Incumbent earned-wage-access apps charge for exactly that: $3.49 per instant transfer at DailyPay, £1.75 at Stream, and 96.6% of what US workers paid for earned-wage access in 2022 was these speed fees ([CFPB Data Spotlight, July 2024](https://www.consumerfinance.gov/data-research/research-reports/data-spotlight-developments-in-the-paycheck-advance-market/)). While an advance is being repaid, each withdrawal that repays the lender also funds the ledger's minimum ada for the repayment output (1.31 ada in the demo withdrawals), and that ada goes to the lender with the repayment. Money is made where a worker asks for money *before* it is earned, and from the employers who run payroll on it.

**Who pays, and for what**

| Revenue line | Who pays | How it works | Status |
|---|---|---|---|
| Advance fee | The worker, only when they take an advance | A flat fee on each advance, set in Settings (2% on preprod). It is added to the lien and repaid automatically from the worker's next withdrawals, before the worker is paid. | **Live in the contracts.** Today the whole fee goes to the lender. |
| Lending book | — (Adelanto as the first lender) | Adelanto funds advances from its own capital and earns the fee. An advance is repaid from pay that is already streaming, usually within one pay period, so the same capital can be lent many times a year. | Operational; the lender flow runs on preprod. |
| Employer plan | The employer | Payroll streaming, the payroll treasury and the dashboard, priced per active worker per month. Earned-wage access comes with the plan: the employer pays nothing extra per withdrawal or advance. | Product plan; the treasury and the streams it funds are live on preprod. |
| Protocol share | Lenders | Once outside lenders join, a share of each advance fee goes to the protocol. This needs one more parameter in Settings and one more output check in `pay_account`. | Roadmap. |

**Why the risk is low enough to price cheaply.** A payday lender has to collect. Adelanto does not: repayment comes first out of the worker's next withdrawals, and the chain enforces that order. An advance is capped at a share of pay that is already locked in the stream (50% on preprod), and streams the worker funds themselves do not count. What remains is the employer's ability to take back pay nobody has withdrawn once the stream's recovery time has passed. Lenders price that by vetting the employers whose streams they lend against ([Limitations](#limitations-and-roadmap)).

**Unit economics, illustrative.** A worker streaming $1,000 a month asks for $300. At a 2% fee the lender is owed $306, and gets it back as the next $306 of pay vests, in about 9 days at that rate. For the worker that is about 80% APR if repaid in one go, below the CFPB's own earned-wage-access example (109.5%) and payday loans (near 400%). For a lender with half its capital lent and the CFPB's 0.3% charge-off rate for employer-linked advances, it is about 34% a year (about 14% at a 1% fee), against 11.7% for Cardano's best stablecoin lending today (Liqwid, USDM, [DefiLlama](https://defillama.com/yields), Dec 12 2026). This assumes each month's pay is locked when the stream starts. The fee, the cap and the per-worker price are assumptions to test with the first employers, not results.

**What is new.** Credit against pay streams exists on other chains, but there the lender takes the whole stream or its NFT (Huma, 2023; Sablier, 2026), and Superfluid streams can be cancelled at any time. Here a lien sits on the worker's account: each withdrawal pays the lender first and the worker the rest, in the same transaction, and the pay stays locked in the library's vesting contract until its recovery time. We found no live equivalent on Cardano. Incumbents need a payroll integration per employer to get repaid; here the stream is the payroll and the lien is the deduction.

**Who it is for first.** Remote workers and contractors already paid in stablecoins, often across borders and by monthly invoice, who wait weeks for money they have already earned: in Argentina, 93% of remote workers on Deel are paid in dollars, with stablecoins ahead of pesos. Their employers already hold stablecoins, so streaming pay costs them nothing new. On mainnet the stream asset would be USDCx, 64% of Cardano's stablecoin supply; it is a Settings parameter, so the switch needs no code change.

**Regulation.** Withdrawing earned pay is earned-wage access, which the CFPB (advisory opinion, December 2025) and the UK FCA treat as not credit. An advance on pay not yet earned is credit, so the lenders who fund advances hold whatever licence or registration their market requires (Nigeria's FCCPC 2025 rules, for example, cover payroll earned-wage-access platforms). The lien is non-recourse by construction: the lender can be repaid only from the stream.

## Limitations and roadmap

- **Locker trust.** A stream's employer can recover unclaimed pay after the stream's recovery time, and the lender is responsible for vetting the employers behind the streams it lends against. The lender's keeper (`just -f off-chain/Justfile keeper`) claims for the lender before then: when a claim would pay it at least `--min`, when it would clear the debt, and regardless of either within `--margin` hours of a recovery time. It runs with the lender's own key; a permissionless keeper is future work.
- **One advance at a time** per account, repaid only through claims.
- **Test asset.** The demo stream asset is a test token; with ada as the stream asset, a debt's value would move with ada.
- **Frontend store.** The account and treasury registries and the advance hand-off are kept by the app's server. Each change is signed with the wallet of the party it belongs to (CIP-30 `signData`, CIP-8): a short message naming the action, the API path, a hash of the request, the time and a one-time nonce, which the server checks. The server does not read the chain itself: a "completed" record is the worker's or the lender's word, and the transaction on chain is the truth.
- **Offers and requests.** An offer must be a lender-signed advance transaction for that account, principal and debt, at most 200 KB. When it is posted, the server also reads its inputs from the chain (with its own provider key) and refuses it if it would spend anything of the worker's, carry a certificate, withdrawal, mint or vote, spend another script, or take ada from the account's state; the worker's page runs the same check before Approve and disables Approve if it fails. If the chain provider is down, posting an offer answers 503. Withdrawing an offer removes it from the app, but the signed transaction stays valid until one of the coins it spends is spent. Per-key limits keep one wallet from filling the store (20 live signed requests per key; 10 accounts per owner, 10 treasuries per employer, 10 open offers per lender); a flood from many throwaway keys would still need platform rate limiting.
- **Withdrawals and many streams.** One withdrawal spends at most 8 pay streams, those releasing the most first; anything left in other streams comes with the next withdrawal, and the app and the CLI say so. This keeps a withdrawal within a transaction's execution budget even if someone sends the account many tiny streams.
- **Advance size.** A worker can ask for up to the limit as it will be in 15 minutes, because the limit shrinks as pay is earned and a lender needs time to fund the request. A request that drifts over the limit is flagged to both sides.
- **Employer recovery in the app.** The employer can take back unclaimed pay after a stream's recovery time with the library's vesting cancel; the app shows that date but has no button for it yet.
- **Treasury.** The treasury pins where money goes and who can recover it, not which Pay Account or schedule a stream names, and has no tUSD spending limit (the library's limits count ada only); its admin can still close it. On the CLI and the Treasury page, deployed on preprod (above); its end-to-end test, including the refused spends, runs on the devnet. See [`spec/treasury.md`](spec/treasury.md) §7.
- **Next:** a pooled lender vault, parameters governed by a DAO, an audit, and formal proofs of the spec's invariants.

Friction met while building, with the time each cost: [`FEEDBACK.md`](FEEDBACK.md).
