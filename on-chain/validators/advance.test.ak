//// Tests of `pay_account` with a lien: the routed `Claim` and `OpenAdvance`
//// (`spec/adelanto.md` §8.6, §8.7 and §9 R9–R23).
////
//// The must-accept claims (C*) run every script the ledger would run on the
//// same transaction: the library's vesting validator for each spent stream,
//// the account's withdraw-0 and the state's `spend` (`run_claim`). They show
//// the fixtures describe honest transactions, so each must-reject test (R*)
//// built from them fails because of what it changes, and only that.

use adelanto/fixtures.{
  ada, employer, from, lender, lender_address, lien, no_lien, other, own, owner,
  owner_address, params, seed, settings_input, settings_input_under,
  settings_policy, settings_token_name, state_input, state_output, state_ref,
  stranger, stream, stream_input, stream_output, tagged, tusd, untagged,
  vesting_hash, wallet_input, with_lien,
}
use adelanto/rules
use adelanto/types.{AccountState, Claim, Lien, OpenAdvance, Params, SpendAction}
use aiken/collection/list
use aiken/interval
use cardano/address.{Script, VerificationKey, from_verification_key}
use cardano/assets
use cardano/transaction.{Input, Output, Transaction, placeholder}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use pay_account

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

/// A `Claim` as the ledger runs it: the library's `validate_claim` for every
/// stream of the account the transaction spends, the withdraw-0 that
/// authorizes them, and the state's `spend`, all on the same transaction.
fn run_claim(state: AccountState, tx: Transaction) -> Bool {
  and {
    list.all(
      tx.inputs,
      fn(input) {
        when rules.stream_datum(input.output, vesting_hash, own) is {
          Some(datum) -> linear.validate_claim(datum, input.output, tx)
          None -> True
        }
      },
    ),
    run_withdraw(tx),
    run_spend(state, Claim, tx),
  }
}

fn paid_tusd(address, quantity: Int, id: ByteArray) -> Output {
  tagged(address, assets.merge(ada(1_500_000), tusd(quantity)), id)
}

// ------------------------------------------------------ claim with a lien

