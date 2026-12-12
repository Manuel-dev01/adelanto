# Architecture

This document explains how Adelanto is put together: the components and where they meet, what comes from the ContractsLibrary, how the on-chain script works, how each action flows through the system, where trust sits, and how it is tested. The protocol rules themselves are in [`spec/adelanto.md`](../spec/adelanto.md) and [`spec/treasury.md`](../spec/treasury.md). This document points at them and does not repeat them. File paths are relative to the repository root.

## Contents

- [The system at a glance](#the-system-at-a-glance)
- [Components and their boundaries](#components-and-their-boundaries)
- [What comes from the ContractsLibrary](#what-comes-from-the-contractslibrary)
- [On-chain design](#on-chain-design)
- [Data flows](#data-flows)
- [Trust boundaries](#trust-boundaries)
- [Provider access, stores and configuration](#provider-access-stores-and-configuration)
- [Testing architecture](#testing-architecture)
- [Limits and assumptions](#limits-and-assumptions)

## The system at a glance

```mermaid
flowchart TB
  subgraph build["Build time"]
    OC["on-chain/ (Aiken)<br/>pay_account"] -- "aiken build" --> BP[("blueprint/plutus.json")]
    BP -- "bundle-blueprint.mjs" --> PKG["off-chain/ package<br/>adelanto-off-chain"]
  end
  subgraph run["Run time"]
    CLI["CLI and keeper<br/>off-chain/src/cli.ts"] --> PKG
    subgraph web["frontend/ (Next.js)"]
      PAGES["Pages in the browser<br/>/worker /employer /lender /treasury /try"]
      API["Server routes<br/>/api/*"]
    end
    PAGES -- "imports" --> PKG
    API -- "imports" --> PKG
    PAGES -- "JSON + wallet-signed auth" --> API
    PAGES -- "CIP-30" --> WAL["Browser wallet<br/>(Lace, Eternl)"]
    API -- "/api/provider proxy, key added" --> PROV["Koios or Blockfrost"]
    API --> STORE[("Store: .data/registry.json<br/>or Upstash Redis")]
    CLI -- "INDEXER_URL set" --> DEV["Yaci DevKit devnet"]
    CLI -- "INDEXER_URL blank" --> PROV
  end
  PROV --> CHAIN[("Cardano preprod")]
```

Three things cross component boundaries:

- **`blueprint/plutus.json`**, the CIP-57 blueprint that the on-chain build writes.
- **The root `.env`**, the connection seam. A running devnet writes `INDEXER_URL` and the related keys into it.
- **The off-chain package's public exports.** Only the frontend uses them. This is the one exception to the cardano-init rule that components meet only through the blueprint and `.env`, and [`AGENTS.md`](../AGENTS.md) (rule 5) explains why.

## Components and their boundaries

| Component | Path | Language and tool | Produces | Consumes |
|---|---|---|---|---|
| On-chain | [`on-chain/`](../on-chain) | Aiken 1.1.24, Plutus V3 | `blueprint/plutus.json` | contracts-library-aiken v0.2.0, stdlib v4.0.0, fuzz v3.0.0 |
| Blueprint | [`blueprint/`](../blueprint) | CIP-57 JSON | | written by `just -f on-chain/Justfile build`, git-ignored |
| Off-chain | [`off-chain/`](../off-chain) | TypeScript, Mesh 2.0.1 | the `adelanto-off-chain` package (`dist/`), the CLI, the keeper | the blueprint, the root `.env`, `off-chain/.env.local` |
| Frontend | [`frontend/`](../frontend) | Next.js 15, React 19 | the web app | the off-chain package (`file:../off-chain`), `frontend/.env.local` |
| Devnet | [`devnet/`](../devnet) | Yaci DevKit | a local chain, its keys in the root `.env` | |
| Deployments | [`deployments/preprod.json`](../deployments/preprod.json) | JSON | the preprod deployment record | read by `off-chain/src/deployment.test.ts` |
| Spec | [`spec/`](../spec) | Markdown | the protocol statement the code is checked against | |

Each component has its own `Justfile` with `build`, `test` and `clean`. The root [`Justfile`](../Justfile) runs them in order, and `just test` also runs `check-versions` and the devnet end-to-end test.

### On-chain (`on-chain/`)

- [`validators/pay_account.ak`](../on-chain/validators/pay_account.ak): the only Adelanto validator. It is a multivalidator with `mint`, `spend`, `withdraw` and `publish` handlers under one hash.
- [`lib/adelanto/rules.ak`](../on-chain/lib/adelanto/rules.ak): the accounting. This covers what counts as a stream of the account (`is_stream`), what a claim releases (`claimed`, `released_value`), tagged payments (`paid`), collateral (`collateral`), the repayment (`repayment`), the debt (`advance_debt`) and the limit (`within_limit`).
- [`lib/adelanto/types.ak`](../on-chain/lib/adelanto/types.ak): `AccountState`, `Lien`, `Params` and the redeemers.
- [`lib/protocol_settings.ak`](../on-chain/lib/protocol_settings.ak): reads `Params` from the Settings reference input with the library's `get_settings_datum`.
- [`lib/adelanto/fixtures.ak`](../on-chain/lib/adelanto/fixtures.ak): transaction fixtures for the tests.
- Tests: `validators/*.test.ak` and `lib/adelanto/rules.test.ak` (see [testing.md](testing.md)).

The library's vesting and Settings validators are **not** compiled here. They ship precompiled in `@contracts-library/meshjs`, so they are not in the blueprint ([`on-chain/Justfile`](../on-chain/Justfile)).

### Blueprint (`blueprint/plutus.json`)

`just -f on-chain/Justfile build` runs `aiken build` and copies `plutus.json` into `blueprint/`. Before each off-chain build, test or start, [`off-chain/scripts/bundle-blueprint.mjs`](../off-chain/scripts/bundle-blueprint.mjs) inlines that file into `off-chain/src/blueprint.generated.ts`. That way the built package carries the validator, and neither the browser nor the server reads the file at run time. If the blueprint is missing, the script writes a null placeholder, and `hasPayAccount()` reports that the account script is absent rather than crashing (`off-chain/src/blueprint.ts`, `off-chain/src/adelanto/scripts.ts`).

### Off-chain package, CLI and keeper (`off-chain/`)

The package has two entry points ([`off-chain/package.json`](../off-chain/package.json) `exports`):

- **`adelanto-off-chain`** ([`src/index.ts`](../off-chain/src/index.ts)) is framework-agnostic and safe in a browser:
  - [`src/adelanto/parts.ts`](../off-chain/src/adelanto/parts.ts): pure transaction parts for open, stream, claim and advance. It also holds the claim planner (`planClaim`), the stream filter (`countsAsStream`) and the claim cap (`MAX_CLAIM_STREAMS` = 8, `selectClaimStreams`).
  - [`src/adelanto/data.ts`](../off-chain/src/adelanto/data.ts): datum and redeemer encoders and decoders.
  - [`src/adelanto/scripts.ts`](../off-chain/src/adelanto/scripts.ts): derives `pay_account` from the bundled blueprint for one account's parameters.
  - [`src/adelanto/settings.ts`](../off-chain/src/adelanto/settings.ts): the Adelanto Settings instance (launch, propose, apply, read).
  - [`src/adelanto/client.ts`](../off-chain/src/adelanto/client.ts): the `Adelanto` client, which fetches chain state and builds each action (`openAccount`, `stream`, `claim`, `quoteAdvance`, `advance`, `mintTestUsd`).
  - [`src/adelanto/treasury.ts`](../off-chain/src/adelanto/treasury.ts): the employer treasury client (`Treasury`).
  - [`src/adelanto/offer.ts`](../off-chain/src/adelanto/offer.ts): offer checks (`verifyOffer`, `checkOfferSpends`).
  - [`src/signed-request.ts`](../off-chain/src/signed-request.ts): the signed-request message format that the browser, the server and the CLI share.
  - [`src/strict-provider.ts`](../off-chain/src/strict-provider.ts): makes a failed UTxO read throw instead of returning an empty list, and gives each provider request a 30 s timeout (`PROVIDER_TIMEOUT_MS`).
- **`adelanto-off-chain/node`** ([`src/node.ts`](../off-chain/src/node.ts)) is for Node only. It loads the environment, picks the provider, creates one wallet per role and reads and writes `adelanto.json`.

The CLI ([`src/cli.ts`](../off-chain/src/cli.ts)) runs each action with the wallet of the role that acts: `MNEMONIC` (admin), `EMPLOYER_MNEMONIC`, `WORKER_MNEMONIC` and `LENDER_MNEMONIC` from `off-chain/.env.local`. It records what it deploys in `off-chain/adelanto.json`, which is per network and git-ignored. The lender's keeper ([`src/keeper.ts`](../off-chain/src/keeper.ts)) splits into a pure decision (`decideClaim`), one pass over the accounts (`keeperPass`) and a loop (`runKeeper`). Every recipe is in [`off-chain/Justfile`](../off-chain/Justfile), and [cli.md](cli.md) lists them.

### Frontend (`frontend/`)

**Pages** (`frontend/src/app/`) render client components from `frontend/src/components/`:

| Route | Component | What it does |
|---|---|---|
| `/` | `home.tsx`, `landing-visuals.tsx` | Landing page |
| `/try` | `demo.tsx` (`TryGuide`) | Step-by-step guide with one wallet, plus the demo-wallet buttons |
| `/worker` | `worker.tsx`, `claim.tsx`, `advance.tsx`, `streams.tsx`, `ticker.tsx` | Open a Pay Account, watch pay vest, withdraw, request and approve an advance |
| `/employer` | `employer.tsx` | Stream pay to a Pay Account from the connected wallet |
| `/lender` | `lender.tsx`, `claim.tsx` (`LenderClaim`) | Fund requests, trigger repayment withdrawals |
| `/treasury` | `treasury.tsx` | Create a treasury, deposit, fund streams from it |

The app pages share `app/(app)/layout.tsx`, which provides the header and, on phones, the bottom role bar.

**The chain, in the browser** ([`frontend/src/lib/chain.ts`](../frontend/src/lib/chain.ts)). The browser loads the off-chain package's `Adelanto` and `Treasury` clients over a Mesh Koios or Blockfrost provider whose base URL is the app's own `/api/provider`. Transactions are built in the browser and signed by the CIP-30 wallet ([`lib/wallet.tsx`](../frontend/src/lib/wallet.tsx), which refuses a wallet on another network). Before a build, [`lib/live-utxos.ts`](../frontend/src/lib/live-utxos.ts) filters the wallet's coins against the chain, because Lace offered coins it had already spent.

**Server routes** (`frontend/src/app/api/`), with their logic in `frontend/src/lib/server/`:

| Route | Methods | Who may write | Logic |
|---|---|---|---|
| `/api/config` | GET | | `config.ts`: public configuration plus whether a demo wallet is set |
| `/api/provider/[...path]` | GET, POST | | `config.ts` `upstream()`: proxy to Koios or Blockfrost |
| `/api/accounts` | GET, POST | the account owner | `accounts.ts` |
| `/api/treasuries` | GET, POST | the treasury's employer key | `treasuries.ts` |
| `/api/advances` | GET, POST | the account owner (request) | `advances.ts` `createRequest` |
| `/api/advances/[id]` | GET, POST | depends on the action (below) | `advances.ts` `checkOffer`, `applyAction` |
| `/api/demo/fund` | POST | the payment key of the receiving address | `demo.ts` `fundWallet` |
| `/api/demo/stream` | POST | the account owner | `demo.ts` `streamToAccount` |
| `/api/demo/lend` | POST | the owner of the request's account | `demo.ts` `lendOnRequest` |

Reads are public. Every POST except the provider proxy carries a wallet-signed `auth` (see [Trust boundaries](#trust-boundaries)). An advance moves through these states (`lib/server/advances.ts`):

```mermaid
stateDiagram-v2
  [*] --> requested: worker requests
  requested --> offered: lender offers (signed tx)
  offered --> requested: lender withdraws offer
  offered --> completed: worker or lender marks it done
  requested --> cancelled: worker cancels
  offered --> cancelled: worker cancels
```

### Devnet (`devnet/`)

[`devnet/Justfile`](../devnet/Justfile) has two modes:

- `just -f devnet/Justfile dev` starts a persistent Yaci DevKit devnet and writes `INDEXER_URL`, `INDEXER_PORT` and `YACI_ADMIN_URL` into the root `.env` (`devnet/scripts/set-env.mjs`). The CLI then uses it and tops up each wallet from its faucet.
- `just -f devnet/Justfile test` starts a throwaway devnet ([`devnet/scripts/devnet-test.sh`](../devnet/scripts/devnet-test.sh)). It waits until the chain moves and the faucet can pay, runs the smoke test (`devnet/integration.test.mjs`), runs the off-chain suite again with `INDEXER_URL` set, and always tears the devnet down.

The web app does not use the devnet. It talks to a public network only.

### Deployments (`deployments/`)

[`deployments/preprod.json`](../deployments/preprod.json) records the preprod deployment: the Settings seed and parameters, the demo worker's account parameters and id, the `pay_account` blueprint hash, the tUSD unit, the treasury deployment with its derived hashes and addresses, and the treasury's setup transactions. [`off-chain/src/deployment.test.ts`](../off-chain/src/deployment.test.ts) rebuilds every hash from source and compares. See [deployment.md](deployment.md).

## What comes from the ContractsLibrary

Versions: `contracts-library-aiken` v0.2.0 (on-chain) and `@contracts-library/meshjs` 0.2.0 (off-chain and frontend). They are pinned together, and `just check-versions` fails if any pin differs.

| Library piece | Mode | Where Adelanto uses it |
|---|---|---|
| Linear vesting validator (precompiled) | Use, unmodified | Every pay stream. Published hash `22de5b9b…`, checked by `deployment.test.ts` |
| `lockParts`, `claimParts` | Use | `off-chain/src/adelanto/parts.ts` (`streamParts`, `claimAccountParts`) |
| `vested_quantity`, `bundle_well_formed` | Compose | `on-chain/lib/adelanto/rules.ak` values collateral exactly as vesting releases it |
| `vestedQuantity`, `vestingScriptAddress` | Use | The off-chain mirror of the collateral rule, the CLI status and the live ticker |
| `withdraw_zero.accept_registration` | Compose | `pay_account`'s `publish` handler |
| `registerWithdrawalScript` | Use | Registers the account's stake credential when it opens (`openAccountParts`) |
| Settings (`settings_typed`), `launchParts`, `proposeParts`, `applyParts` | Use | Adelanto's parameters (`off-chain/src/adelanto/settings.ts`) |
| `settings/utils.get_settings_datum` | Compose | `on-chain/lib/protocol_settings.ak` |
| `smart_wallet`, `full_recipient_allow_list`, `recipient_datum_check`, `fee_cap`, untyped Settings | Use | The employer treasury (`off-chain/src/adelanto/treasury.ts`, [`spec/treasury.md`](../spec/treasury.md)) |

Everything else is Adelanto's own code: `pay_account` and its rules, the transaction parts around the library parts, the client, the CLI, the keeper, the offer checks, the signed requests and the web app.

## On-chain design

### The Pay Account multivalidator

`pay_account` takes five parameters (spec §3.1): `owner` (the worker's key), `seed` (a UTxO spent on opening, which makes the hash unique), `settings_policy` and `settings_token_name` (the Settings NFT) and `vesting_hash` (the library vesting script). Applying them gives one script hash, `own`, which serves as:

- the **policy of the account NFT** `(own, "account")` (`mint` handler);
- the **address of the state UTxO**, `Script(own)` with no stake credential (`spend` handler);
- the **stake credential** that authorizes claims with a withdrawal of 0 (`withdraw` handler), registered once (`publish` handler);
- the **account id**: every payment the account requires is an output with inline datum `own` (a "tagged" output, `rules.paid`).

```mermaid
flowchart LR
  subgraph vest["Library vesting address"]
    S1["Stream 1<br/>datum: beneficiary = Script(own)"]
    S2["Stream 2<br/>datum: beneficiary = Script(own)"]
  end
  subgraph acct["Script(own)"]
    ST["State UTxO<br/>NFT (own, account)<br/>AccountState: owner_address, lien"]
  end
  SET["Settings UTxO<br/>(library settings_typed)<br/>paused, max_advance_bps, fee_bps, stream asset"]
  S1 -.->|"claim needs withdraw-0 of Script(own)"| ST
  S2 -.->|"claim needs withdraw-0 of Script(own)"| ST
  SET -.->|"reference input, OpenAdvance only"| ST
```

### State UTxO and lien

Exactly one UTxO holds the account NFT. Its inline datum is `AccountState { owner_address, lien: Option<Lien> }`, and a `Lien` is `{ lender_key, lender_address, debt, policy, name }` (`on-chain/lib/adelanto/types.ak`, spec §3.3). Every `spend` keeps the state at the same address, with the same tokens and the same `owner_address` (`pay_account.ak`, the lines before `when redeemer is`). The lien pins the debt's asset when it opens, so a later Settings change cannot retarget an open debt.

### Withdraw-0 authorization

The library vesting validator releases a stream only when its beneficiary credential is authorized in the transaction. For a script beneficiary, that means a withdrawal from that script's stake credential (the library's authorization model). `pay_account`'s `withdraw` handler passes only if an input holds the account NFT (`pay_account.ak` `withdraw`). So every claim must spend the state UTxO, and the `spend` handler decides the routing:

- **No lien:** the owner signs, and the lien stays `None`.
- **With a lien:** `repay = min(claimed, debt)` must reach `lender_address` in tagged outputs, and the new debt is `debt − repay` (the lien clears at 0). If the owner did not sign, the lender did. Then the claim may spend only the state, this account's streams and UTxOs at the lender's key, the state keeps its ada, and every released asset goes to `owner_address` in tagged outputs, minus the repayment.

`claimed` is measured per stream instance, crediting each at most what it held (`rules.claimed`). Re-locking released pay into a new stream, or into a copy of a decoy stream, therefore cannot hide a release (spec §3.5, R23–R25).

### Settings as a reference input

Only `OpenAdvance` reads Settings, through `protocol_settings.read`, which finds the reference input holding the parameter NFT (`get_settings_datum`). `Claim` never reads Settings, so neither a pause nor a missing Settings UTxO can block a withdrawal (spec I1). Changing a parameter goes through the library's propose-then-apply flow, with a one-hour delay on preprod. The CLI launches Settings (`settings-init`). `AdelantoSettings` in `off-chain/src/adelanto/settings.ts` has `propose` and `apply`, but there is no CLI command for them.

### OpenAdvance

`OpenAdvance { principal, lender_key, lender_address }` requires all of the following (spec C14–C22):

- there is no open lien;
- the owner and the lender both sign;
- Settings are not paused;
- `principal > 0`, and `lender_address != owner_address`;
- the lower bound of the validity range is finite (it is "now");
- no stream of the account is spent;
- the owner receives at least `principal` in a tagged output;
- `debt = principal + ceil(principal × fee_bps / 10000)` stays within `max_advance_bps` of the collateral;
- the new lien records exactly that debt and asset.

Collateral is the sum, over streams given as reference inputs, of `min(unvested amount, what the UTxO holds)`. Only well-formed streams count, and only those whose locker is not the owner's own key (`rules.collateral`).

## Data flows

Each diagram shows who builds, who signs and what the chain checks. "App server" is the Next.js server routes. In the web app, the "worker", "employer" and "lender" are browser wallets over CIP-30.

### Open a Pay Account

```mermaid
sequenceDiagram
  actor W as Worker (browser)
  participant WA as Worker wallet
  participant API as App server
  participant C as Chain
  W->>W: Adelanto.openAccount picks a seed UTxO, derives pay_account
  W->>WA: sign tx (mint NFT, register stake credential, state UTxO)
  WA->>C: submit
  C->>C: pay_account mint (Open): seed spent, one NFT, clean state, owner signed
  C->>C: pay_account publish: RegisterCredential only
  W->>WA: signData (register-account message)
  W->>API: POST /api/accounts {params, label, openTxHash, auth}
  API->>API: verify signature and nonce, signer must be params.owner
  API->>API: derive the account id, store the record
```

The registry exists because nothing on chain indexes an account's parameters (the seed especially), and they are needed to derive the script. The CLI keeps the same parameters in `off-chain/adelanto.json` instead.

### Stream pay

```mermaid
sequenceDiagram
  actor E as Employer
  participant EW as Employer wallet
  participant C as Chain
  E->>E: Adelanto.stream builds library lockParts, beneficiary = Script(own), locker = employer
  E->>EW: sign
  EW->>C: submit
  Note over C: Only the library vesting address is involved. No Adelanto code runs.
```

The web app and the CLI set the stream's recovery time to one day after it ends (`RECOVERY_DELAY_MS` in `employer.tsx` and `treasury.tsx`, and `cli.ts`).

### Withdraw, no lien

```mermaid
sequenceDiagram
  actor W as Worker
  participant WA as Worker wallet
  participant C as Chain
  W->>W: Adelanto.claim fetches state and streams, planClaim picks up to 8 streams, largest release first
  W->>WA: sign (worker pays the fee)
  WA->>C: submit
  C->>C: vesting Claim for each stream, beneficiary authorized?
  C->>C: pay_account withdraw-0: state UTxO is spent
  C->>C: pay_account spend Claim: owner signed, lien stays None
```

### Withdraw while an advance is open

```mermaid
sequenceDiagram
  actor W as Worker
  participant WA as Worker wallet
  participant C as Chain
  W->>W: planClaim computes repay = min(claimed, debt) and the owner's share
  W->>W: outputs: tagged repay to lender_address, rest to worker, state with debt - repay
  W->>WA: sign (worker pays the fee and the repayment output's min ada)
  WA->>C: submit
  C->>C: vesting Claim and withdraw-0 as above
  C->>C: spend Claim: paid(lender_address) >= repay, new lien = debt - repay or None
```

### Advance: request, offer, approve

```mermaid
sequenceDiagram
  actor W as Worker (browser)
  participant API as App server
  actor L as Lender (Lender page or CLI offer)
  participant P as Chain provider
  participant C as Chain
  W->>API: POST /api/advances {accountId, principal, auth}
  API->>API: signer is the account owner, no other open request, status requested
  L->>API: GET /api/advances, GET /api/accounts
  L->>L: Adelanto.advance builds OpenAdvance with the lender as payer
  L->>L: lender signs the tx (partial), then signs the offer message
  L->>API: POST /api/advances/{id} {action offer, tx, lenderAddress, debt, auth}
  API->>API: signer is the key of lenderAddress, request still open
  API->>P: resolveOnChain: read the inputs the offer spends
  API->>API: verifyOffer + checkOfferSpends, then status offered
  W->>API: GET /api/advances/{id} returns offerTx
  W->>P: checkOfferSpends again, terms read from the tx outputs
  W->>W: signData (complete message), then wallet signs the tx
  W->>C: submit
  C->>C: pay_account spend OpenAdvance: both signed, not paused, within limit, lien recorded
  W->>API: POST /api/advances/{id} {action complete, txHash, auth}
```

The worker asks for at most the limit as it will be 15 minutes later (`FUNDING_WINDOW_MS` in `frontend/src/lib/advance.ts`), because the limit falls as pay vests. The approve screen flags an offer whose inputs have moved since it was signed (`offerOutOfDate`). With the CLI, `just -f off-chain/Justfile offer <request id> [app url]` does the lender's half (`offer` in `cli.ts`). The CLI's own `advance` command signs with both wallets in one go and does not use the app.

### Lender-triggered withdrawal

```mermaid
sequenceDiagram
  actor L as Lender
  participant LW as Lender wallet
  participant C as Chain
  L->>L: Adelanto.claim(role lender): signer must be lien.lender_key
  L->>L: fee and collateral only from UTxOs at the lender key
  L->>L: outputs: tagged repay to lender, tagged owner share to owner_address
  L->>LW: sign
  LW->>C: submit
  C->>C: spend Claim without the owner's signature: inputs limited to state, streams and lender-key UTxOs
  C->>C: state ada not lowered, every released asset reaches the owner minus repay
```

### Keeper

```mermaid
sequenceDiagram
  participant K as Keeper (lender key)
  participant C as Chain
  participant API as App registry (optional, --app)
  loop every 5 minutes (--interval), or once (--once)
    K->>K: accounts from adelanto.json, plus the app's /api/accounts with --app
    K->>C: read each state, keep the liens owed to this lender
    K->>C: read streams, claimable now, recovery times
    K->>K: decideClaim: claim if repay >= --min, or it clears the debt, or a stream is within --margin hours of recovery
    K->>C: lender-triggered claim (skipped with --dry-run)
  end
```

### Treasury funding

```mermaid
sequenceDiagram
  actor E as Employer (admin and 1-of-1 member)
  participant EW as Employer wallet
  participant C as Chain
  E->>E: once: launch members' Settings, then mint the wallet NFT and register 3 spender scripts
  E->>EW: deposit tUSD and ada (wallet Deposit)
  E->>E: Treasury.fundStream: wallet Spend + library lockParts, no change output
  E->>E: build with fee 0, read the minimum fee, build again with it
  E->>EW: sign as operator (collateral from the operator)
  EW->>C: submit
  C->>C: smart_wallet Spend: members' Settings threshold met
  C->>C: withdraw-0 full_recipient_allow_list: outputs only at the vesting address
  C->>C: withdraw-0 recipient_datum_check: stream datum, script beneficiary, employer locker
  C->>C: withdraw-0 fee_cap: fee <= max_fee
```

The stream that results is the same output a key wallet's `lockParts` makes, so `pay_account` counts it as collateral like any other ([`spec/treasury.md`](../spec/treasury.md) T5).

### Demo wallet

```mermaid
sequenceDiagram
  actor W as Visitor (one wallet)
  participant API as App server
  participant S as Store
  participant P as Chain provider
  W->>API: POST /api/demo/fund {address, auth}
  API->>S: claimDemo: once per key per 24 h, daily cap, take the lock
  API->>P: demo wallet sends 1,000 tUSD + 20 tADA, and a separate 5 tADA coin
  API->>S: release the lock, keep spent inputs out of coin selection for 10 min
  W->>API: POST /api/demo/stream {accountId, auth}
  API->>P: demo wallet streams 300 tUSD over 30 min to the account
  W->>API: POST /api/advances (an ordinary request)
  W->>API: POST /api/demo/lend {advanceId, auth}
  API->>API: demo wallet builds and signs the advance (at most 300 tUSD)
  API->>API: checkOffer, then applyAction offer, recorded in the same store update
  Note over W,API: The worker then approves the offer as in the advance flow above
```

The demo wallet's mnemonic, `ADELANTO_FAUCET_MNEMONIC`, is read on the server only (`frontend/src/lib/server/demo.ts`). Without it, every demo route answers 404 and the UI hides the buttons. A short lock in the store serializes demo transactions across server instances (429 while it is busy). Inputs of recent demo transactions stay out of coin selection: for 10 minutes, or for an hour for an offer waiting for approval.

## Trust boundaries

```mermaid
flowchart LR
  subgraph chain["Enforced by the chain"]
    A1["pay_account: routing, lien, limit, signatures"]
    A2["library vesting: schedule, recovery_time"]
    A3["library Settings and smart wallet"]
  end
  subgraph server["Checked by the app server"]
    B1["wallet-signed requests"]
    B2["offer checks against chain inputs"]
    B3["per-key limits, demo caps"]
  end
  subgraph trusted["Trusted, not enforced"]
    C1["the store's records"]
    C2["the chain provider's answers"]
    C3["Settings admin, employers, demo-wallet operator"]
  end
```

**What the chain enforces** (spec §6 and §7): repayment comes first while a lien is open; the lender is never paid more than the debt; the worker gets everything else; one lien at a time; the advance limit against real, non-self-funded collateral; pausing blocks only new advances; and the employer cannot recover a stream before its `recovery_time`. A bug or a dishonest party in the app server, the browser or the CLI cannot break these rules. The attack test shows the node rejecting hand-built claims that skip the off-chain checks.

**What the app server checks** (`frontend/src/lib/server/`):

- **Signed requests** (`signed.ts`, format in `off-chain/src/signed-request.ts`). Each mutating request carries `auth: { message, address, key, signature }` from CIP-30 `signData` (CIP-8). The message names the action and the API path, and carries a SHA-256 of the canonical JSON body, an `issued` time within 10 minutes of the server's clock and a random nonce. The server rebuilds and compares the action, path and body hash. It checks the signature and that the key is the address's payment key, and it records the nonce, which is good for one use. A bad, stale or replayed signature gets 401, the wrong signer 403.
- **Who may sign** (the routes and `advances.ts` `applyAction`):
  - register an account, request, cancel: the account owner;
  - register a treasury: the treasury's employer key;
  - offer: the key of `lenderAddress`;
  - withdraw an offer: that offer's lender;
  - complete: the worker or the offer's lender.
- **Offer checks** (`advances.ts` `checkOffer`, `off-chain/src/adelanto/offer.ts`). An offer must be at most 200 KB. `verifyOffer` checks that it reads back as a transaction the lender signed, that it requires the worker's signature, and that it keeps this account's state with a lien for `debt` to that lender in tUSD while paying the worker the principal. `checkOfferSpends` runs against inputs read from the chain (`resolveOnChain`: Koios `utxo_info` or Blockfrost `txs/{hash}/utxos`). It refuses any certificate, withdrawal, mint, vote or proposal; any input or collateral at the worker's key; any script input other than the state; any key input whose key has not signed; and a state continuation with less ada. If the provider cannot be read, posting answers 503. The worker's approve screen runs the same `checkOfferSpends` before enabling Approve (`frontend/src/components/advance.tsx`).
- **Limits** (`store.ts` `LIMITS`): 20 live signed requests per key, 10 accounts per owner, 10 treasuries per employer, 10 open offers per lender and 50 advance records per account, plus global caps. The demo routes allow each action once per wallet or account per 24 hours, within a daily cap (`ADELANTO_FAUCET_DAILY_CAP`, default 40).

**What is trusted:**

- **The store's records.** The server does not watch the chain. A "completed" advance is the worker's or the lender's word, and the transaction on chain is the truth. An account listed in the registry was registered by its owner, but nothing checks that the account was ever opened.
- **The chain provider**, for the inputs an offer spends and for everything the pages show. The worker's wallet summary is a second check on what a transaction spends.
- **The Settings admin**, to keep `fee_bps >= 0` and `max_advance_bps <= 10000`, which are not range-checked on chain (spec §7).
- **Employers.** After `recovery_time` an employer can take back unclaimed pay, lien or not, and an owner could control another locker key. Vetting employers is the lender's job, and the keeper claims before recovery times.
- **The demo wallet's operator.** It holds test funds only and plays employer and lender in `/try`.
- **The libraries.** The ContractsLibrary is pre-release and not audited, and neither is Adelanto.

## Provider access, stores and configuration

### Provider access

- **Browser.** The browser never holds a provider key. Its Mesh provider points at `/api/provider`. The route (`frontend/src/app/api/provider/[...path]/route.ts`) checks the path (`checkProviderPath` in `lib/validate.ts`), forwards only GET and POST with `content-type` and `accept`, adds the key on the server (`upstream()` in `lib/server/config.ts`), limits bodies to 512 KB and times out after 30 s.
- **Upstream choice** (`upstream()`). Blockfrost is used when `BLOCKFROST_PROJECT_ID` is set: blockfrost.io, or `BLOCKFROST_URL` for a compatible host such as a Demeter port, with the key sent as both `project_id` and `dmtr-api-key`. Otherwise the server uses Koios at `KOIOS_URL`, or the public Koios for the network, with `Authorization: Bearer $KOIOS_TOKEN` only when a token is set.
- **Server-side reads.** The offer check (`resolveOnChain`) and the demo wallet (`upstreamProvider` in `demo.ts`) use the same upstream directly. The demo wallet clears Mesh's default `Authorization` header, because keyless Koios refuses `Bearer undefined`.
- **CLI** (`off-chain/src/node.ts` `loadEnv`, `createProvider`). If `INDEXER_URL` is set in the root `.env`, the CLI uses the Yaci devnet. Otherwise it uses Blockfrost if `BLOCKFROST_PROJECT_ID` is set, and Koios if not. Every provider gets the 30 s request timeout, and Koios and Blockfrost reads go through `strictUtxoReads`.
- **Server start-up.** `frontend/src/instrumentation.ts` raises Node's per-address connect attempt to 2 s, so providers that are slow to accept do not fail with ETIMEDOUT where IPv6 is unreachable (WSL).

### Stores

`frontend/src/lib/server/store.ts` keeps one JSON document (`StoreData`): accounts, advances with the offer transaction, treasuries, signed-request nonces and the demo wallet's bookkeeping. The environment picks the backend, never a request:

| Backend | When | How writes stay consistent |
|---|---|---|
| File `registry.json` in `frontend/.data/` (or `ADELANTO_DATA_DIR`) | default, local | Writes are queued in the process. Each one writes a temp file, then renames it |
| Redis over REST (Upstash) | `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`) set | A Lua compare-and-set on a version counter, retried up to 8 times. Keys `{adelanto}:registry` and `{adelanto}:version` |

The hosted app uses Redis, because Vercel's server instances share no disk.

### Configuration seams

| File | Read by | Keys |
|---|---|---|
| `.env` (root, committed) | off-chain, devnet | `CARDANO_NETWORK`, `INDEXER_URL`, `INDEXER_PORT` (written by the devnet's `dev`), the other connection keys |
| `off-chain/.env.local` (from [`off-chain/.env.example`](../off-chain/.env.example)) | CLI, keeper, devnet tests | `KOIOS_TOKEN`, `BLOCKFROST_PROJECT_ID`, `BLOCKFROST_URL`, `MNEMONIC`, `EMPLOYER_MNEMONIC`, `WORKER_MNEMONIC`, `LENDER_MNEMONIC` |
| `off-chain/adelanto.json` (written by the CLI) | CLI, keeper | Settings deployment, accounts by name, treasury |
| `frontend/.env.local` (from [`frontend/.env.example`](../frontend/.env.example)) | frontend server only | `CARDANO_NETWORK`, `KOIOS_TOKEN`, `BLOCKFROST_PROJECT_ID`, `BLOCKFROST_URL`, `KOIOS_URL`, `ADELANTO_SETTINGS_SEED_TX`, `ADELANTO_SETTINGS_SEED_INDEX`, `ADELANTO_SETTINGS_AUTH_KEY_HASH`, `ADELANTO_SETTINGS_APPLY_DELAY`, `ADELANTO_TUSD_UNIT`, `ADELANTO_ACCOUNTS`, `ADELANTO_TREASURIES`, `ADELANTO_DATA_DIR`, `KV_REST_API_URL`, `KV_REST_API_TOKEN`, `ADELANTO_FAUCET_MNEMONIC`, `ADELANTO_FAUCET_DAILY_CAP` |

The browser sees only what `/api/config` returns: the network, the provider kind, the Settings deployment, the tUSD unit, the explorer and whether a demo wallet is set (`publicConfig()` and `demoEnabled()`).

## Testing architecture

```mermaid
flowchart LR
  U1["Aiken unit tests<br/>C*, R* items"] --> T["just test"]
  U2["Aiken property tests<br/>P1-P9"] --> T
  U3["off-chain unit tests<br/>parts, offers, keeper, signed requests"] --> T
  U4["deployment drift test"] --> T
  U5["frontend unit and smoke-render tests"] --> T
  D1["devnet smoke test"] --> T
  D2["devnet lifecycle, treasury, attack tests"] --> T
  T --> CI["CI: ci.yml on every push<br/>devnet.yml by hand"]
```

| Layer | Where | What it proves |
|---|---|---|
| Unit (on-chain) | `on-chain/validators/pay_account.test.ak`, `advance.test.ak`, `escape.test.ak` | Each spec completeness (C1–C26) and soundness (R1–R29) item, with the lien-claim controls running the library vesting validator and the withdraw-0 on the same transaction |
| Property (on-chain) | `on-chain/lib/adelanto/rules.test.ak`, `on-chain/validators/properties.test.ak` | P1–P9 on fuzzed numbers and on whole generated transactions run through all three scripts |
| Adversarial | `escape.test.ak` (R24–R29), and `offer.test.ts`, which alters an honest offer every way a dishonest lender could | Known attacks stay closed |
| Unit (off-chain, frontend) | `off-chain/src/**/*.test.ts`, `frontend/src/**/*.test.ts(x)` | Parts, plans, offer checks, keeper decisions, signed requests, store, demo caps, page smoke renders |
| Deployment drift | `off-chain/src/deployment.test.ts` | A fresh build gives exactly the hashes and ids in `deployments/preprod.json` |
| Devnet end-to-end | `off-chain/src/adelanto/adelanto.integration.test.ts`, `treasury.integration.test.ts` | The whole lifecycle and the treasury on a real node |
| Attack | `off-chain/src/adelanto/attack.integration.test.ts` | The node rejects two hand-built bypass claims and accepts the honest one |
| CI | `.github/workflows/ci.yml`, `devnet.yml` | The pins check, `aiken fmt --check`, the build and the unit tests on every push. The devnet tests run by hand |

[testing.md](testing.md) gives the counts, the durations and how to run each suite on its own.

## Limits and assumptions

- **Locker trust.** A stream's employer can recover unclaimed pay after the stream's recovery time, and the lender is responsible for vetting the employers behind the streams it lends against. The lender's keeper (`just -f off-chain/Justfile keeper`) claims for the lender before then. It claims when a claim would pay the lender at least `--min`, when a claim would clear the debt, and in any case within `--margin` hours of a recovery time. It runs with the lender's own key, and a permissionless keeper is future work.
- **One advance at a time** per account, repaid only through claims.
- **Test asset.** The demo stream asset is a test token. With ada as the stream asset, the value of a debt would move with the price of ada.
- **Frontend store.** The app's server keeps the account and treasury registries and the advance hand-off. Each change is signed with the wallet of the party it belongs to (CIP-30 `signData`, CIP-8): a short message naming the action, the API path, a hash of the request, the time and a one-time nonce, which the server checks. The server does not read the chain itself, so a "completed" record is the worker's or the lender's word, and the transaction on chain is the truth.
- **Offers and requests.** An offer must be a lender-signed advance transaction for that account, principal and debt, and at most 200 KB. When an offer is posted, the server also reads its inputs from the chain with its own provider key. It refuses the offer if it would spend anything of the worker's; carry a certificate, withdrawal, mint or vote; spend another script; or take ada from the account's state. The worker's page runs the same check and disables Approve if it fails. If the chain provider is down, posting an offer answers 503. Withdrawing an offer removes it from the app, but the signed transaction stays valid until one of the coins it spends is spent. Per-key limits keep one wallet from filling the store: 20 live signed requests per key, 10 accounts per owner, 10 treasuries per employer and 10 open offers per lender. A flood from many throwaway keys would still need platform rate limiting.
- **Withdrawals and many streams.** One withdrawal spends at most 8 pay streams, those releasing the most first. Anything left in other streams comes with the next withdrawal, and the app and the CLI say so. This keeps a withdrawal within a transaction's execution budget even if someone sends the account many tiny streams.
- **Advance size.** A worker can ask for up to the limit as it will be in 15 minutes, because the limit shrinks as pay is earned and a lender needs time to fund the request. A request that drifts over the limit is flagged to both sides.
- **Employer recovery in the app.** The employer can take back unclaimed pay after a stream's recovery time with the library's vesting cancel. The app shows that date but has no button for it yet.
- **Treasury.** The treasury pins where money goes and who can recover it, but not which Pay Account or schedule a stream names. It has no tUSD spending limit, because the library's limits count ada only, and its admin can still close it. It is available on the CLI and the Treasury page and is deployed on preprod. Its end-to-end test, including the refused spends, runs on the devnet. See [`spec/treasury.md`](../spec/treasury.md) §7.
- **Two claimers, one state UTxO.** Under a lien, the worker and the lender's keeper can both build claims. If both are submitted at once, one fails with an already-spent input and is rebuilt (spec §7).
- **Accounts are permanent.** There is no close or burn in this version.
