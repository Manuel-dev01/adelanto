# Command line reference

The CLI ([`off-chain/src/cli.ts`](../off-chain/src/cli.ts)) runs the same protocol as the web app, with one wallet per role. Run every command from the repository root as `just -f off-chain/Justfile <recipe>`. Each recipe installs the off-chain dependencies on first use and then runs `npx tsx src/cli.ts …` in `off-chain/` ([`off-chain/Justfile`](../off-chain/Justfile)).

## Setup

- **Wallets:** `off-chain/.env.local`, copied from [`off-chain/.env.example`](../off-chain/.env.example). Set `MNEMONIC` (admin: Settings and tUSD), `EMPLOYER_MNEMONIC` (it falls back to `MNEMONIC`), `WORKER_MNEMONIC` and `LENDER_MNEMONIC`. Use throwaway test wallets only.
- **Chain:** when the root `.env` has `INDEXER_URL` set (by `just -f devnet/Justfile dev`), commands use the local devnet and top up every wallet they use from its faucet. Otherwise they use Koios for `CARDANO_NETWORK` (preprod by default, no key needed), or Blockfrost when `BLOCKFROST_PROJECT_ID` is set (with `BLOCKFROST_URL` for a compatible host such as a Demeter port). `KOIOS_TOKEN` raises Koios's rate limits.
- **State:** `settings-init` writes `off-chain/adelanto.json` (git-ignored, one per network). Later commands read the Settings deployment, the accounts by name and the treasury from it.
- **Blueprint:** run `just build` first. Without `pay_account` in the blueprint, commands stop and say so.

## Commands

| Recipe | Arguments (defaults) | Who signs | What it does |
|---|---|---|---|
| `status` | | | Settings, any pending change, and each account's lien and streams |
| `settings-init` | `max_advance_bps` (5000), `fee_bps` (200), `delay` in ms (0) | admin | Launches the library Settings instance with the stream asset set to the admin's tUSD, then writes `adelanto.json` |
| `mint-tusd` | `amount`, `to` (`employer`, or `lender`) | admin | Mints test tUSD to the employer or the lender |
| `open-account` | `name` (`worker`) | worker | Opens a Pay Account and saves its parameters under `name` |
| `stream` | `amount`, `minutes`, `name` (`worker`) | employer | Streams `amount` tUSD over `minutes` with the library's `lock`. The employer can recover what is left one day after the end |
| `claim` | `name` (`worker`), `as` (empty, or `lender`) | worker, or the lender with `lender` | Withdraws what has vested. While a lien is open, the lender is repaid first. Spends at most 8 streams and says what waits for the next claim |
| `quote` | `name` (`worker`) | | How much the account can borrow now, and its collateral |
| `advance` | `amount`, `name` (`worker`) | lender and worker | The lender pays `amount` to the worker, and the account records the debt (principal plus fee) |
| `offer` | `id`, `app` (`http://localhost:3000`) | lender | Funds an advance a worker requested in the web app at `app`: builds and signs it as the lender, then posts the signed offer for the worker to approve |
| `keeper` | flags, see below | lender | Claims as the lender before streams reach their recovery time |
| `treasury-init` | `max_fee_ada` (3), `delay` in ms (0) | employer | Creates the employer treasury: the members' Settings (the employer, 1 of 1), then the smart wallet |
| `treasury-deposit` | `amount`, `ada` (20) | employer | Deposits tUSD and ada (for stream deposits and fees) into the treasury |
| `treasury-stream` | `amount`, `minutes`, `name` (`worker`) | employer as operator | Funds a stream from the treasury in one transaction. The treasury pays the fee |
| `treasury-status` | | | The treasury's holdings, members and restrictions |

**Keeper flags** (`just -f off-chain/Justfile keeper [flags]`):

| Flag | Default | Meaning |
|---|---|---|
| `--once` | loop | Run one pass and exit |
| `--interval <s>` | 300 | Seconds between passes |
| `--min <tUSD>` | 10 | Claim when at least this much would go to the lender |
| `--margin <hours>` | 24 | Claim anyway once a stream with something to claim is this close to its recovery time |
| `--dry-run` | | Decide and report, but submit nothing |
| `--accounts <name,name,...\|all>` | all | Which accounts from `adelanto.json` to watch |
| `--app <url>` | | Also watch every account in that web app's registry for the same Settings |

The keeper also claims when a claim would clear the debt. It only acts on liens owed to the `LENDER_MNEMONIC` wallet.

## A full run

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

With a local devnet running (`just -f devnet/Justfile dev`), the CLI uses it instead and funds every wallet from its faucet. [walkthrough.md](walkthrough.md#part-2-the-command-line) goes through this run step by step, with what each command prints.