/// A claim at `now` from a 1000 tUSD stream over [0, 1000] holding `held`,
/// with the state carrying a lien of `debt`, the lender paid `repaid` and the
/// next state `next`.
fn routed_claim(
  debt: Int,
  now: Int,
  held: Int,
  repaid: Int,
  next: AccountState,
  signer: ByteArray,
) -> Transaction {
  let remainder = 1000 - now
  Transaction {
    ..placeholder,
    inputs: [state_input(with_lien(debt)), stream_input(stream(1000), held, 0)],
    outputs: [
      state_output(next),
      stream_output(stream(1000), remainder),
      paid_tusd(lender_address(), repaid, own),
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(now),
    extra_signatories: [signer],
  }
}

// 1000 held, 400 vested at now = 400: the lender (owed 306) gets 306, the
// lien clears, the owner keeps 94 through their change.
test c10_c12_claim_repays_in_full_and_clears_the_lien() {
  run_claim(with_lien(306), routed_claim(306, 400, 1000, 306, no_lien(), owner))
}

// 200 claimed against a debt of 306: all 200 to the lender, 106 left.
test c10_c12_claim_repays_in_part() {
  run_claim(
    with_lien(306),
    routed_claim(306, 200, 1000, 200, with_lien(106), owner),
  )
}

// Paying the lender more than required is the payer's choice.
test c11_claim_may_overpay() {
  run_claim(
    with_lien(306),
    routed_claim(306, 200, 1000, 250, with_lien(106), owner),
  )
}

// The lender triggers the claim: repaid first, the owner's share tagged.
test c13_lender_triggers_claim_and_owner_is_paid() {
  let tx = routed_claim(306, 400, 1000, 306, no_lien(), lender)
  run_claim(
    with_lien(306),
    Transaction {
      ..tx,
      outputs: list.concat(tx.outputs, [paid_tusd(owner_address(), 94, own)]),
    },
  )
}

// Nothing vested yet: nothing to repay, the lien stays as it is.
test c12_claim_with_nothing_vested_keeps_the_debt() {
  let tx = Transaction {
    ..routed_claim(306, 0, 1000, 0, with_lien(306), owner),
    outputs: [state_output(with_lien(306)), stream_output(stream(1000), 1000)],
  }
  run_claim(with_lien(306), tx)
}

test r9_claim_with_lien_signed_by_a_stranger() fail {
  run_spend(
    with_lien(306),
    Claim,
    routed_claim(306, 400, 1000, 306, no_lien(), stranger),
  )
}

test r9_claim_with_lien_signed_by_the_employer() fail {
  run_spend(
    with_lien(306),
    Claim,
    routed_claim(306, 400, 1000, 306, no_lien(), employer),
  )
}

test r10_lender_underpaid_by_one() fail {
  run_spend(
    with_lien(306),
    Claim,
    routed_claim(306, 200, 1000, 199, with_lien(107), owner),
  )
}

test r10_lender_paid_without_tag() fail {
  let tx = routed_claim(306, 200, 1000, 200, with_lien(106), owner)
  run_spend(
    with_lien(306),
    Claim,
    Transaction {
      ..tx,
      outputs: [
        state_output(with_lien(106)),
        stream_output(stream(1000), 800),
        untagged(lender_address(), assets.merge(ada(1_500_000), tusd(200))),
      ],
    },
  )
}

test r10_lender_paid_with_another_accounts_tag() fail {
  let tx = routed_claim(306, 200, 1000, 200, with_lien(106), owner)
  run_spend(
    with_lien(306),
    Claim,
    Transaction {
      ..tx,
      outputs: [
        state_output(with_lien(106)),
        stream_output(stream(1000), 800),
        paid_tusd(lender_address(), 200, other),
      ],
    },
  )
}

test r10_lender_paid_in_another_asset() fail {
  let tx = routed_claim(306, 200, 1000, 0, with_lien(106), owner)
  run_spend(
    with_lien(306),
    Claim,
    Transaction {
      ..tx,
      outputs: [
        state_output(with_lien(106)),
        stream_output(stream(1000), 800),
        tagged(lender_address(), ada(200_000_000), own),
      ],
    },
  )
}

// Two accounts with the same lender, one repayment output: each account's
// rule counts only outputs tagged with its own id, so a single output can
// never repay both (I5). Here the output is tagged for the other account.
test r11_one_output_cannot_repay_two_accounts() fail {
  let tx = routed_claim(306, 200, 1000, 0, with_lien(106), owner)
  run_spend(
    with_lien(306),
    Claim,
    Transaction {
      ..tx,
      outputs: [
        state_output(with_lien(106)),
        stream_output(stream(1000), 800),
        paid_tusd(lender_address(), 400, other),
      ],
    },
  )
}

test r12_debt_reduced_by_more_than_repaid() fail {
  run_spend(
    with_lien(306),
    Claim,
    routed_claim(306, 200, 1000, 200, with_lien(100), owner),
  )
}

test r12_debt_increased() fail {
  run_spend(
    with_lien(306),
    Claim,
    routed_claim(306, 200, 1000, 200, with_lien(400), owner),
  )
}

test r12_lien_cleared_while_debt_remains() fail {
  run_spend(
    with_lien(306),
    Claim,
    routed_claim(306, 200, 1000, 200, no_lien(), owner),
  )
}

test r12_lien_handed_to_another_lender() fail {
  run_spend(
    with_lien(306),
    Claim,
    routed_claim(
      306,
      200,
      1000,
      200,
      AccountState {
        owner_address: owner_address(),
        lien: Some(
          Lien {
            ..lien(106),
            lender_key: stranger,
            lender_address: from_verification_key(stranger),
          },
        ),
      },
      owner,
    ),
  )
}

test r13_lender_triggered_claim_shorting_the_owner() fail {
  let tx = routed_claim(306, 400, 1000, 306, no_lien(), lender)
  run_spend(
    with_lien(306),
    Claim,
    Transaction {
      ..tx,
      outputs: list.concat(tx.outputs, [paid_tusd(owner_address(), 93, own)]),
    },
  )
}

test r13_lender_triggered_claim_paying_owner_untagged() fail {
  let tx = routed_claim(306, 400, 1000, 306, no_lien(), lender)
  run_spend(
    with_lien(306),
    Claim,
    Transaction {
      ..tx,
      outputs: list.concat(
        tx.outputs,
        [untagged(owner_address(), assets.merge(ada(1_500_000), tusd(94)))],
      ),
    },
  )
}

// ----------------------------------------------------------- open advance

/// The advance at `now = 200` on a 1000 tUSD stream over [0, 1000] given as a
/// reference input: 800 remain, so with 5000 bps at most 400 of debt. A
/// principal of 392 makes 392 + ceil(392 * 2%) = 392 + 8 = 400: exactly the
/// limit.
fn advance(principal: Int) -> SpendAction {
  OpenAdvance {
    principal,
    lender_key: lender,
    lender_address: lender_address(),
  }
}

fn lien_of(debt: Int) -> AccountState {
  with_lien(debt)
}

fn advance_tx(principal: Int, debt: Int) -> Transaction {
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
      settings_input(params()),
      stream_input(stream(1000), 1000, 1),
    ],
    outputs: [
      state_output(lien_of(debt)),
      paid_tusd(owner_address(), principal, own),
    ],
    validity_range: from(200),
    extra_signatories: [owner, lender],
  }
}

