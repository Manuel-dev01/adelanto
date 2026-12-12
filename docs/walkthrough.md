# Walkthrough: a full lifecycle

This walkthrough takes one Pay Account through its whole life twice:

- in **the hosted web app**, with one Lace wallet and the demo wallet playing the employer and the lender;
- on **the command line**, against a local devnet or preprod, with four wallets.

The protocol behind each step is in [`spec/adelanto.md`](../spec/adelanto.md), and the flows are drawn in [architecture.md](architecture.md#data-flows).

## Contents

- [Part 1: the web app](#part-1-the-web-app)
- [Part 2: the command line](#part-2-the-command-line)
- [Part 3: the two together](#part-3-the-two-together)

## Part 1: the web app

You need a desktop browser with [Lace](https://www.lace.io), about ten minutes, and no command line. Everything runs on preprod with test money that has no value.

Open **https://adelanto-sandy.vercel.app/try**. The page lists the eight steps below and marks each one done as you go.

<img src="img/try.png" width="560" alt="The /try guide, with the steps done so far ticked">

The screenshots on this page come from a real run on preprod on Dec 12, on the demo Pay Account `93812cf7…`:

| Step | Transaction |
|---|---|
| Two pay streams of 500 tUSD each | [`3a655166…`](https://preprod.cardanoscan.io/transaction/3a65516658df79a9fd8674a0af00310d9c9e56e2ecbd9c1aa760a69612141a6f), [`04267d56…`](https://preprod.cardanoscan.io/transaction/04267d562633baaa97bdb0ca76a53e6ec68d1340c7a8ed9af02cfb33f0ba1eec) |
| An advance of 100 tUSD, with 102 owed | [`ca2e709d…`](https://preprod.cardanoscan.io/transaction/ca2e709d04604be994902a63bffaddd13d59c03b526319c46b3f5cde60460078) |
| The withdrawal that repaid it: 102 tUSD to the lender, 783 to the worker | [`22a7d4b8…`](https://preprod.cardanoscan.io/transaction/22a7d4b8ebacc76ab960c0b7632e25bfa22911fbc3200279eefb7658f1aed7ff) |

The withdrawal sheet in step 8 previewed 767 tUSD for the worker. The transaction paid 783, because the amount is worked out again from the chain's latest block when you confirm, and more pay had vested by then.

### 1. Install Lace and switch it to Preprod

Create a new wallet in Lace. Then open Settings, then Network, and choose **Preprod**. The app refuses a wallet on another network.

### 2. Connect and get test money

Press **Connect Lace**, then **Get test money**. Lace asks you to sign a message. It moves no funds, and the server uses it to check that the request comes from your wallet. Within a minute the demo wallet sends **1,000 tUSD and 25 tADA**: one coin with 1,000 tUSD and 20 tADA, and a separate 5 tADA coin. You can do this once a day per wallet.

### 3. Set collateral in Lace

Transactions that run scripts need about 5 tADA set aside as collateral; it stays yours. The first time the app asks for it, Lace shows a collateral prompt: approve it. If no single coin fits, Lace offers a small transaction to set the amount aside ([Lace 1.5 release notes](https://www.lace.io/blog/lace-1-5-release)). Other wallets, such as Eternl, have a Collateral option in their settings.

### 4. Open a Pay Account

On the **Worker** page, name the account and press **Open Pay Account**. Lace asks for two signatures: the transaction, which mints the account's NFT and registers its stake credential, and a message that lists the account in the app. When it lands, the page shows the empty account.

### 5. Start a demo pay stream and watch pay arrive

On your Pay Account, press **Start a demo pay stream**. Acting as your employer, the demo wallet streams **300 tUSD over 30 minutes** using the library's linear vesting contract, with your Pay Account as the beneficiary. Your earnings count up every second.

<img src="img/worker.png" width="720" alt="The Worker page: earnings counting up live, the amount available to withdraw and how much can be borrowed">

### 6. Withdraw

Press **Withdraw**. The dialog shows what is available, and Lace shows the transaction. With no advance open, everything goes to you, and you pay only the network fee (about 0.6–0.7 tADA on preprod).

### 7. Ask for an advance, have it funded, approve it

Press **Get an advance**. The page shows how much you can ask for: up to 50% of the pay not yet earned, as it will be in 15 minutes, with a 2% fee. Ask for an amount (the demo lender funds up to **300 tUSD**). The review screen shows what you receive, the fee (rounded up to a whole tUSD) and the total you will owe. Tick the box that says your next withdrawals repay this first, press **Request**, and sign the request message. No money moves yet.

<img src="img/advance-review.png" width="360" alt="Review your advance: receive 100 tUSD, fee 2 tUSD, total owed 102 tUSD, and the consent box">

Then press **Ask the demo lender**. The demo wallet builds the advance transaction as a lender would, pays the principal, signs it and posts it as an offer. The server checks the offer against the chain before storing it. Your advance card then shows the terms, **You receive** and **Total you'll owe**, read from the transaction itself. Your browser runs the same check of what the transaction spends.

<img src="img/advance-approve.png" width="460" alt="The funded advance, ready to approve: receive 100 tUSD, owe 102 tUSD">

Press **Approve and receive … tUSD**. Lace signs the same transaction the lender signed, and the money arrives. The account now holds a lien for the principal plus the fee.

### 8. Withdraw again: the lender is paid first

Wait a few minutes for more pay to vest, then press **Withdraw** again. The dialog splits the amount: **To your lender** first, up to what you owe, then **To you**, and **Owed to lender after this**. Both payments are in the same transaction. Once the debt reaches zero, the lien clears and withdrawals are all yours again.

<img src="img/withdraw-split.png" width="560" alt="The Withdraw sheet: of 869 tUSD, 102 to the lender first and 767 to the worker, with 0 owed after">

### The other pages

You can play every role with your own wallets instead of the demo wallet.

- **Employer** streams tUSD from the connected wallet to any Pay Account ID. The employer can recover what is left one day after the stream ends.

  <img src="img/employer.png" width="640" alt="The Employer page: a form to stream 500 tUSD over 2 hours to a Pay Account">

- **Lender** lists open requests with what backs each one. You fund a request with **Fund and sign**, which builds and signs the advance. While you are owed money, the active advance shows what a withdrawal would pay you and the worker, and **Trigger withdrawal** makes one on the worker's behalf.

  | An open request | An active advance |
  |---|---|
  | <img src="img/lender.png" width="400" alt="The Lender page: an open 100 tUSD request backed by 437 tUSD of unearned pay"> | <img src="img/lender-active.png" width="400" alt="The Lender page: an active advance with 102 tUSD owed and a Trigger withdrawal button"> |

- **Treasury** creates an employer treasury, a library smart wallet that can pay only into pay streams. You deposit tUSD and ada into it and fund streams from it in one transaction.

  <img src="img/treasury.png" width="640" alt="The Treasury page: a treasury holding 2,500 tUSD, with deposit and fund-a-stream forms">

On a phone, the roles sit in a bar at the bottom of the screen, and the withdraw dock shows the lender's share before you press Withdraw.

<img src="img/mobile-worker.png" width="260" alt="The Worker page on a phone: earnings, the advance being repaid, and the withdraw dock showing 102 to the lender and the rest to the worker">

## Part 2: the command line

The CLI runs the same lifecycle with four wallets: the admin, the employer, the worker and the lender. A **local devnet** is the quickest way, since it needs no faucet and confirms transactions in seconds. You can also run it on **preprod**, which works the same but needs funded wallets and takes about 20 seconds per transaction.

### 1. Build

```bash
just build
```

The build is done when it prints `✓ Build complete`.

### 2. Wallets

Copy `off-chain/.env.example` to `off-chain/.env.local` and set `MNEMONIC`, `EMPLOYER_MNEMONIC`, `WORKER_MNEMONIC` and `LENDER_MNEMONIC`. Use throwaway test mnemonics only. One way to make them is with Mesh, from `off-chain/` once `just build` has installed its dependencies. Run it once per variable:

```bash
cd off-chain
node -e 'import("@meshsdk/core").then((m) => console.log(m.MeshWallet.brew().join(" ")))'
```

`EMPLOYER_MNEMONIC` can stay empty, in which case the admin's wallet streams pay.

### 3. Pick a chain

**Local devnet.** You need [Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`) on Linux or macOS, or in WSL2 on Windows. In a second terminal, run:

```bash
just -f devnet/Justfile dev
```

This writes `INDEXER_URL`, `INDEXER_PORT` and `YACI_ADMIN_URL` into the root `.env` and keeps the devnet running. From then on, every CLI command uses the devnet and funds each wallet from the faucet the first time that wallet is used. You will see `Funded the worker (addr_test1…) from the devnet faucet.`

**Preprod.** Leave `INDEXER_URL` blank in the root `.env`. Fund the admin, worker and lender addresses with tADA from the [testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). The CLI uses keyless Koios unless you set `KOIOS_TOKEN` or `BLOCKFROST_PROJECT_ID` in `off-chain/.env.local`.

`off-chain/adelanto.json` belongs to one network. If you already have one from another network, move it aside first.

### 4. The lifecycle

Run each command from the repository root. Each one signs with the right role's wallet, submits, waits for the transaction to land and prints its hash.

| Command | What you should see |
|---|---|
| `just -f off-chain/Justfile settings-init` | `Settings launched.` and its `tx:`, then `stream asset: tUSD (…)` and `max advance: 5000 bps, fee: 200 bps; saved to adelanto.json` |
| `just -f off-chain/Justfile mint-tusd 10000` | `Minted 10000 tUSD to the employer.` |
| `just -f off-chain/Justfile open-account` | `Pay Account "worker" opened.` |
| `just -f off-chain/Justfile stream 1000 60` | `Streaming 1000 to "worker" until <time>.` |
| `just -f off-chain/Justfile status` | Settings, then `Account "worker" (<hash>):`, `no lien`, and the stream with how much has vested |
| `just -f off-chain/Justfile claim` | `Claimed <n> tUSD from "worker".`, `to the worker: <n> tUSD`, `no lien` |
| `just -f off-chain/Justfile mint-tusd 5000 lender` | `Minted 5000 tUSD to the lender.` |
| `just -f off-chain/Justfile quote` | `Account "worker" can borrow up to <n> tUSD now.` with the collateral (unvested pay) behind it |
| `just -f off-chain/Justfile advance 200` | `Advanced 200 tUSD to "worker".` and `debt: 204 tUSD, repaid from the next claims` |
| `just -f off-chain/Justfile claim` | `to the lender: <r> tUSD` first, then `to the worker: …`, and `debt left: …` (or `no lien` once it is repaid) |
| `just -f off-chain/Justfile claim worker lender` | The same split, with the lender signing and paying the fee. Possible only while a lien is open |

The amounts depend on how much has vested when you run each command. The `advance` step needs enough unvested pay: at a 50% limit and a 2% fee, an advance of 200 needs about 408 tUSD still to vest, so run it well within the stream's 60 minutes. The preprod run that `docs/deployment.md` [records](deployment.md#the-demo-lifecycle-with-the-cli) went 81 to the worker, then an advance of 200 (debt 204), then 121 to the lender, then a lender-triggered claim of 798: 83 to the lender and 715 to the worker.

### 5. The keeper

As the lender, the keeper claims before any stream reaches its recovery time (one day after it ends):

```bash
just -f off-chain/Justfile keeper --dry-run --once   # what it would do now, without submitting
just -f off-chain/Justfile keeper                    # every 5 minutes until Ctrl-C
```

[cli.md](cli.md#commands) lists its flags (`--min`, `--margin`, `--interval`, `--accounts`, `--app`).

### 6. The employer treasury

```bash
just -f off-chain/Justfile treasury-init          # members' Settings (employer, 1-of-1) + the wallet
just -f off-chain/Justfile treasury-deposit 2000  # 2,000 tUSD and 20 ada (stream deposits, fees)
just -f off-chain/Justfile treasury-stream 500 60 # fund a stream from the treasury, one transaction
just -f off-chain/Justfile treasury-status
```

The stream that `treasury-stream` creates is an ordinary stream to the worker's Pay Account, so `claim`, `quote` and `advance` count it like any other.

### 7. Clean up

On a devnet, stop `just -f devnet/Justfile dev` with Ctrl-C, then clear its keys from the root `.env`:

```bash
just -f devnet/Justfile clean
```

## Part 3: the two together

The CLI can act as the lender for a request made in the web app:

1. Run the web app locally with `just frontend` (http://localhost:3000, against preprod), or use the hosted app.
2. Point the CLI at the app's Settings instance. Its `off-chain/adelanto.json` must name the same Settings as the app. For the app as shipped, that is the preprod deployment, and this writes such a file (move any existing `adelanto.json` aside first):

   ```bash
   cd off-chain
   node -e 'const d = require("../deployments/preprod.json"); require("fs").writeFileSync("adelanto.json", JSON.stringify({ network: d.network, settings: d.settings, accounts: {} }, null, 2))'
   cd ..
   ```

3. As the worker, ask for an advance on the Worker page. Requests are listed newest first at `/api/advances` (for example `curl -s http://localhost:3000/api/advances`). Take the `id` of yours, which has `"status":"requested"`.
4. As the lender, with `LENDER_MNEMONIC` set to a preprod wallet that holds the app's tUSD and some tADA, run:

   ```bash
   just -f off-chain/Justfile offer <request id>                                  # the local app
   just -f off-chain/Justfile offer <request id> https://adelanto-sandy.vercel.app  # the hosted app
   ```

   It prints `Offered <n> tUSD to account <id>…, owed <debt>.` and the transaction hash, signed by the lender and waiting for the worker. The CLI also loads the admin wallet, so `MNEMONIC` must be set, but the admin signs nothing here.
5. Back in the web app, the worker reviews the offer and approves it.

The keeper can watch accounts registered in the app as well: `just -f off-chain/Justfile keeper --app http://localhost:3000`.
