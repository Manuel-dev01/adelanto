//// Property tests of `pay_account` on generated transactions
//// (`spec/adelanto.md` §9, P5–P8).
////
//// Each property builds a whole transaction and runs the scripts the ledger
//// would run on it: the library's vesting validator for the spent stream,
//// the account's withdraw-0 and the state's `spend`. The must-reject
//// properties change one amount of a transaction the must-accept property
//// accepts. `just -f on-chain/Justfile pbt` runs them with 1,000 samples.

use adelanto/fixtures.{
  ada, from, lender, lender_address, no_lien, own, owner, owner_address, params,
  seed, settings_input, settings_policy, settings_token_name, state_input,
  state_output, state_ref, stream, stream_input, stream_output, tagged, tusd,
  vesting_hash, wallet_input, with_lien,
}
use adelanto/rules
use adelanto/types.{AccountState, Claim, OpenAdvance, Params, SpendAction}
use aiken/collection/list
use aiken/fuzz
use cardano/address.{Address, Script}
use cardano/assets
use cardano/transaction.{Output, Transaction, placeholder}
use contracts_library/vesting/linear.{vested_quantity}
use pay_account

// ------------------------------------------------------------------ runners

fn run_spend(
  state: AccountState,
  redeemer: SpendAction,
  tx: Transaction,
) -> Bool {
  pay_account.pay_account.spend(
    owner,
    seed,
    settings_policy,
    settings_token_name,
    vesting_hash,
    Some(state),
    redeemer,
    state_ref,
    tx,
  )
}

fn run_withdraw(tx: Transaction) -> Bool {
  pay_account.pay_account.withdraw(
    owner,
    seed,
    settings_policy,
    settings_token_name,
    vesting_hash,
    Void,
    Script(own),
    tx,
  )
}

fn paid_tusd(address: Address, quantity: Int) -> Output {
  tagged(address, assets.merge(ada(1_500_000), tusd(quantity)), own)
}

// ---------------------------------------------------- claims under a lien

/// A claim under a lien: a fully funded stream of `total` tUSD over
/// [0, 1000], a lien of `debt`, claimed at `now`, signed by the owner or,
/// when `by_lender`, by the lender.
type ClaimCase {
  total: Int,
  debt: Int,
  now: Int,
  by_lender: Bool,
}

/// What the claim releases: what has vested by `now`.
fn released(c: ClaimCase) -> Int {
  vested_quantity(c.total, 0, 1000, c.now)
}

fn repayment(c: ClaimCase) -> Int {
  rules.repayment(released(c), c.debt)
}

/// The state after an honest claim.
fn next_state(c: ClaimCase) -> AccountState {
  let left = c.debt - repayment(c)
  if left == 0 {
    no_lien()
  } else {
    with_lien(left)
  }
}

