# Employer treasury: payroll funds that can only become pay streams

> Status: Draft · Contracts: library `smart_wallet` and three of its delegated withdrawal scripts (no Adelanto validator) · Off-chain: `off-chain/src/adelanto/treasury.ts` · This document defines *what* the treasury does. It builds on [`adelanto.md`](adelanto.md) and changes nothing in it. It follows the layout of the contracts-library smart wallet spec (`docs/smart-wallet/spec.md`).

## 1. Summary

In [`adelanto.md`](adelanto.md) §4.2 an employer locks each stream from a key wallet. The **treasury** holds the employer's payroll funds (tUSD, plus ada for fees) in a contracts-library **smart wallet** whose delegated spender scripts let money leave **only into pay streams**: vesting outputs at the library's linear-vesting address, carrying a stream datum whose beneficiary is a script (a Pay Account) and whose locker is the employer's key. A payroll operator, an M-of-N member read from the wallet's own Settings instance, funds a stream in **one transaction**: the wallet's `Spend` plus the library vesting `lock` to the worker's Pay Account.

A stream funded this way is the same output a key wallet's `lockParts` makes (same address, value and datum), so `pay_account` and every existing flow (claims, advances, collateral, employer recovery) work unchanged. No new validator is written: the treasury is configuration of library scripts.

### Design choices

| Decision | Choice | Rationale |
|---|---|---|
| Wallet | **Library `smart_wallet`, unmodified** (Use), v0.2.0 like the rest | NFT identity, M-of-N floor and delegated withdraw-0 restrictions come from library code. |
| Where money may go | **`full_recipient_allow_list`** with one address: the vesting script address (no stake credential) | Streams sit at exactly that address. A full-address list is stricter than `payment_staking_allow_list`, which with no staking entry would also allow the vesting script under any stake credential. |
| What a payment must carry | **`recipient_datum_check`** on the vesting credential | An allow-list alone accepts a vesting output with no datum (locked for good) or a stream the operator locks for itself. The check requires an inline `VestingDatum` with a script beneficiary and the employer's key as locker. |
| Who pays the fee | **The treasury**, capped by **`fee_cap`** | The allow-list checks every output that is not the wallet's, change included, so the funding transaction has no change output. The fee then comes out of the wallet's ada, and `fee_cap` bounds it. |
| Spending limit | **None** | The library's limits (`lovelace_spending_limit`, `lovelace_spending_period_limit`) count lovelace only. tUSD can leave in any amount under them, so they would cap fees and stream ada, not payroll. See §7. |
| Members | **Library `settings` (reference, untyped)** holding `WalletConfig` | The wallet reads members from a Settings UTxO by its NFT (library spec §3). The typed variant Adelanto uses for its parameters accepts only one-field values, and `WalletConfig` has two. |
| Deposits | **Open** (no depositor scripts) | Anyone may add funds. Junk assets cannot leave except into a stream (§6). |

## 2. Roles

- **Employer (admin)**: the wallet's `admin` (a key, a validator parameter of the wallet). Creates the wallet, may reconfigure it (`UpdatePermissions`) and close it (`Close`). Its key is also the `locker` of every treasury-funded stream, and the admin of the members' Settings.
- **Payroll operator (member)**: a key in the members' Settings. At least `threshold` members sign every `Spend`. In the demo the employer is the only member (1-of-1).
- **Depositor**: anyone. Usually the employer, adding tUSD and ada.
- **Worker, lender**: as in [`adelanto.md`](adelanto.md) §2. They never interact with the treasury.

## 3. State model

### 3.1 Members' Settings

A library `settings` instance (the reference, untyped validator), parameters `seed_utxo`, `propose_auth = apply_auth = VerificationKey(employer)`, `apply_delay`, token name `"settings"`. Its `current` value is the library `WalletConfig { members: List<VerificationKeyHash>, threshold: Int }` with `0 < threshold <= |distinct members|`. Changing members goes through the library's propose-then-apply flow.

### 3.2 Wallet

The library `smart_wallet` validator applied to:

| Parameter | Value |
|---|---|
| `seed_utxo` | An employer UTxO, spent at creation (one wallet per script hash). |
| `settings_policy`, `settings_token_name` | The members' Settings NFT. |
| `wallet_token_name` | `"treasury"` (`7472656173757279`). |
| `admin` | `VerificationKey(employer)`. |

Write `wallet` for the applied script's hash. The wallet is the one UTxO at `Script(wallet)` (no stake credential) holding the NFT `(wallet, "treasury")`, with the inline datum

```
WalletDatum { spenders: [(h_recipients, 0), (h_datum, 0), (h_fee, 0)], depositors: [] }
```

All three spender scripts are stateless (`data = 0`). The UTxO holds tUSD, ada and the NFT.

### 3.3 Spender scripts