test c14_c22_advance_at_exactly_the_limit() {
  run_spend(no_lien(), advance(392), advance_tx(392, 400))
}

test c21_advance_below_the_limit() {
  run_spend(no_lien(), advance(100), advance_tx(100, 102))
}

// Two streams add up.
test c21_advance_over_two_streams() {
  let tx = advance_tx(784, 800)
  run_spend(
    no_lien(),
    advance(784),
    Transaction {
      ..tx,
      reference_inputs: list.concat(
        tx.reference_inputs,
        [stream_input(stream(1000), 1000, 2)],
      ),
    },
  )
}

test r14_second_advance_while_a_lien_is_open() fail {
  let tx = advance_tx(100, 102)
  run_spend(
    with_lien(50),
    advance(100),
    Transaction { ..tx, inputs: [state_input(with_lien(50)), ..tx.inputs] },
  )
}

test r15_advance_without_owner_signature() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction { ..advance_tx(100, 102), extra_signatories: [lender] },
  )
}

test r15_advance_without_lender_signature() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction { ..advance_tx(100, 102), extra_signatories: [owner] },
  )
}

test r16_advance_while_paused() fail {
  let tx = advance_tx(100, 102)
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..tx,
      reference_inputs: [
        settings_input(Params { ..params(), paused: True }),
        stream_input(stream(1000), 1000, 1),
      ],
    },
  )
}

test r16_advance_without_settings() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..advance_tx(100, 102),
      reference_inputs: [stream_input(stream(1000), 1000, 1)],
    },
  )
}

test r16_advance_with_lookalike_settings() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..advance_tx(100, 102),
      reference_inputs: [
        settings_input_under(stranger, params()),
        stream_input(stream(1000), 1000, 1),
      ],
    },
  )
}

test r17_advance_of_zero() fail {
  run_spend(no_lien(), advance(0), advance_tx(0, 0))
}

test r17_advance_to_the_owners_own_address() fail {
  run_spend(
    no_lien(),
    OpenAdvance {
      principal: 100,
      lender_key: lender,
      lender_address: owner_address(),
    },
    Transaction {
      ..advance_tx(100, 102),
      outputs: [
        state_output(
          AccountState {
            owner_address: owner_address(),
            lien: Some(Lien { ..lien(102), lender_address: owner_address() }),
          },
        ),
        paid_tusd(owner_address(), 100, own),
      ],
    },
  )
}

test r18_advance_with_unbounded_validity() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction { ..advance_tx(100, 102), validity_range: interval.everything },
  )
}