/// The claim, paying the lender `repaid` and, in a lender-triggered claim,
/// the owner `owner_share` (an owner-triggered claim pays the owner through
/// their change, which no script reads).
fn claim_tx(c: ClaimCase, repaid: Int, owner_share: Int) -> Transaction {
  let payments = list.concat(
    if repaid > 0 {
      [paid_tusd(lender_address(), repaid)]
    } else {
      []
    },
    if c.by_lender && owner_share > 0 {
      [paid_tusd(owner_address(), owner_share)]
    } else {
      []
    },
  )
  Transaction {
    ..placeholder,
    inputs: [
      state_input(with_lien(c.debt)),
      stream_input(stream(c.total), c.total, 0),
    ],
    outputs: [
      state_output(next_state(c)),
      stream_output(stream(c.total), c.total - released(c)),
      ..payments
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(c.now),
    extra_signatories: [
      if c.by_lender {
        lender
      } else {
        owner
      },
    ],
  }
}

/// Every script the ledger runs on the claim, on the same transaction.
fn run_claim(c: ClaimCase, tx: Transaction) -> Bool {
  and {
    linear.validate_claim(
      stream(c.total),
      stream_output(stream(c.total), c.total),
      tx,
    ),
    run_withdraw(tx),
    run_spend(with_lien(c.debt), Claim, tx),
  }
}

/// Any stream size, debt, time (before, during and after the schedule) and
/// signer.
fn claim_case() -> Fuzzer<ClaimCase> {
  fuzz.map4(
    fuzz.int_between(1, 1_000_000_000_000),
    fuzz.int_between(1, 1_000_000_000_000),
    // A quarter before anything vests, a quarter after the end.
    fuzz.either4(
      fuzz.constant(0),
      fuzz.int_between(1, 999),
      fuzz.int_between(1, 999),
      fuzz.int_between(1000, 1_100),
    ),
    fuzz.bool(),
    fn(total, debt, now, by_lender) {
      ClaimCase { total, debt, now, by_lender }
    },
  )
}

/// A claim that releases something, so there is a repayment to short.
fn releasing_claim_case() -> Fuzzer<ClaimCase> {
  fuzz.such_that(claim_case(), fn(c) { repayment(c) >= 1 })
}

fn label_claim(c: ClaimCase) -> Void {
  let repay = repayment(c)
  fuzz.label_if(@"nothing-vested", repay == 0)
  fuzz.label_if(@"partial", repay > 0 && repay < c.debt)
  fuzz.label_if(@"clears", repay == c.debt)
  fuzz.label_if(@"fully-vested", c.now >= 1000)
  fuzz.label_when(c.by_lender, @"lender-triggered", @"owner-triggered")
}

// P5 (C10–C13): the honest routed claim is accepted by the vesting validator,
// the withdraw-0 and `spend`, whoever triggers it and however much it
// releases: the lender is repaid `min(released, debt)`, the debt goes down by
// that much, and a lender-triggered claim pays the owner the rest.
test p5_routed_claim_is_accepted(c via claim_case()) {
  label_claim(c)
  let repay = repayment(c)
  run_claim(c, claim_tx(c, repay, released(c) - repay))
}

// P6 (R10): the same claim with the lender paid one unit short is rejected.
test p6_repayment_short_by_one_is_rejected(c via releasing_claim_case()) fail {
  label_claim(c)
  let repay = repayment(c)
  run_claim(c, claim_tx(c, repay - 1, released(c) - repay))
}

/// A lender-triggered claim that releases more than the debt, so the owner
/// is owed a share.
fn owner_share_case() -> Fuzzer<ClaimCase> {
  fuzz.map(
    fuzz.such_that(claim_case(), fn(c) { released(c) > c.debt }),
    fn(c) { ClaimCase { ..c, by_lender: True } },
  )
}

// P7 (R13): a lender-triggered claim that pays the owner one unit short of
// their share is rejected.
test p7_lender_claim_short_of_owner_share_by_one_is_rejected(
  c via owner_share_case(),
) fail {
  label_claim(c)
  let repay = repayment(c)
  run_claim(c, claim_tx(c, repay, released(c) - repay - 1))
}

// ---------------------------------------------------------- open advance

/// An advance against one stream of `total` tUSD over [0, 1000] that holds
/// `held`, opened at `now` under Settings `max_bps` and `fee_bps`.
type AdvanceCase {
  total: Int,
  held: Int,
  now: Int,
  max_bps: Int,
  fee_bps: Int,
}

/// The stream's collateral value at `now`: what its schedule has left, capped
/// at what it holds.
fn collateral(a: AdvanceCase) -> Int {
  let left = a.total - vested_quantity(a.total, 0, 1000, a.now)
  if left < a.held {
    left
  } else {
    a.held
  }
}

/// The largest principal within the limit, in closed form. The debt is
/// `ceil(p × (10000 + fee) / 10000)` and must be at most
/// `floor(max_bps × collateral / 10000)`, so `p` is at most
/// `floor(10000 × floor(max_bps × collateral / 10000) / (10000 + fee))`.
fn largest_principal(a: AdvanceCase) -> Int {
  let largest_debt = a.max_bps * collateral(a) / 10000
  largest_debt * 10000 / ( 10000 + a.fee_bps )
}

/// The advance of `principal`, recording the honest debt.
fn advance_tx(a: AdvanceCase, principal: Int) -> Transaction {
  let debt = rules.advance_debt(principal, a.fee_bps)
  Transaction {
    ..placeholder,
    inputs: [
      state_input(no_lien()),
      wallet_input(
        lender_address(),
        assets.merge(ada(5_000_000), tusd(principal)),
        0,
      ),
    ],
    reference_inputs: [
      settings_input(
        Params { ..params(), max_advance_bps: a.max_bps, fee_bps: a.fee_bps },
      ),
      stream_input(stream(a.total), a.held, 1),
    ],
    outputs: [
      state_output(with_lien(debt)),
      paid_tusd(owner_address(), principal),
    ],
    validity_range: from(a.now),
    extra_signatories: [owner, lender],
  }
}

fn run_advance(a: AdvanceCase, principal: Int) -> Bool {
  run_spend(
    no_lien(),
    OpenAdvance {
      principal,
      lender_key: lender,
      lender_address: lender_address(),
    },
    advance_tx(a, principal),
  )
}

/// Any stream (under- or fully funded), time before its end, and Settings
/// in range, such that at least 1 unit can be advanced.
fn advance_case() -> Fuzzer<AdvanceCase> {
  fuzz.such_that(
    fuzz.map5(
      fuzz.int_between(1, 1_000_000_000_000),
      fuzz.int_between(1, 1_000_000_000_000),
      fuzz.int_between(0, 999),
      fuzz.either(fuzz.constant(10_000), fuzz.int_between(1, 10_000)),
      fuzz.either(fuzz.constant(0), fuzz.int_between(0, 10_000)),
      fn(total, held, now, max_bps, fee_bps) {
        AdvanceCase { total, held, now, max_bps, fee_bps }
      },
    ),
    fn(a) { largest_principal(a) >= 1 },
  )
}

fn label_advance(a: AdvanceCase) -> Void {
  fuzz.label_when(
    a.held < a.total - vested_quantity(a.total, 0, 1000, a.now),
    @"capped-by-held",
    @"capped-by-schedule",
  )
  fuzz.label_if(@"no-fee", a.fee_bps == 0)
  fuzz.label_if(@"full-limit", a.max_bps == 10_000)
}

// P8 (C21): the largest principal within the limit is accepted.
test p8_advance_at_the_limit_is_accepted(a via advance_case()) {
  label_advance(a)
  run_advance(a, largest_principal(a))
}

// P8 (R21): one unit more is rejected.
test p8_advance_one_over_the_limit_is_rejected(a via advance_case()) fail {
  label_advance(a)
  run_advance(a, largest_principal(a) + 1)
}