Each is a library reference validator, parameterized by `wallet = Script(wallet)` and `wallet_token_name = "treasury"` (so an instance serves exactly one wallet), plus:

| Script | Extra parameter | Rule on every `Spend` |
|---|---|---|
| `full_recipient_allow_list` | `allowed = [vesting address]` (`Script(vesting_hash)`, no stake credential) | Every output whose payment credential is not `Script(wallet)` is at exactly that address. No proposal, treasury donation or deposit-taking certificate in the transaction. |
| `recipient_datum_check` | one rule: credential `Script(vesting_hash)`, check below | Every output paying `Script(vesting_hash)` has an inline datum satisfying the check. |
| `fee_cap` | `max_fee` (default 3 ada) | The transaction fee is at most `max_fee`. |

The datum check, in the library's `DataCheck` terms, is the shape of the library `VestingDatum`:

```
Constr 0 [
  beneficiary:   Constr 1 [BytesOfLength 28]          -- Script(hash): a Pay Account
  locker:        Equals (Constr 0 [employer])          -- VerificationKey(employer)
  vesting:       Anything
  start_time:    Anything
  end_time:      Anything
  recovery_time: Anything
]
```

### 3.4 Off-chain record

The CLI keeps `TreasuryDeployment { settings, seedUtxo, employerKeyHash, maxFee }` under `treasury` in `adelanto.json` (optional, so older files still load). The web app's Treasury page registers the same record in its server-side store after creating a treasury (`/api/treasuries`, which derives the wallet hash and address itself), and can list others from `ADELANTO_TREASURIES`. Every script, address and hash above derives from it.

## 4. Action set (transaction shapes)

### 4.1 Create the treasury (two transactions)

1. **Launch the members' Settings**: library `launchParts`, value `WalletConfig { members: [employer], threshold: 1 }`. Signer: employer.
2. **Mint the wallet**: library `walletMintParts`.

| | |
|---|---|
| Inputs | `seed_utxo`, plus the employer's funding. |
| Mint | `+1 (wallet, "treasury")`, redeemer `Mint { out_ix }`. |
| Certificates | `RegisterCredential` for each of the three spender scripts, each with its `Publish` redeemer (the script validates its initial `data = 0`). Deposits paid by the employer. |
| Outputs | The wallet UTxO: 1.5 ada + NFT, the datum of §3.2. |
| Signers | Employer (admin). |

### 4.2 Deposit

Library `walletDepositParts`: the wallet UTxO is spent with `Deposit { out_ix }` and continued with the same datum and a value at least the input's (tUSD and ada added). No depositor script runs. Anyone may deposit; the depositor pays the fee.

### 4.3 Fund a stream

The library `walletSpendParts` (its own payout output left out) plus the library vesting `lockParts`, exactly as [`adelanto.md`](adelanto.md) §4.2 uses it.

| | |
|---|---|
| Inputs | The wallet UTxO (redeemer `Spend`). Nothing else. |
| Reference inputs | The members' Settings UTxO. |
| Withdrawals | `0` from each of the three spender scripts. |
| Outputs | The stream: at the vesting address, `2 ada + total tUSD`, inline `VestingDatum { beneficiary: Script(account), locker: VerificationKey(employer), vesting: [(tUSD, total)], start_time, end_time, recovery_time }`. The wallet continuation: same address and datum, the NFT, the rest of the tUSD, and the ada less the stream's 2 ada and the fee. |
| Fee | Paid from the wallet's ada (no change output exists to pay it from). |
| Collateral | A pure-ada UTxO of the operator. The collateral return is not a transaction output, so the recipient checks never see it. |
| Signers | `threshold` members (the operator). |
| Validity | None needed: no script here reads time. |

The off-chain builder balances this transaction exactly: it builds once with fee 0 to learn the minimum fee, then with that fee, and never selects the operator's UTxOs (`canSelect: () => false`).

### 4.4 Recovery and claims (no treasury code runs)

Claims and advances are [`adelanto.md`](adelanto.md) §4.3 and §4.4. After `recovery_time`, the employer recovers unclaimed pay from a stream with its key, as for any stream (library vesting `Cancel`); the recovered funds go to the employer's wallet, not back to the treasury (deposit them again if wanted).

### 4.5 Reconfigure and close

Library `walletUpdatePermissionsParts` and `walletCloseParts`, admin only. Not wrapped by the Adelanto client, CLI or web app in this version.

## 5. Determinism & time

No treasury script reads the clock, so a funding transaction needs no validity range. The stream's schedule is chosen off-chain, as for a key-wallet stream; nothing on-chain checks it (§7).

## 6. Invariants (what the restrictions guarantee)

Under the `Spend` path, with the library wallet's own invariants (library spec §7):