test r19_advance_that_also_claims() fail {
  let tx = advance_tx(100, 102)
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..tx,
      inputs: list.concat(tx.inputs, [stream_input(stream(1000), 1000, 3)]),
      withdrawals: [Pair(Script(own), 0)],
    },
  )
}

test r20_owner_paid_one_less_than_principal() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..advance_tx(100, 102),
      outputs: [state_output(lien_of(102)), paid_tusd(owner_address(), 99, own)],
    },
  )
}

test r20_owner_paid_untagged() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..advance_tx(100, 102),
      outputs: [
        state_output(lien_of(102)),
        untagged(owner_address(), assets.merge(ada(1_500_000), tusd(100))),
      ],
    },
  )
}

test r21_advance_one_over_the_limit() fail {
  // 393 + ceil(393 * 2%) = 393 + 8 = 401 > 400.
  run_spend(no_lien(), advance(393), advance_tx(393, 401))
}

// The datum promises 1000 but the UTxO holds only 100: it backs at most 50.
test r21_advance_on_an_underfunded_stream() fail {
  let tx = advance_tx(100, 102)
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..tx,
      reference_inputs: [
        settings_input(params()),
        stream_input(stream(1000), 100, 1),
      ],
    },
  )
}

test r21_advance_on_a_malformed_stream() fail {
  let tx = advance_tx(100, 102)
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..tx,
      reference_inputs: [
        settings_input(params()),
        stream_input(VestingDatum { ..stream(1000), end_time: 0 }, 1000, 1),
      ],
    },
  )
}

test r21_advance_on_a_self_locked_stream() fail {
  let tx = advance_tx(100, 102)
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..tx,
      reference_inputs: [
        settings_input(params()),
        stream_input(
          VestingDatum { ..stream(1000), locker: VerificationKey(owner) },
          1000,
          1,
        ),
      ],
    },
  )
}

test r21_advance_on_another_beneficiarys_stream() fail {
  let tx = advance_tx(100, 102)
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..tx,
      reference_inputs: [
        settings_input(params()),
        stream_input(
          VestingDatum { ..stream(1000), beneficiary: Script(other) },
          1000,
          1,
        ),
      ],
    },
  )
}

test r21_advance_on_a_stream_of_another_asset() fail {
  let tx = advance_tx(100, 102)
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..tx,
      reference_inputs: [
        settings_input(params()),
        stream_input(
          VestingDatum {
            ..stream(1000),
            vesting: [VestedAsset { policy: "", name: "", total: 1000 }],
          },
          1000,
          1,
        ),
      ],
    },
  )
}

test r21_advance_on_a_fully_vested_stream() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction { ..advance_tx(100, 102), validity_range: from(1000) },
  )
}

test r22_advance_recording_a_smaller_debt() fail {
  run_spend(no_lien(), advance(100), advance_tx(100, 101))
}

test r22_advance_recording_another_lender() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..advance_tx(100, 102),
      outputs: [
        state_output(
          AccountState {
            owner_address: owner_address(),
            lien: Some(Lien { ..lien(102), lender_key: stranger }),
          },
        ),
        paid_tusd(owner_address(), 100, own),
      ],
    },
  )
}

test r22_advance_recording_another_asset() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..advance_tx(100, 102),
      outputs: [
        state_output(
          AccountState {
            owner_address: owner_address(),
            lien: Some(Lien { ..lien(102), policy: "", name: "" }),
          },
        ),
        paid_tusd(owner_address(), 100, own),
      ],
    },
  )
}

