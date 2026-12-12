# Adelanto: streamed pay with on-chain advances

> Status: Draft · Validator: `pay_account` (`on-chain/validators/pay_account.ak`) · This document defines *what* the protocol does. The on-chain and off-chain code are correct insofar as they match it. It follows the layout of the contracts-library specs (`docs/vesting/spec.md`).

## 1. Summary

An employer streams pay to a worker with the contracts-library **linear vesting** contract. The stream's `beneficiary` is not the worker's key but the worker's **Pay Account**, a script credential. The worker can claim whatever has vested at any time. A **lender** can advance part of the pay that has not vested yet. From then on the account carries a **lien**, and every claim pays the lender first until the debt is repaid. The chain enforces the order of payment, not the parties.

Protocol parameters (pause, maximum advance ratio, fee, the stream asset) live in a contracts-library **Settings** instance and change only through its propose-then-apply flow.

### Design choices

| Decision | Choice | Rationale |
|---|---|---|
| Stream contract | **Library linear vesting, unmodified** (Use) | The schedule, the "no clawback before `recovery_time`" guarantee and the double-satisfaction defences come from audited-in-progress library code we do not re-implement. |
| Who may claim a stream | **A script beneficiary** (library authorization model, withdraw-0) | The vesting validator only checks that `Script(pay_account)` ran. `pay_account` decides who may claim and where the money goes. Vesting needs no change to support liens. |
| One script per account | **Multivalidator** with `mint`, `spend`, `withdraw`, `publish` under one hash | One hash is the account NFT policy, the state address, the stake credential that authorizes claims, and the account id used to tag payments. |
| Advance limit | **Library vesting math** (Compose: `vested_quantity`) over streams given as reference inputs | The limit is computed from the same function the vesting validator uses, so the collateral is valued exactly as it will be released. |
| Parameters | **Library Settings** (`settings_typed`), read through its NFT (Compose: `get_settings_datum`) | Governed changes with a delay, and the trust anchor is a validator parameter. |
| Asset of a debt | **Pinned in the lien** at advance time | A later Settings change cannot change what an open debt is measured in, and `Claim` never reads Settings. |

## 2. Roles

- **Worker (owner)**: opens a Pay Account once (a key hash, `owner`), claims, and asks for advances. Receives pay at `owner_address`.
- **Employer (locker)**: creates streams with the library's `lock` action, with `beneficiary = Script(pay_account)`. After a stream's `recovery_time` it can recover what is still unclaimed (a library guarantee, see §7).
- **Lender**: funds an advance in the same transaction that opens the lien, co-signs it, and is repaid from claims. While owed money, the lender may also trigger a claim.
- **Admin**: owns the Settings instance and changes parameters through propose, then apply.

## 3. State model

### 3.1 Parameters of `pay_account`

| Parameter | Type | Meaning |
|---|---|---|
| `owner` | `VerificationKeyHash` | The worker's key. |
| `seed` | `OutputReference` | A UTxO spent when the account is opened. Makes the account (and its hash) unique. |
| `settings_policy`, `settings_token_name` | `PolicyId`, `AssetName` | The Settings NFT. The only way Settings are trusted. |
| `vesting_hash` | `ScriptHash` | The library's linear-vesting validator. |

Write `own` for the hash of the applied script. The **account NFT** is `(own, "account")`. The **account id** is `own`.

### 3.2 Settings value

The Settings `current` value is `ProtocolSettings { params: Params }` (`Constr 0 [Params]`, the shape `settings_typed` requires):

| Field | Type | Meaning |
|---|---|---|
| `paused` | `Bool` | Blocks **new advances only**. |
| `max_advance_bps` | `Int` | Largest debt as a share of the collateral, in basis points (5000 = 50%). |
| `fee_bps` | `Int` | Fee added to the principal to form the debt, in basis points. |
| `stream_policy`, `stream_name` | `ByteArray` | The asset streams and debts are denominated in (`""`, `""` for ada). |

### 3.3 State UTxO

Exactly one UTxO holds the account NFT. It sits at `Script(own)` with no stake credential, holds only ada and the NFT, and carries an inline datum:

