//// Property tests of the accounting rules (`spec/adelanto.md` §9, P1–P4, P9).

use adelanto/fixtures.{stream, stream_name, stream_output, stream_policy}
use adelanto/rules
use aiken/fuzz

// P1 (I2): the repayment is between 0 and the debt, never more than what was
// released, and the debt left is never negative.
test p1_repayment_is_bounded(
  (claimed, debt) via fuzz.tuple(fuzz.int(), fuzz.int_at_least(0)),
) {
  let repay = rules.repayment(claimed, debt)
  and {
    repay >= 0,
    repay <= debt,
    repay <= rules.released(claimed),
    debt - repay >= 0,
  }
}

// P1 (I2): repayment is the minimum of what was released and the debt.
test p1_repayment_is_the_minimum(
  (claimed, debt) via fuzz.tuple(fuzz.int_at_least(0), fuzz.int_at_least(0)),
) {
  let repay = rules.repayment(claimed, debt)
  repay == claimed || repay == debt
}

// P2 (I3): the owner's share is never negative, and with the repayment adds
// up to everything released.
test p2_owner_share_is_never_negative(
  (claimed, debt) via fuzz.tuple(fuzz.int(), fuzz.int_at_least(0)),
) {
  let share = rules.released(claimed) - rules.repayment(claimed, debt)
  share >= 0 && share + rules.repayment(claimed, debt) == rules.released(
    claimed,
  )
}

// P3 (I9): a stream's collateral value never grows as time passes, and never
// exceeds what the UTxO holds.
test p3_remaining_is_monotonic_and_capped(
  (total, held, t1, t2) via fuzz.tuple4(
    fuzz.int_between(0, 1_000_000_000),
    fuzz.int_between(0, 1_000_000_000),
    fuzz.int_between(-100, 1_100),
    fuzz.int_between(-100, 1_100),
  ),
) {
  let datum = stream(total)
  let value = stream_output(datum, held).value
  let early = if t1 <= t2 {
    t1
  } else {
    t2
  }
  let late = if t1 <= t2 {
    t2
  } else {
    t1
  }
  let at = fn(now) {
    rules.stream_remaining(datum, value, stream_policy, stream_name, now)
  }
  and {
    at(late) <= at(early),
    at(early) <= held,
    at(late) >= 0,
  }
}

// P4: the debt covers the principal and the fee rounded up.
test p4_debt_covers_principal_and_fee(
  (principal, fee_bps) via fuzz.tuple(
    fuzz.int_between(1, 1_000_000_000_000),
    fuzz.int_between(0, 10_000),
  ),
) {
  let debt = rules.advance_debt(principal, fee_bps)
  and {
    debt >= principal,
    // Rounded up: never short of the exact fee, and never a full unit over.
    ( debt - principal ) * 10000 >= principal * fee_bps,
    ( debt - principal - 1 ) * 10000 < principal * fee_bps,
  }
}

// P9: Settings are not range-checked on chain; the admin keeps them in range.
// In range (0 <= max_advance_bps <= 10000, fee_bps >= 0), any debt within the
// limit is at most the collateral and at least the principal.
test p9_in_range_settings_keep_debt_within_collateral(
  (principal, collateral, max_bps, fee_bps) via fuzz.tuple4(
    fuzz.int_between(1, 1_000_000_000_000),
    fuzz.int_between(0, 1_000_000_000_000),
    fuzz.either(fuzz.constant(10_000), fuzz.int_between(0, 10_000)),
    fuzz.either(fuzz.constant(0), fuzz.int_between(0, 100_000)),
  ),
) {
  let debt = rules.advance_debt(principal, fee_bps)
  let within = rules.within_limit(debt, max_bps, collateral)
  fuzz.label_when(within, @"within-limit", @"over-limit")
  !within || debt <= collateral && debt >= principal
}
