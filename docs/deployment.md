# Deployment

This page covers what is deployed on preprod and the transactions that prove it works, how to deploy the protocol again, how the hosted web app is built and uploaded, and how to set up the demo wallet behind `/try`.

## Contents

- [The preprod deployment](#the-preprod-deployment)
- [Transactions](#transactions)
- [The employer treasury](#the-employer-treasury)
- [Redeploying the protocol](#redeploying-the-protocol)
- [Pointing the web app at a deployment](#pointing-the-web-app-at-a-deployment)
- [Hosting on Vercel](#hosting-on-vercel)
- [The demo wallet](#the-demo-wallet)

## The preprod deployment

The protocol was deployed with the CLI on **preprod**, through Koios. The validator is the one at commit `de5393a`. The deployment record, [`deployments/preprod.json`](../deployments/preprod.json), holds the scripts, the parameters, the addresses and the treasury's setup transactions, and [`off-chain/src/deployment.test.ts`](../off-chain/src/deployment.test.ts) checks that a fresh build still gives every hash in it.

**Scripts and assets**

| What | Id | Address |
|---|---|---|
| Pay Account (`pay_account`, applied for the demo worker): NFT policy, state address and stake credential | `93812cf7065f417a712ce67c52aa57bbe45012b882b453e125e637ac` | [`addr_test1wzfczt8hqe05z7n39nn8c54227a7g5qjhzptg5lpyhnr0tqmkt73x`](https://preprod.cardanoscan.io/address/addr_test1wzfczt8hqe05z7n39nn8c54227a7g5qjhzptg5lpyhnr0tqmkt73x) |
| `pay_account` before its parameters are applied (blueprint) | `edeec023a2b59819f2611c0204d61852875fa87f8350e63f50369a5b` | parameterized per worker |
| Library linear vesting (every pay stream) | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | [`addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`](https://preprod.cardanoscan.io/address/addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq) |
| Library Settings (policy of the parameter NFT, token `settings`) | `7f27c1de1d7b64da4df5ba4d29edf8cd4c04691a5f99931cc701b7ef` | [`addr_test1wplj0sw7r4akfkjd7kay620dlrx5cprfrf0enycucuqm0mc9j4cvr`](https://preprod.cardanoscan.io/address/addr_test1wplj0sw7r4akfkjd7kay620dlrx5cprfrf0enycucuqm0mc9j4cvr) |
| tUSD, the test stream asset (native script of the admin key) | policy `60b8a10a4dec1e1ffe43cd3048c23e0d7519c7f38d8e260478cdf05d`, name `tUSD` | |

Settings: advances are limited to 50% of unvested pay, with a 2% fee, not paused, and a one-hour delay between proposing and applying a change. The Settings seed is `5a4c585b…#2` and its admin key is `da2f4d55…`. Both are in `deployments/preprod.json` and `frontend/.env.example`.

## Transactions

### The demo lifecycle, with the CLI

| Step | What happened | Transaction |
|---|---|---|
| Launch Settings | Parameter NFT minted with the values above | [`6e64e515…`](https://preprod.cardanoscan.io/transaction/6e64e5159110dcee826b599482895ad4b9f913f8544cdfe2dfe0d8dd8970ab95) |
| Mint tUSD | 10,000 to the employer, 5,000 to the lender | [`c0e9c02e…`](https://preprod.cardanoscan.io/transaction/c0e9c02efc3a7ea8c903b60b7defb592cfdca1f859e2b00225ce10a790d76329), [`25b703d9…`](https://preprod.cardanoscan.io/transaction/25b703d95970aac6de2374f1cf44f596e12ca62a5ea117976237bfabed92b5ac) |
| Open the Pay Account | NFT minted to the state, stake credential registered | [`da8d4d9a…`](https://preprod.cardanoscan.io/transaction/da8d4d9a03ae0adadf7cc5fce02ebe0753e1ba592cf9636e9a29a6bab9280f03) |
| Stream pay | 1,000 tUSD over 60 minutes, library `lock` | [`30a3cf27…`](https://preprod.cardanoscan.io/transaction/30a3cf27aa0f7dae4cef40bced5bcc074c6097105c1343fc252871e561797f2a) |
| Claim, no lien | 81 tUSD to the worker | [`6f5a832a…`](https://preprod.cardanoscan.io/transaction/6f5a832a9d28bd57c4b09441cfad0ffe8a050e635c8439981e8916c6892640cb) |
| Advance | Lender pays 200 tUSD to the worker; lien of 204 (the limit was then 441) | [`355504d0…`](https://preprod.cardanoscan.io/transaction/355504d0d29eff1b51196a44e4f1f0cd7bad9958dfb4292a6fdb013cca4c80ed) |
| Claim, routed | All 121 released goes to the lender; 83 still owed | [`7710125c…`](https://preprod.cardanoscan.io/transaction/7710125cfc77362a458f2c6b145a54cad6772c8b1d33b16fd5fd0779042d144b) |
| Claim, triggered by the lender | 798 released: 83 to the lender, 715 to the worker; the lien clears | [`61cbed82…`](https://preprod.cardanoscan.io/transaction/61cbed824a7c195520b0bdc473df8b9c8b7a7eac8292d5e536e9fbfbaed93e6e) |

The stream paid out exactly 1,000 tUSD (81 + 121 + 798). The lender lent 200 and got back 204.

### Through the web app

This was a second run, on Dec 11, with the worker in Lace using the web app (Pay Account `e503843fd6dbadc0544e54d3ae2be0bfcaee677163bb0d1263706ce4`). The streams came from the demo employer's key, and the demo lender funded the advance.

| Step | What happened | Transaction |
|---|---|---|
| Open the Pay Account | The worker opens it from the Worker page in Lace | [`8443cc20…`](https://preprod.cardanoscan.io/transaction/8443cc20fee9dd9ed4c2103f9fc9ca6b4bc5033355559ce2bfc92035cd051353) |
| Stream pay | 500 tUSD over 1 hour | [`ba2614e0…`](https://preprod.cardanoscan.io/transaction/ba2614e0ee0387c78da72b5e8de06a7348e5b6996c1be7e8a60a7700e3b4cf4b) |
| Withdraw, no advance | 491 tUSD to the worker (9 still to vest) | [`9fa895aa…`](https://preprod.cardanoscan.io/transaction/9fa895aa4fd54485fcd524e345673f6397265aa725026974ab2edaf3797c29b4) |
| Stream pay | 1,000 tUSD over 2 hours | [`42b40508…`](https://preprod.cardanoscan.io/transaction/42b405081822f0a0817f53b7e3f83166d197b0b71972e80c1958f4e52b17349a) |
| Advance | The worker asks for 150 tUSD; the lender signs the offer and the worker approves it in Lace. 150 tUSD to the worker, lien of 153 | [`6b76f8a4…`](https://preprod.cardanoscan.io/transaction/6b76f8a4f041c7a1f0f222413e649748ed810b534aa8c1ee0c524794dfb641d8) |
| Withdraw, routed | 569 released from both streams (560 + 9): 153 to the lender, 416 to the worker; the lien clears | [`7dcf3859…`](https://preprod.cardanoscan.io/transaction/7dcf3859b7fe579aa4720308a4e45e9e7a08ac11e3cef36bd9c774a02ed72e4a) |

## The employer treasury

The treasury is described in [`spec/treasury.md`](../spec/treasury.md).

| What | Id | Address |
|---|---|---|
| Treasury wallet (library `smart_wallet`; NFT policy, token `treasury`) | `6769129876e3e32aa6df93b31214826722b1a59881bbb881940d716f` | [`addr_test1wpnkjy5cwm37x24xm7fmxys5sfnj9vd9nzqmhwypjsxhzmct2ru0s`](https://preprod.cardanoscan.io/address/addr_test1wpnkjy5cwm37x24xm7fmxys5sfnj9vd9nzqmhwypjsxhzmct2ru0s) |
| Members' Settings (library `settings`, the employer 1-of-1) | `2684b465f2bb6c7af23b01cd1973a7a4507cab47bf32beede31aa4dd` | [`addr_test1wqngfdr972akc7hj8vqu6xtn57j9ql9tg7ln90hduvd2fhgtn7q70`](https://preprod.cardanoscan.io/address/addr_test1wqngfdr972akc7hj8vqu6xtn57j9ql9tg7ln90hduvd2fhgtn7q70) |
| Spender scripts: `full_recipient_allow_list`, `recipient_datum_check`, `fee_cap` (3 ada) | `1dc030fbb212f53589c564d0bae0516a8472297098acbe37e459e8da`, `2e0ea108ed0c9a6267fe967c7529f62af4bb7106e6185d90ccc7cbce`, `2b1bd1c836c015b30603b458e35e2b59acad57c98e512b6d9fa13b21` | withdraw-0 |

| Step | What happened | Transaction |
|---|---|---|
| Set up members | Members' Settings NFT minted: the employer, 1 of 1 | [`79face1f…`](https://preprod.cardanoscan.io/transaction/79face1fa8e57181aed09a7840a91b2d5067c8f2234d3ef717fa2e7866347d8f) |
| Create the treasury | Wallet NFT minted, with its three spending rules | [`577dd00a…`](https://preprod.cardanoscan.io/transaction/577dd00a889aa473ff2b8ebcc04dfb012d692097dbcc1e17f629f99d83c9f73c) |
| Deposit | 3,000 tUSD and 30 tADA from the employer | [`06a260bb…`](https://preprod.cardanoscan.io/transaction/06a260bbf20f24f162c31bb9619bfa9d8b186eb64ab2de690685733c57506543) |
| Fund a stream | 500 tUSD over 60 minutes to the demo worker's Pay Account, in one transaction; the treasury paid the 0.86 tADA fee and the stream's deposit | [`f711b0c1…`](https://preprod.cardanoscan.io/transaction/f711b0c14fc720f916846e29897af7d84bbaeadf0ab81fbaa0e8b4ee5cb0a21a) |

The funded stream sits at the vesting address with the same datum shape as any other stream, and the worker's account counts it like the first one. Because this treasury is listed in `frontend/.env.example` (`ADELANTO_TREASURIES`), the Treasury page shows it once the employer's wallet is connected.

## Redeploying the protocol

You can deploy your own instance on preprod (or preview) with the CLI. Your deployment will have its own Settings, its own tUSD and its own accounts. It does not touch the instance above.

1. **Wallets.** Copy `off-chain/.env.example` to `off-chain/.env.local` and fill in four throwaway **test** mnemonics: `MNEMONIC` (admin), `EMPLOYER_MNEMONIC` (it falls back to `MNEMONIC` when empty), `WORKER_MNEMONIC` and `LENDER_MNEMONIC`. [walkthrough.md](walkthrough.md#2-wallets) shows one way to make them. Fund each address with tADA from the [testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). The root `.env` must have `INDEXER_URL` blank (no devnet running), so the CLI uses Koios, or Blockfrost if `BLOCKFROST_PROJECT_ID` is set.
2. **Build:** `just build`.
3. **Launch Settings** with the same values as the preprod deployment (50%, 2%, a one-hour apply delay):

   ```bash
   just -f off-chain/Justfile settings-init 5000 200 3600000
   ```

   This writes `off-chain/adelanto.json` and prints the stream asset unit (`stream asset: tUSD (<policy id><hex name>)`). Without arguments, `settings-init` uses 5000, 200 and an apply delay of 0.
4. **Use it.** Continue with `mint-tusd`, `open-account`, `stream` and so on ([cli.md](cli.md)). For an employer treasury, run `treasury-init`, then `treasury-deposit`, then `treasury-stream`.

`adelanto.json` is per network. Move it aside before switching between a devnet and preprod.

**Changing the validator.** Any change to `on-chain/` code or to the library pin changes the `pay_account` hash, and with it every account. `off-chain/src/deployment.test.ts` then fails. That signals a redeploy, not a test to update: deploy again, then update `deployments/preprod.json` (the Settings seed, the account parameters and id, `payAccountBlueprintHash`, `validatorCommit`, the tUSD unit and the treasury record) and the values in `frontend/.env.example`.

## Pointing the web app at a deployment

The web app reads its deployment from `frontend/.env.local`, which `just frontend` creates from [`frontend/.env.example`](../frontend/.env.example) on its first run. The example points at the preprod deployment above. To use your own, copy these values from your `off-chain/adelanto.json`:

| Variable | From |
|---|---|
| `ADELANTO_SETTINGS_SEED_TX` | `settings.seedUtxo.txHash` |
| `ADELANTO_SETTINGS_SEED_INDEX` | `settings.seedUtxo.outputIndex` |
| `ADELANTO_SETTINGS_AUTH_KEY_HASH` | `settings.authKeyHash` |
| `ADELANTO_SETTINGS_APPLY_DELAY` | `settings.applyDelay` (milliseconds) |
| `ADELANTO_TUSD_UNIT` | the unit `settings-init` printed (policy id + `74555344`, hex for `tUSD`) |
| `ADELANTO_ACCOUNTS` (optional) | the `accounts` object, to list CLI-opened accounts without registering them in the app |
| `ADELANTO_TREASURIES` (optional) | `{"<name>": <the treasury object>}` |

The provider settings (`KOIOS_TOKEN`, `BLOCKFROST_PROJECT_ID`, `BLOCKFROST_URL`, `KOIOS_URL`) are all optional. With none set, the app uses keyless Koios. With a [Demeter](https://demeter.run) Blockfrost port, set `BLOCKFROST_URL` to the port's endpoint and `BLOCKFROST_PROJECT_ID` to its API key. Every key stays on the server.

## Hosting on Vercel

The hosted app, **https://adelanto-sandy.vercel.app**, is the same frontend running on Vercel. It reads preprod through Koios with no key.

**Store.** Vercel's server instances share no disk, so the account registry, the treasury registry and the advance hand-offs live in Redis: Upstash, added from the Vercel Marketplace, which sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`. `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` work too. Keys are prefixed `{adelanto}:`. Locally, the same records stay in a JSON file in `frontend/.data/`.

**Environment.** In the Vercel project, set the deployment variables from the table above (`CARDANO_NETWORK`, `ADELANTO_SETTINGS_*`, `ADELANTO_TUSD_UNIT`, plus optionally `ADELANTO_ACCOUNTS` and `ADELANTO_TREASURIES`), the store variables and, for `/try`, `ADELANTO_FAUCET_MNEMONIC` and `ADELANTO_FAUCET_DAILY_CAP` (see [below](#the-demo-wallet)). Mark the mnemonic as sensitive.

**Building prebuilt.** Vercel cannot run Aiken, and the frontend needs the blueprint and the off-chain package built first. The app is therefore built locally and uploaded prebuilt. Build from a **clean clone**, so a local `frontend/.env.local`, which may hold a provider key or the demo mnemonic, never ships:

```bash
git clone https://github.com/Manuel-dev01/adelanto.git adelanto-deploy
cd adelanto-deploy
just build
cd frontend && vercel link && cd ..   # once per clone: links frontend/ to the Vercel project
cp -r frontend/.vercel .vercel
```

Then edit `.vercel/project.json` at the repository root so its `settings` include `"rootDirectory": "frontend"` and `"nodeVersion": "22.x"`, and from the repository root run:

```bash
vercel build --prod
vercel deploy --prebuilt --prod
```

If the upload drops (WSL networking can cut long uploads), run `vercel deploy --prebuilt --prod` again until it completes. In WSL, Node may also need `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=2000` to reach hosts where IPv6 is unreachable.

## The demo wallet

The `/try` page and the `/api/demo/*` routes use a test wallet held by the server ([`frontend/src/lib/server/demo.ts`](../frontend/src/lib/server/demo.ts)). It plays the employer and the lender, so a visitor needs only one wallet.

- **Mnemonic:** `ADELANTO_FAUCET_MNEMONIC`, space-separated words, read on the server only. It is never sent to the browser, never logged and never quoted in an error. Use a wallet made for this purpose alone. When the variable is empty, every demo route answers 404, the buttons are hidden and the app behaves as it does without the demo.
- **Daily cap:** `ADELANTO_FAUCET_DAILY_CAP` sets how many of each demo action (test money, pay stream, advance) the wallet gives across everyone in 24 hours. The default is 40. Each wallet (for test money) or Pay Account (for a stream or an advance) gets each action once per 24 hours.
- **What each action spends:**
  - "Get test money" sends 1,000 tUSD with 20 tADA, plus a separate 5 tADA coin that the visitor's wallet can set aside as collateral.
  - "Start a demo pay stream" locks 300 tUSD over 30 minutes, which the demo wallet can recover 14 days after the end.
  - "Ask the demo lender" funds requests of up to 300 tUSD. Repayments of demo advances come back to the demo wallet.
- **Funding it.** The demo wallet needs tADA and the app's tUSD (`ADELANTO_TUSD_UNIT`), spread over **many separate UTxOs**. Each demo transaction keeps its inputs out of coin selection until it lands (10 minutes, or an hour for an offer waiting for approval), and one transaction is built at a time. With a single large UTxO, back-to-back requests would have nothing to spend. The hosted wallet was funded with 40 UTxOs of 30 tADA and 1,500 tUSD each. tUSD can be minted only by the Settings admin's key (`mint-tusd` sends it to the employer or the lender wallet), so move it from there to the demo wallet with any wallet that can send multiple outputs. No CLI command splits it for you. When the wallet runs dry, the demo routes answer "The demo wallet has run out of test money for now", and you top it up the same way.
- **Locally:** set `ADELANTO_FAUCET_MNEMONIC` in `frontend/.env.local` to a funded test wallet and run `just frontend`. `/try` then works the same as on the hosted app.