```
AccountState { owner_address: Address, lien: Option<Lien> }
Lien { lender_key: VerificationKeyHash, lender_address: Address, debt: Int,
       policy: PolicyId, name: AssetName }
```

`(policy, name)` is the asset the debt is denominated in, copied from Settings when the lien is opened.

### 3.4 Redeemers

| Handler | Redeemer | Action |
|---|---|---|
| `mint` | `Open` | Create the account. |
| `spend` | `Claim` | Spend the state alongside vesting claims. |
| `spend` | `OpenAdvance { principal, lender_key, lender_address }` | Open a lien. |
| `withdraw` | any | Authorize vesting claims (withdraw-0). |
| `publish` | any | Register the stake credential. |

### 3.5 Definitions

- A **stream of this account** is a UTxO whose payment credential is `Script(vesting_hash)` and whose **inline** datum decodes as a library `VestingDatum` with `beneficiary == Script(own)`.
- `qty(o, p, n)` is the quantity of asset `(p, n)` in output `o`.
- A **stream instance** is the pair `(address, datum)` of a spent stream of this account. Spent streams with the same pair form one group `g`; `in_g` is what the group's inputs hold and `out_g` what outputs with exactly that address and datum hold (the library vesting validator puts each spent stream's remainder in such an output, its continuation, vesting spec §5.1).
- **`claimed(p, n)`** = Σ over groups `g` of `max(0, qty(in_g, p, n) − qty(out_g, p, n))`. Each instance is credited at most what it held, so value put into any other output, a new stream or a copy of a stream the claimer can cancel, never offsets a release (R23, R24).
- **`released`** = the same per-group sum over every asset: the value that left this account's streams.
- **`paid(addr, p, n)`** = Σ `qty(o, p, n)` over outputs `o` with `o.address == addr` and `o.datum == InlineDatum(own)`. Only these **tagged** outputs count as payments by this account.
- **`collateral(p, n, now)`** = Σ over reference inputs `r` that are streams of this account, have a well-formed schedule and bundle (`start_time < end_time`, `bundle_well_formed`), and whose `locker != VerificationKey(owner)`, of `min(total − vested_quantity(total, start_time, end_time, now), qty(r, p, n))`, where `total` is the bundle's entry for `(p, n)` (0 if absent).

## 4. Action set (transaction shapes)

### 4.1 Open account

