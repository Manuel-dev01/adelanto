# Testing

This page lists every test suite in the repository: what each one proves, how to run it on its own, and what a passing run looks like. Counts and durations come from runs on the HEAD this page was written against (WSL2 Ubuntu, warm caches, dependencies already installed). Expect a first run to be slower, because it installs packages and fetches Aiken dependencies.

## Contents

- [Everything at once](#everything-at-once)
- [Suites at a glance](#suites-at-a-glance)
- [On-chain (Aiken)](#on-chain-aiken)
- [Off-chain (TypeScript)](#off-chain-typescript)
- [Frontend](#frontend)
- [Devnet end-to-end](#devnet-end-to-end)
- [Deployment drift](#deployment-drift)
- [Continuous integration](#continuous-integration)
- [Where the spec items are tested](#where-the-spec-items-are-tested)

## Everything at once

```bash
just test
```

From the root, `just test` runs these steps in order ([`Justfile`](../Justfile)):

1. `check-versions`: every contracts-library pin names the same release;
2. `build-on-chain`: writes `blueprint/plutus.json`;
3. `test-on-chain`, `test-off-chain` and `test-frontend`;
4. `test-integration`: the devnet end-to-end tests.

A green run ends with `✓ All tests passed`. It takes about 9 minutes once dependencies are installed (measured on a fresh clone, Dec 12 2026: `just build` 3 min 21 s, then `just test` 8 min 23 s).

The root `Justfile` sets `CARDANO_INIT_REQUIRE_DEVNET=1`, so `just test` **fails** if Yaci DevKit is missing instead of quietly skipping the end-to-end tests. To skip them on purpose, run:

```bash
CARDANO_INIT_REQUIRE_DEVNET= just test
```

## Suites at a glance

| Suite | Command (from the repo root) | Tests | Time |
|---|---|---|---|
| Library pins | `just check-versions` | 1 check | under a second |
| On-chain | `just -f on-chain/Justfile test` | 103 (92 unit, 11 property at 100 samples) | about 50 s |
| On-chain properties, long run | `just -f on-chain/Justfile pbt` | 103, properties at 1,000 samples | about 7 min |
| Aiken formatting | `cd on-chain && aiken fmt --check` | | seconds |
| Off-chain | `just -f off-chain/Justfile test` | 123 in 13 files (119 run, 4 devnet tests skipped without a devnet) | about 30 s |
| Frontend | `just -f frontend/Justfile test` | type-check, then 149 in 10 files | about 20 s |
| Devnet end-to-end | `just test-integration` | smoke test, then the off-chain suite again with the 4 devnet tests running | a few minutes |

## On-chain (Aiken)

```bash
just -f on-chain/Justfile test     # aiken check
just -f on-chain/Justfile pbt      # aiken check --max-success 1000
```

`aiken check` prints a JSON report. A passing run ends with a summary of `"total": 103, "passed": 103, "failed": 0` (`"unit": 92, "property": 11`).

| File | Tests | What it proves |
|---|---|---|
| [`validators/pay_account.test.ak`](../on-chain/validators/pay_account.test.ak) | 28 | Open, publish, withdraw and claims without a lien (spec C1–C9, R1–R8), and a claim composed with the library vesting validator |
| [`validators/advance.test.ak`](../on-chain/validators/advance.test.ak) | 50 | Routed claims and advances (C10–C23, R9–R23), including payments to the right key under someone else's stake credential. Its lien-claim controls run the library vesting validator, the withdraw-0 and `spend` on the same transaction (`run_claim`), so a rejection comes from the account script and not from a broken fixture |
| [`validators/escape.test.ak`](../on-chain/validators/escape.test.ak) | 14 | Claims that try to slip out of a lien or take the worker's pay (C24–C26, R24–R29): decoy streams, re-locking, lender claims that keep other assets, drain the state's ada or spend another contract's input |
| [`validators/properties.test.ak`](../on-chain/validators/properties.test.ak) | 5 properties | P5–P8 on whole generated transactions run through all three scripts: a routed claim is accepted; a repayment one unit short is rejected; a lender claim short of the owner's share by one unit is rejected; an advance exactly at the limit is accepted and one unit over is rejected |
| [`lib/adelanto/rules.test.ak`](../on-chain/lib/adelanto/rules.test.ak) | 6 properties | P1–P4 and P9 on fuzzed numbers: the lender is never paid more than the debt, the worker's share is never negative, collateral only falls with time and never exceeds what is locked, the fee rounds up, and debt stays within collateral when Settings are in range |

To run some tests only, pass `-m` with part of a test name, from `on-chain/`:

```bash
cd on-chain
aiken check -m r24     # the R24 tests
aiken check -m p8      # the two P8 properties
```

The `pbt` recipe runs the same tests with 1,000 samples per property instead of 100, as the contracts-library runs its own property tests nightly.

## Off-chain (TypeScript)

```bash
just -f off-chain/Justfile test
```

This installs dependencies if needed, inlines the blueprint (`npm run bundle-blueprint`) and runs `vitest run`. Without a devnet, a passing run ends with `Tests 119 passed | 4 skipped (123)`.

| File | Tests | What it proves |
|---|---|---|
| [`src/adelanto/adelanto.test.ts`](../off-chain/src/adelanto/adelanto.test.ts) | 32 | Encoders, decoders, script derivation, the claim split and the stream filter, offline |
| [`src/adelanto/offer.test.ts`](../off-chain/src/adelanto/offer.test.ts) | 18 | Adversarial offers: an honest offer, signed by a throwaway lender, then altered in each way a dishonest lender could. `verifyOffer` and `checkOfferSpends` must refuse each one, including offers that spend the worker's coins or use them as collateral |
| [`src/keeper.test.ts`](../off-chain/src/keeper.test.ts) | 26 | The keeper's pure decision (`decideClaim`) and its flags |
| [`src/adelanto/treasury.test.ts`](../off-chain/src/adelanto/treasury.test.ts) | 18 | The treasury's scripts, its exact balancing and its funding parts |
| [`src/deployment.test.ts`](../off-chain/src/deployment.test.ts) | 6 | Deployment drift (see [below](#deployment-drift)) |
| [`src/strict-provider.test.ts`](../off-chain/src/strict-provider.test.ts) | 7 | A failed UTxO read throws instead of reading as an empty address (Koios and Blockfrost) |
| [`src/signed-request.test.ts`](../off-chain/src/signed-request.test.ts) | 4 | The signed-request message format and body hash |
| [`src/settings.test.ts`](../off-chain/src/settings.test.ts) | 3 | Settings script derivation and datum decoding |
| [`src/adelanto/client.test.ts`](../off-chain/src/adelanto/client.test.ts) | 3 | CIP-30 (hex) and Mesh (bech32) wallets give the same key hash |
| [`src/node.test.ts`](../off-chain/src/node.test.ts) | 2 | A provider that never answers cannot hang a command |
| [`src/adelanto/adelanto.integration.test.ts`](../off-chain/src/adelanto/adelanto.integration.test.ts) | 2, devnet only | The whole lifecycle (Settings, tUSD, open, stream, claim, advance, an owner-triggered routed claim, then the final claim made by the keeper as the lender), and the 8-stream cap per claim, so a stranger's tiny streams cannot block withdrawals |
| [`src/adelanto/attack.integration.test.ts`](../off-chain/src/adelanto/attack.integration.test.ts) | 1, devnet only | Two hand-built claims that bypass the client's checks are submitted while a lien is open. One is the worker's, against a forged state with no lien. The other is the lender's, leaving out the owner's share. The node rejects both with a script failure and accepts the honest claim built the same way |
| [`src/adelanto/treasury.integration.test.ts`](../off-chain/src/adelanto/treasury.integration.test.ts) | 1, devnet only | Funding a stream from the treasury, refusing a payout elsewhere and a stream with another locker, then a claim from the funded stream |

To run one file, use the package script, which bundles the blueprint first:

```bash
cd off-chain
npm test -- src/keeper.test.ts
```

## Frontend

```bash
just -f frontend/Justfile test
```

This runs `tsc --noEmit` and then `vitest run`. It needs no network and no wallet, and it builds the off-chain package first if that package is stale. A passing run ends with `Tests 149 passed (149)`.

| File | Tests | What it proves |
|---|---|---|
| [`src/lib/validate.test.ts`](../frontend/src/lib/validate.test.ts) | 36 | Validation of API request bodies: account parameters, amounts, labels, offers, treasury deployments, provider paths |
| [`src/components/pages.test.tsx`](../frontend/src/components/pages.test.tsx) | 30 | Smoke renders of every page, offline and without a wallet: each page still renders and says why it has no data |
| [`src/lib/server/demo.test.ts`](../frontend/src/lib/server/demo.test.ts) | 20 | The demo wallet's switch, caps, lock and held inputs |
| [`src/lib/server/advances.test.ts`](../frontend/src/lib/server/advances.test.ts) | 15 | The advance hand-off: who may make each move, from which state |
| [`src/lib/advance.test.ts`](../frontend/src/lib/advance.test.ts) | 14 | The fundable limit, out-of-date offers and chain time for a withdrawal preview |
| [`src/lib/server/signed.test.ts`](../frontend/src/lib/server/signed.test.ts) | 10 | Real CIP-8 signatures from throwaway wallets: bad, stale, replayed and wrong-key requests are refused |
| [`src/lib/errors.test.ts`](../frontend/src/lib/errors.test.ts) | 8 | Error messages and retries |
| [`src/lib/live-utxos.test.ts`](../frontend/src/lib/live-utxos.test.ts) | 7 | Coins a wallet offers but the chain has already spent are left out |
| [`src/lib/server/store.test.ts`](../frontend/src/lib/server/store.test.ts) | 6 | The Redis store's compare-and-set, against an in-memory Redis |
| [`src/components/demo.test.tsx`](../frontend/src/components/demo.test.tsx) | 3 | The `/try` guide lists every step, and offers the demo wallet only when the server has one |

To run one file:

```bash
cd frontend
npm test -- src/lib/server/signed.test.ts
```

## Devnet end-to-end

These tests need [Yaci DevKit](https://devkit.yaci.xyz) (CI uses `@bloxbean/yaci-devkit` 0.12.0) on Linux x64 or macOS arm64. On Windows, use WSL2.

```bash
npm install -g @bloxbean/yaci-devkit@0.12.0
just build-on-chain        # the devnet tests need pay_account in the blueprint
just test-integration      # fails if yaci-devkit is missing (CARDANO_INIT_REQUIRE_DEVNET=1)
```

`just test-integration` calls `just -f devnet/Justfile test`, which runs [`devnet/scripts/devnet-test.sh`](../devnet/scripts/devnet-test.sh). The script:

1. starts a throwaway devnet in its own process group;
2. waits up to 150 s until the node is forging, the indexer has caught up and the faucet can pay;
3. runs the smoke test [`devnet/integration.test.mjs`](../devnet/integration.test.mjs), which checks the protocol parameters and that the blueprint loads;
4. runs `just -f off-chain/Justfile test` again with `INDEXER_URL` pointing at the devnet, so the three `*.integration.test.ts` files (4 tests) run as well;
5. always tears the devnet down, even on failure or Ctrl-C.

Called directly, `just -f devnet/Justfile test` skips and passes when Yaci DevKit is missing, unless `CARDANO_INIT_REQUIRE_DEVNET` is set.

On a cold machine the first start downloads the node, Yaci Store and Ogmios, which can take far longer than the 150 s wait. The [Devnet end-to-end workflow](../.github/workflows/devnet.yml) handles this by starting the devnet once before the test. Locally, run `just -f devnet/Justfile dev` once until it is up, then stop it with Ctrl-C and `just -f devnet/Justfile clean`.

## Deployment drift

[`off-chain/src/deployment.test.ts`](../off-chain/src/deployment.test.ts) runs offline inside the off-chain suite. It checks that a fresh build gives exactly what [`deployments/preprod.json`](../deployments/preprod.json) records:

- the `pay_account` blueprint hash;
- the demo worker's account hash once its parameters are applied;
- the library vesting hash;
- the Settings policy;
- the tUSD unit;
- every treasury hash and address.

If you change on-chain code or the library pin, this test fails. That means a redeploy (see [deployment.md](deployment.md#redeploying-the-protocol)), not a test to update.

## Continuous integration

| Workflow | When | Steps |
|---|---|---|
| [`ci.yml`](../.github/workflows/ci.yml) | every push to `main`, every pull request, by hand | Aiken 1.1.24, Node 22, `just`, then `just check-versions`, `aiken fmt --check`, `just build`, `just test-on-chain`, `just test-off-chain`, `just test-frontend` |
| [`devnet.yml`](../.github/workflows/devnet.yml) | by hand, from the Actions tab | Installs Yaci DevKit 0.12.0, caches its components (about 2.6 GB on a cold runner), then `just build-on-chain` and `just test-integration` with `CARDANO_INIT_REQUIRE_DEVNET=1`. Takes 20 minutes or more on a cold runner |

Every CI step is a Justfile recipe, so you can reproduce a CI failure locally with the same command. The badges at the top of the [README](../README.md) show the latest result of each workflow.

## Where the spec items are tested

| Spec items | Tests |
|---|---|
| C1–C9, R1–R8 | `on-chain/validators/pay_account.test.ak` |
| C10–C23, R9–R23 | `on-chain/validators/advance.test.ak` |
| C24–C26, R24–R29 | `on-chain/validators/escape.test.ak` |
| P1–P4, P9 | `on-chain/lib/adelanto/rules.test.ak` |
| P5–P8 | `on-chain/validators/properties.test.ak` |
| R10, R13 on a real node | `off-chain/src/adelanto/attack.integration.test.ts` |
| Treasury C and R items | [`spec/treasury.md`](../spec/treasury.md) §8 and §9 name each test |
| The offer checks (spec §7, "Offers the worker co-signs") | `off-chain/src/adelanto/offer.test.ts` |

The test names follow the spec's item numbers (for example `r24_…`, `c25_…`, `p8_…`), so `aiken check -m <item>` from `on-chain/` runs the tests for one item.