- **T1. tUSD leaves only into vesting outputs.** Every output that is not the wallet continuation is at the vesting address (allow-list), and the fee is lovelace. The library core rejects any other output at the wallet's address.
- **T2. Every such output is a well-formed stream to a script, recoverable by the employer.** Its inline datum is a `VestingDatum` with a script beneficiary and `locker = VerificationKey(employer)` (datum check). So no payout is stranded under a missing or malformed datum, and whatever a stream still holds after `recovery_time` can go back to the employer.
- **T3. Bounded fees.** A spend pays at most `max_fee` (fee cap); value cannot leave through deposits, proposals or donations (allow-list's hidden-outflow guard).
- **T4. M-of-N.** At least `threshold` of the members in the members' Settings sign every spend.
- **T5. Unchanged streams.** A treasury-funded stream is the output `lockParts` makes for a key-wallet employer with the same schedule: `pay_account` cannot tell them apart, and its collateral rule (locker is not the owner's key) counts it.
- **T6. Restrictions stay.** A `Spend` keeps the spender set and the depositors map (library I4, I5, I9); only the admin's `UpdatePermissions` changes them.

## 7. Threat model & known assumptions (what they don't guarantee)

- **The admin can take everything.** `Close` (and an `UpdatePermissions` that drops the restrictions) is admin-only and unrestricted (library spec §5.5). The restrictions bind the operators, not the employer. With the employer as the only member, as in the demo, they guard against mistakes, not against the employer.
- **Any Pay Account, any schedule.** The datum check pins the locker, not the beneficiary: a member can stream treasury pay to any script, including a Pay Account they own, with any schedule and amount (for example fully vested at once). The vesting bundle is not checked either (an empty or mismatched bundle; the vesting contract itself does not compare the datum's totals with the value, vesting spec I7). The employer can recover such a stream only after its `recovery_time`, which the member also chooses. Pinning beneficiaries means listing Pay Account hashes (`OneOf`) in a new `recipient_datum_check` instance, swapped in by `UpdatePermissions` for each new worker; this version does not.
- **No spending limit on tUSD.** The library spending limits count lovelace only (library spec §8, "Spending limits cap lovelace only"), so none fits payroll in tUSD. A per-period cap on tUSD would need a new delegated script; none is used.
- **Ada for fees and stream deposits.** Each funding spends 2 ada (the stream's min-UTxO, which belongs to the stream and is released with claims or recovery) plus the fee, from the treasury's ada. The treasury must keep at least 2 ada; deposit ada along with tUSD.
- **Open deposits.** Anyone can deposit, including junk tokens, and every deposit spends the wallet UTxO, so it can invalidate a concurrent funding transaction (library usage, "Deposit"). Junk can only leave into a stream.
- **Members' Settings are trusted.** Whoever controls the members' Settings (the employer key) controls who may spend; a malformed `current` halts spending (library spec §8).
- **One spend at a time.** The wallet is one UTxO, so funding transactions are sequential.
- **Fee cap headroom.** A cap below the real fee blocks every spend until the admin swaps the `fee_cap` instance. Three delegated scripts and the wallet script are attached to each spend (about 12 KB), so fees are around 1 ada; the default cap is 3 ada.
- **No batching with deposits-taking actions.** The allow-list rejects a spend that also registers a credential or carries a proposal or donation, even if another input pays for it.

## 8. Tests

- Unit (`off-chain/src/adelanto/treasury.test.ts`): script derivation, the datum check against streams (accepts the employer's stream to a script, refuses another locker or a key beneficiary), exact balancing, the shape of the funding transaction (its stream output is `streamParts`'), the fee search, the members' Settings decoder.
- Devnet (`off-chain/src/adelanto/treasury.integration.test.ts`, run by `just test`): create the treasury, deposit tUSD, fund a stream to a Pay Account (comparing its output with a key-wallet stream's), refuse a spend to the employer's key address and a stream with another locker (both fail script evaluation), then claim from the treasury-funded stream.

## Implementation

- Off-chain: `off-chain/src/adelanto/treasury.ts` (parts builders and the `Treasury` client), CLI commands `treasury-init`, `treasury-deposit`, `treasury-status` and `stream --from-treasury` in `off-chain/src/cli.ts`.
- Web app: `frontend/src/components/treasury.tsx` (page `/treasury`: create in two transactions, deposit, fund a stream), registry in `frontend/src/lib/server/treasuries.ts` and `frontend/src/app/api/treasuries/route.ts`.
- Library: `@contracts-library/meshjs` 0.2.0 (`smartWalletScript`, `walletMintParts`, `walletDepositParts`, `walletSpendParts`, `fullRecipientAllowListScript`, `recipientDatumCheckScript`, `feeCapScript`, `settingsScript`, `launchParts`, `lockParts`); the validators ship precompiled in the npm package.