| | |
|---|---|
| Inputs | `seed` (owner's wallet UTxO), plus funding. |
| Mint | `+1 (own, "account")`, redeemer `Open`. |
| Certificates | `RegisterCredential(Script(own))`, witnessed by `publish` (CIP-69; deposit paid by the owner). |
| Outputs | The state UTxO at `Script(own)`: ada + NFT, inline `AccountState { owner_address, lien: None }`. |
| Signers | `owner`. |

### 4.2 Stream (no `pay_account` code runs)

The employer uses the library's `lockParts` with `beneficiary = Script(own)`, `vesting = [(stream_policy, stream_name, total)]`, and `locker` = the employer's credential.

### 4.3 Claim

| | |
|---|---|
| Inputs | The state UTxO (redeemer `Claim`); one or more streams of this account (library redeemer `Claim`). |
| Withdrawals | `0` from `Script(own)` (the authorizer the vesting validator checks). |
| Outputs | State continuation; vesting continuations (library); if there is a lien, a tagged output to `lender_address` with the repayment, and, when the lender is the signer, a tagged output to `owner_address` with the rest. |
| Validity | Finite lower bound (required by the vesting validator). |
| Signers | No lien: `owner`. Lien: `owner` or `lender_key`. |

### 4.4 Open advance

| | |
|---|---|
| Inputs | The state UTxO (redeemer `OpenAdvance`); the lender's funding UTxOs. **No** stream of this account is spent. |
| Reference inputs | The Settings UTxO; the streams used as collateral. |
| Outputs | State continuation with the new lien; a tagged output to `owner_address` with at least `principal`. |
| Validity | Finite lower bound (`now`). |
| Signers | `owner` and `lender_key`. |

## 5. Determinism & time

### 5.1 Time

`now` is the finite lower bound of the validity range, as in the library's vesting (vesting spec §5.2). The real slot is at or after the lower bound, and `vested_quantity` is non-decreasing, so a lower bound in the past values a stream at more than it still has to release: pay that has vested but not been claimed counts as collateral. That is acceptable: `collateral` is capped by what each UTxO really holds, vested-but-unclaimed pay is routed to the lender exactly like unvested pay, and the lender co-signs the advance with the validity range it chose.

### 5.2 Double satisfaction

Every payment `pay_account` requires is counted only from outputs tagged with the account id (`InlineDatum(own)`). Two accounts in one transaction have different ids, so each needs its own outputs. Within one account there is one state UTxO (§6, I4), so the rule runs once per transaction for that account.

### 5.3 Settings

Settings are read only on `OpenAdvance`, from the reference input that holds the NFT `(settings_policy, settings_token_name)` given as parameters (library `get_settings_datum`). `Claim` never reads Settings.

## 6. Invariants

- **I1. Pausing stops new risk but never traps money.** `paused` is read only by `OpenAdvance`. `Claim` does not read Settings at all, so neither a pause nor a missing or malformed Settings UTxO can block a claim.
- **I2. The lender is never paid more than the debt.** The required repayment is `repay = min(max(claimed, 0), debt)`, the new debt is exactly `debt − repay`, and the debt never increases on `Claim`.
- **I3. The worker is never short-changed.** When the lender triggers a claim, `owner_address` receives, in tagged outputs, everything the claim released less the repayment (every asset, not only the lien asset), and the state keeps its ada. When the owner triggers it, the owner builds the transaction and receives the rest as they choose.
- **I4. One lien per account.** The account NFT is minted once (the seed is spent) into the state UTxO, and every spend of the state keeps it in exactly one continuation. `OpenAdvance` requires `lien == None`.
- **I5. No double satisfaction.** Every required payment carries the account-id tag (§5.2). At open, `lender_address != owner_address`, so one output cannot count as both the repayment and the owner's share.
- **I6. Settings are trusted only through the NFT given as a parameter**, never through a datum or redeemer.
- **I7. Time is the validity range's lower bound**, which must be finite for `OpenAdvance`.
- **I8. Composability** (library ARCHITECTURE §1.1). For `Open`, `publish`, `withdraw`, owner-signed claims and `OpenAdvance`, `pay_account` asserts only about its own state UTxO, streams of this account, the Settings reference input, signatures, time, and tagged outputs. It never counts the transaction's inputs or outputs. **Lender-triggered claims are the deliberate exception** (C13, R28): every spent input must be the state, a stream of this account, or at the lender's key. This is the "unless unavoidable" case of §1.1. The account's withdraw-0 is what authorizes `Script(own)`, and one withdraw-0 satisfies every check for that credential in the transaction (library `authorization.is_authorized`, its CAUTION note). When the owner signs, whatever else that authorization approves is the owner's choice; the lender, though, can trigger this withdraw-0 without the owner. Without the restriction, a lender-triggered claim could carry an input of another contract that accepts `Script(own)` as its authorizer, and the account would approve it. The cost: a lender cannot batch a claim with other contracts' actions in one transaction.
- **I9. Collateral is real.** The advance limit counts, per stream, the smaller of what the schedule still has to release and what the UTxO actually holds, so a stream whose datum overstates its value adds nothing extra.
- **I10. The state cannot be redirected.** Every continuation keeps the state address, the NFT, `owner_address`, and holds no other token.

## 7. Threat model & known assumptions

### Defended

- **Claiming around the lien.** A stream of this account can only be claimed when `Script(own)` runs as a withdrawal, and `withdraw` passes only if the state UTxO is spent in the same transaction, where `spend` enforces the routing. (I2, I3)
- **Under-paying the lender, or paying the lender twice with one output.** Tagged-output sums (§5.2). (I2, I5)
- **Inflated collateral.** Datum totals are not checked against value by the vesting contract (vesting spec I7, off-chain only). `collateral` takes the minimum of the schedule's remainder and the real quantity. (I9)
- **Malformed streams as collateral.** A stream with `start_time >= end_time` or a malformed bundle can never be claimed, so it counts as 0.
- **Self-funded collateral.** A stream whose locker is the owner's own key could be recovered by the owner after `recovery_time`, bypassing the lien, so it counts as 0.
- **Hiding a release in another stream.** Under a lien, a claim could release pay and lock it, in the same transaction, into a stream to the account that the claimer can get back: a new stream they lock, or a copy of a decoy stream they spend in the same transaction (one with a malformed bundle nobody can claim, which its locker can cancel at once). `claimed` is measured per stream instance and credits each instance at most what it held, so neither offsets the release. Value added to a copy of a genuine stream stays under that stream's terms. (I2)
- **A lender-triggered claim taking the owner's pay.** When the owner does not sign, every asset released goes to the owner (tagged) except the repayment, the state's ada cannot go down, and the transaction may spend only the state, this account's streams and UTxOs at the lender's key. So the lender cannot keep other assets, drain the state, or use the account's withdraw-0 to authorize some other contract that trusts `Script(own)`. (I3)
- **Claiming during an advance.** `OpenAdvance` rejects a transaction that spends any stream of this account, so the collateral cannot move in the transaction that values it.
- **Retargeting a debt.** The lien pins the debt's asset; a Settings change applies to new advances only.
- **Forged Settings.** Only the parameter NFT is accepted, and the library reader requires it in a reference input holding only that NFT and ada. (I6)
- **Forged or duplicate accounts.** `mint` requires the seed and exactly one NFT; there is no other mint path. (I4)
- **Deregistering the authorizer.** `publish` accepts only `RegisterCredential` (library `accept_registration`), so nobody can deregister the credential and block claims.

### Assumptions / out of scope

- **Employer recovery.** After a stream's `recovery_time`, its locker can recover whatever is still unclaimed, without routing. A lender with an open lien should claim (it may trigger claims itself) before then. The off-chain keeper (`off-chain/src/keeper.ts`) does this for the lender's own liens: it claims when the repayment reaches a minimum, when it clears the debt, or when a stream with something to claim is within a margin of, or past, its `recovery_time`. The beneficiary can still claim after `recovery_time` until the locker recovers, so this is a race the lender should not leave to the end. A permissionless keeper is future work.
- **Locker trust.** Only streams with `locker != VerificationKey(owner)` count, but the owner could still control another locker key or a script locker (a 1-of-1 native script, for example). The lender co-signs every advance and sees the exact reference inputs, so vetting the employer behind each stream is the lender's job, off-chain.
- **New streams to the account.** Anyone can create a new stream with this account as beneficiary. That only locks their own funds; later claims of it are routed like any other. Inside a claim it cannot reduce `claimed` (see above). Off-chain, a vesting UTxO naming the account counts as a stream only if its datum decodes strictly, start < end, its bundle is well formed and lists the stream asset, it holds some of that asset, and it holds at least the required remainder of every listed asset (`countsAsStream` in `off-chain/src/adelanto/parts.ts`). Claims spend only counted streams that release something (`claimableStreams`); others are never spent or shown, so a malformed or under-funded stream is left out of claims rather than making them fail, and cannot absorb the worker's pay. A well-formed stream from a stranger does count. Every stream a claim spends adds to the transaction's execution cost, and that budget is fixed per transaction (17.5M memory units on preprod), so the number of streams one claim can spend is bounded. Claims therefore spend at most `MAX_CLAIM_STREAMS` = 8 counted streams, those releasing the most first (`selectClaimStreams`); the plan reports the rest as `waiting`, and the next claim takes them. Extra well-formed streams from a stranger can only delay their own pay to later claims, not block the worker's or the lender's. The validator accepts a claim over any subset of the account's streams (`claimed` is measured over the spent stream inputs only, §3.5). Measured on the devnet with 1-tUSD single-asset streams and an open lien: a lender-triggered claim costs about 1M memory units per stream (16 streams fit under the devnet's 16.5M), an owner claim less (23 fit); at 8 streams a lender claim uses 7.0M and an owner claim 3.5M, under half the limit, which leaves room for heavier streams (`caps the streams one claim spends` in `adelanto.integration.test.ts`).
- **No direct repayment.** The debt falls only through claims. If the employer recovers the streams, the lien stays. The owner can still repay by locking their own funds in a fully vested stream to the account and claiming it.
- **Min-ada of a repayment.** A claim that repays (`repay > 0`) needs a tagged output to `lender_address`, and that output needs the ledger's minimum ada. Whoever builds the claim funds it, and the ada goes to the lender with the repayment: for an owner-signed claim the worker pays it (1.31 ada in the preprod demo withdrawals `7710125c…` and `7dcf3859…`), for a lender-triggered claim the lender does. The validator requires only the lien asset in that output, so a builder may put in no more ada than the minimum.
- **One state UTxO, two claimers.** Under a lien the owner and the lender (or its keeper) can both build claims, and both spend the one state UTxO. If two are submitted at once, one is included and the other fails with an already-spent input; the loser rebuilds against the new state. Nothing is lost, but a keeper that claims often can make the worker's withdrawal fail and need a retry.
- **Value.** With ada as the stream asset, the debt is in ada and its value moves. The demo uses a clearly labelled test stablecoin.
- **Accounts are permanent.** There is no close or burn in this version: closing could strand streams that name the account.
- **Offers the worker co-signs.** The lender builds the advance transaction and the worker adds a signature. Before Approve, the worker's page, and the app's server when the offer is posted, run `checkOfferSpends` (`off-chain/src/adelanto/offer.ts`) against the chain: it refuses any certificate, withdrawal, mint or burn, vote or proposal, any input or collateral at the owner's key, any script input other than this account's state, any key input whose key has not already signed, and a state continuation with less ada than the state input. So an offer cannot also spend the worker's own coins or deregister their stake key under cover of the advance; the worker's wallet summary is a second check. `OpenAdvance` keeps the state's ada (raised only to the ledger minimum the lien's datum needs, paid by the lender).
- **Settings ranges.** `fee_bps >= 0` and `max_advance_bps <= 10000` are not range-checked on chain. The Settings admin is trusted to keep them in range (P9 holds within it), and the owner and lender both co-sign the debt each advance records.
- **Pay-advance regulation** differs by country and is out of scope.