// R23: what a claim releases cannot be hidden from the lien by locking it
// into a new stream to the account in the same transaction. Here the owner
// moves the 400 released into a stream they lock themselves (and could
// recover as its locker), so `claimed` would read 0 and nothing be repaid.
test r23_claim_cannot_hide_release_in_a_new_stream() fail {
  let hideout = VestingDatum {
    ..stream(400),
    locker: VerificationKey(owner),
    recovery_time: 401,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [state_input(with_lien(306)), stream_input(stream(1000), 1000, 0)],
    outputs: [
      state_output(with_lien(306)),
      stream_output(stream(1000), 600),
      stream_output(hideout, 400),
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(400),
    extra_signatories: [owner],
  }
  run_spend(with_lien(306), Claim, tx)
}

// C23: a claim may still lock some of the released pay into a new stream, as
// long as the lender gets what the release itself owes them.
test c23_claim_may_lock_a_new_stream_when_the_lender_is_repaid() {
  let savings = VestingDatum {
    ..stream(94),
    locker: VerificationKey(owner),
    recovery_time: 401,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [state_input(with_lien(306)), stream_input(stream(1000), 1000, 0)],
    outputs: [
      state_output(no_lien()),
      stream_output(stream(1000), 600),
      stream_output(savings, 94),
      paid_tusd(lender_address(), 306, own),
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(400),
    extra_signatories: [owner],
  }
  run_claim(with_lien(306), tx)
}

// ------------------------------------------- payments through the stake half

// Every payment the account requires is compared by full address, stake
// credential included: an output to the right payment key with someone
// else's stake credential pays nobody (the stake credential earns the
// rewards and, for a script, can lock the funds).
fn foreign_stake(a) {
  address.with_delegation_key(a, stranger)
}

test r10_repayment_to_lender_key_with_foreign_stake() fail {
  let tx = routed_claim(306, 400, 1000, 0, no_lien(), owner)
  run_spend(
    with_lien(306),
    Claim,
    Transaction {
      ..tx,
      outputs: [
        state_output(no_lien()),
        stream_output(stream(1000), 600),
        paid_tusd(foreign_stake(lender_address()), 306, own),
      ],
    },
  )
}

test r13_owner_share_to_owner_key_with_foreign_stake() fail {
  let tx = routed_claim(306, 400, 1000, 306, no_lien(), lender)
  run_spend(
    with_lien(306),
    Claim,
    Transaction {
      ..tx,
      outputs: list.concat(
        tx.outputs,
        [paid_tusd(foreign_stake(owner_address()), 94, own)],
      ),
    },
  )
}

test r20_principal_to_owner_key_with_foreign_stake() fail {
  run_spend(
    no_lien(),
    advance(100),
    Transaction {
      ..advance_tx(100, 102),
      outputs: [
        state_output(lien_of(102)),
        paid_tusd(foreign_stake(owner_address()), 100, own),
      ],
    },
  )
}

// ------------------------------------------ reference script on the state

/// The state UTxO, as an output carrying a reference script.
fn with_reference_script(output: Output) -> Output {
  Output { ..output, reference_script: Some(stranger) }
}

// C25: the state continuation may carry a reference script. `spend` checks
// its address, tokens and datum, not its script, so a lender-triggered claim
// can attach one; it has to fund the extra minimum ada itself, since the
// state's ada cannot go down (C13). Nothing is taken from anyone.
test c25_lender_claim_may_attach_a_reference_script_to_the_state() {
  let tx = routed_claim(306, 400, 1000, 306, no_lien(), lender)
  expect [state, ..rest] = tx.outputs
  run_claim(
    with_lien(306),
    Transaction {
      ..tx,
      outputs: list.concat(
        [
          Output {
            ..with_reference_script(state),
            value: assets.merge(state.value, ada(20_000_000)),
          },
          ..rest
        ],
        [paid_tusd(owner_address(), 94, own)],
      ),
    },
  )
}

// C25: the owner can drop that script, and take back its ada, on their next
// claim: the cost to them is the reference script's fee on that one claim.
test c25_owner_claim_drops_a_reference_script_from_the_state() {
  let tx = routed_claim(306, 400, 1000, 306, no_lien(), owner)
  let state_in = state_input(with_lien(306))
  expect [_, ..inputs] = tx.inputs
  run_claim(
    with_lien(306),
    Transaction {
      ..tx,
      inputs: [
        Input {
          ..state_in,
          output: Output {
            ..with_reference_script(state_in.output),
            value: assets.merge(state_in.output.value, ada(20_000_000)),
          },
        },
        ..inputs
      ],
    },
  )
}