## 8. Completeness (must accept)

Throughout, `S` is the spent state UTxO with datum `st`, `S'` the unique output holding the NFT with datum `st'`, and `now` the validity range's lower bound.

### 8.1 `mint` / `Open`

- **C1.** `seed` is spent.
- **C2.** The mint under `own` is exactly `{ "account": 1 }`.
- **C3.** An output at `Script(own)` (no stake credential) holds only ada and the NFT, with inline datum `AccountState { owner_address, lien: None }`.
- **C4.** `owner` signs.

### 8.2 `publish`

- **C5.** The certificate is `RegisterCredential`.

### 8.3 `withdraw`

- **C6.** Some input holds the NFT `(own, "account")`.

### 8.4 `spend` / `Claim`, common part

- **C7.** `S` holds the NFT and has an inline `AccountState`.
- **C8.** `S'` exists, sits at `S`'s address, holds the same non-ada value as `S`, has an inline `AccountState` with `st'.owner_address == st.owner_address`.

### 8.5 `spend` / `Claim`, no lien

- **C9.** `st.lien == None`, `st'.lien == None`, and `owner` signs.

### 8.6 `spend` / `Claim`, with lien `L`

Let `c = max(claimed(L.policy, L.name), 0)` and `repay = min(c, L.debt)`.

- **C10.** `owner` or `L.lender_key` signs.
- **C11.** `paid(L.lender_address, L.policy, L.name) >= repay`.
- **C12.** `st'.lien == None` if `L.debt − repay == 0`, else `Some(L with debt = L.debt − repay)`.
- **C13.** If `owner` does not sign: for every asset `(p, n, q)` in `released`, `paid(st.owner_address, p, n) >= q − repay` for the lien asset and `>= q` for any other; the state continuation holds at least the ada of the state input; and every spent input is the state, a stream of this account, or at the payment credential `VerificationKey(L.lender_key)`.
- **C23.** The transaction may also create new streams of this account; they hold no spent stream's instance, so they do not change `c`.
- **C24.** A lender-triggered claim may release assets other than the lien asset, as long as the owner receives them (C13).
- **C25.** The state continuation may carry a reference script. A lender-triggered claim can attach one only by funding its extra ada itself (C13 keeps the state's ada from going down); the owner drops it and takes that ada back on their next claim, at the cost of one reference-script fee (`c25_lender_claim_may_attach_a_reference_script_to_the_state`, `c25_owner_claim_drops_a_reference_script_from_the_state`).
- **C26.** Under a lien, a `Cancel` of a stream of this account by its locker in the same transaction as a claim repays like a claim: what leaves the stream counts in `c` (`c26_owner_cancel_under_a_lien_repays_like_a_claim`).

### 8.7 `spend` / `OpenAdvance { principal, lender_key, lender_address }`

With `P` the Settings params and `debt = principal + ceil(principal × P.fee_bps / 10000)`:

- **C14.** C7 and C8 hold, and `st.lien == None`.
- **C15.** `owner` and `lender_key` sign.
- **C16.** The Settings reference input decodes, and `P.paused == False`.
- **C17.** `principal > 0` and `lender_address != st.owner_address`.
- **C18.** `now` is finite.
- **C19.** No spent input is a stream of this account.
- **C20.** `paid(st.owner_address, P.stream_policy, P.stream_name) >= principal`.
- **C21.** `debt × 10000 <= P.max_advance_bps × collateral(P.stream_policy, P.stream_name, now)`.
- **C22.** `st'.lien == Some(Lien { lender_key, lender_address, debt, policy: P.stream_policy, name: P.stream_name })`.

## 9. Soundness (must reject)

Each item is an adversarial test in `on-chain/validators/pay_account.test.ak` (R1–R8), `on-chain/validators/advance.test.ak` (R9–R23) or `on-chain/validators/escape.test.ak` (R24–R29). The lien-claim controls in `advance.test.ak` run the library vesting validator and the withdraw-0 against the same transaction as `spend`, so a rejection is the account script's, not a broken fixture's. On devnet, `off-chain/src/adelanto/attack.integration.test.ts` submits two hand-built bypass claims (R12-style: a forged state without the lien; R13-style: a lender claim that drops the owner's share) and checks that the node itself rejects them with a script failure, while the honest claim built the same way is accepted.

- **R1.** `Open` without spending `seed`. (¬C1)
- **R2.** `Open` minting 2, minting a second asset name, or burning. (¬C2)
- **R3.** `Open` with the NFT sent elsewhere, with a lien already set, or with an extra token in the state. (¬C3)
- **R4.** `Open` without the owner's signature. (¬C4)
- **R5.** A `publish` of anything but `RegisterCredential`, e.g. a deregistration. (¬C5)
- **R6.** A `withdraw` with the state UTxO not spent. (¬C6)
- **R7.** `Claim` with the state continuation missing, moved to another address, changing `owner_address`, or picking up a token. (¬C8)
- **R8.** `Claim` without a lien and without the owner's signature, or with a lien added. (¬C9)
- **R9.** `Claim` with a lien signed by neither owner nor lender. (¬C10)
- **R10.** The lender paid `repay − 1`, or paid in an untagged output, or in an output tagged with another account's id, or to the lender's payment key with another stake credential (`r10_repayment_to_lender_key_with_foreign_stake`). (¬C11)
- **R11.** Two accounts' repayments satisfied by one output. (¬C11, I5)
- **R12.** The debt reduced by more than `repay`, increased, or the lien cleared while debt remains. (¬C12)
- **R13.** Lender-triggered claim that pays the owner less than `c − repay`, or pays it to the owner's payment key with another stake credential (`r13_owner_share_to_owner_key_with_foreign_stake`). (¬C13)
- **R14.** `OpenAdvance` while a lien is open. (¬C14)
- **R15.** `OpenAdvance` without the owner's or without the lender's signature. (¬C15)
- **R16.** `OpenAdvance` while paused, without the Settings reference input, or with a look-alike Settings UTxO under another policy. (¬C16)
- **R17.** `OpenAdvance` with `principal <= 0`, or with `lender_address == owner_address`. (¬C17)
- **R18.** `OpenAdvance` with an unbounded validity range. (¬C18)
- **R19.** `OpenAdvance` that also spends a stream of this account. (¬C19)
- **R20.** `OpenAdvance` paying the owner `principal − 1`, or paying the principal to the owner's payment key with another stake credential (`r20_principal_to_owner_key_with_foreign_stake`). (¬C20)
- **R21.** `OpenAdvance` with debt one unit above the limit; with collateral from an under-funded stream, a malformed stream, a stream whose locker is the owner, or a stream for another beneficiary. (¬C21, I9)
- **R22.** `OpenAdvance` recording a lien with a different debt, lender, or asset. (¬C22)
- **R23.** `Claim` with a lien that locks what it releases into a new stream to this account (one the owner locks) and repays nothing. (¬C11, I2)
- **R24.** `Claim` with a lien that also cancels a decoy stream of the account and puts what it releases into an output with the decoy's datum, so `claimed` would read 0; also with the decoy pre-funded and grown. (¬C11, I2)
- **R25.** The same decoy trick in a lender-triggered claim, keeping the owner's share. (¬C13, I3)
- **R26.** A lender-triggered claim that pays itself an asset other than the lien asset. (¬C13, I3)
- **R27.** A lender-triggered claim that lowers the ada in the state UTxO. (¬C13)
- **R28.** A lender-triggered claim that also spends an input of another contract. (¬C13)
- **R29.** Under a lien, the owner cancels a stream they lock by script and repays nothing (`r29_owner_cancel_of_a_script_locked_stream_still_repays`). The vesting `Cancel` and the withdraw-0 both accept that transaction (`r29_only_the_state_rule_stops_a_cancel_that_repays_nothing`), so the state rule is what stops it. (¬C11, C26)

### Properties (fuzzed)

- **P1.** For any `claimed` and `debt >= 0`: `0 <= repay <= debt`, `repay <= max(claimed, 0)`, and the new debt is `debt − repay >= 0`. (I2)
- **P2.** The owner's share `max(claimed, 0) − repay` is never negative. (I3)
- **P3.** `collateral` is non-increasing in `now`, and never exceeds the locked quantity. (I9)
- **P4.** The debt from `principal` and `fee_bps >= 0` is at least `principal`, and rounding is up (the lender is never short of the fee).

On whole generated transactions (`on-chain/validators/properties.test.ak`; `just -f on-chain/Justfile pbt` runs them at 1,000 samples):

- **P5.** A routed claim is accepted by the vesting validator, the withdraw-0 and `spend`, whether the owner or the lender triggers it (`p5_routed_claim_is_accepted`).
- **P6.** A repayment one unit short is rejected (`p6_repayment_short_by_one_is_rejected`).
- **P7.** A lender-triggered claim paying the owner one unit short is rejected (`p7_lender_claim_short_of_owner_share_by_one_is_rejected`).
- **P8.** An advance exactly at the limit is accepted and one unit over is rejected, with the limit from an independent closed form (`p8_advance_at_the_limit_is_accepted`, `p8_advance_one_over_the_limit_is_rejected`).
- **P9.** With Settings in range, any debt within the limit lies between the principal and the collateral (`p9_in_range_settings_keep_debt_within_collateral`, in `on-chain/lib/adelanto/rules.test.ak`).

## Implementation

- Validator: `on-chain/validators/pay_account.ak`; helpers in `on-chain/lib/adelanto/`.
- Transactions: `off-chain/src/adelanto/`.
- Compiled validator: `blueprint/plutus.json` (`pay_account.pay_account.*`).
- Library: `contracts-library-aiken` v0.2.0 and `@contracts-library/meshjs` 0.2.0 (vesting and Settings validators ship precompiled in the npm package).
