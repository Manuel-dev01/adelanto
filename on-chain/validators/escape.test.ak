//// Tests of claims that try to slip out of a lien or take the owner's pay
//// (`spec/adelanto.md` §9 R24–R28, §8.6 C24).

use adelanto/fixtures.{
  ada, employer, from, lender, lender_address, own, owner, owner_address, seed,
  settings_policy, settings_token_name, state_input, state_output, state_ref,
  stream, stream_input, stream_name, stream_output, stream_policy, tagged, tusd,
  vesting_hash, with_lien,
}
use adelanto/rules
use adelanto/types.{AccountState, Claim, SpendAction}
use aiken/builtin
use aiken/collection/list
use cardano/address.{Script, VerificationKey, from_script}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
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

// ------------------------------------------------- hiding a release (R24)

/// A stream to the account that `locker` controls: nobody can claim it (its
/// bundle is malformed), and its locker can cancel it at once.
fn decoy(locker: ByteArray) -> VestingDatum {
  VestingDatum {
    beneficiary: Script(own),
    locker: VerificationKey(locker),
    vesting: [
      VestedAsset { policy: stream_policy, name: stream_name, total: -1 },
    ],
    start_time: 0,
    end_time: 1,
    recovery_time: 2,
  }
}

/// A claim at 400 from a 1000 tUSD stream under a 306 lien that also cancels
/// the decoy and puts the 400 released into a new output with the decoy's
/// datum, repaying nothing.
fn hide_tx(signer: ByteArray, decoy_held: Int, decoy_after: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      state_input(with_lien(306)),
      stream_input(stream(1000), 1000, 0),
      stream_input(decoy(signer), decoy_held, 1),
    ],
    outputs: [
      state_output(with_lien(306)),
      stream_output(stream(1000), 600),
      stream_output(decoy(signer), decoy_after),
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(400),
    extra_signatories: [signer],
  }
}

// Every other script accepts this transaction: the real stream's claim, the
// decoy's cancel and the account's withdraw-0. Only `spend` stands in the way.
test r24_only_the_state_rule_stops_the_decoy() {
  let tx = hide_tx(owner, 0, 400)
  and {
    linear.validate_claim(stream(1000), stream_output(stream(1000), 1000), tx),
    linear.validate_cancel(decoy(owner), tx),
    run_withdraw(tx),
  }
}

test r24_claim_cannot_hide_a_release_in_a_cancelled_decoy() fail {
  run_spend(with_lien(306), Claim, hide_tx(owner, 0, 400))
}

// The decoy held 400 of the owner's own; growing it to 800 still offsets
// nothing, since an instance is credited at most what it held.
test r24_claim_cannot_offset_a_release_with_a_prefunded_decoy() fail {
  run_spend(with_lien(306), Claim, hide_tx(owner, 400, 800))
}

// ----------------------------------------- lender-triggered claims (R25–R28)

test r25_lender_cannot_hide_the_owners_pay_in_a_decoy() fail {
  run_spend(with_lien(306), Claim, hide_tx(lender, 0, 400))
}

/// A fully vested stream of 1,000 ada (not the lien asset) to the account.
fn ada_stream() -> VestingDatum {
  VestingDatum {
    ..stream(0),
    vesting: [VestedAsset { policy: "", name: "", total: 1_000_000_000 }],
  }
}

fn ada_stream_input() -> Input {
  Input {
    ..stream_input(ada_stream(), 0, 0),
    output: Output {
      ..stream_output(ada_stream(), 0),
      value: ada(1_000_000_000),
    },
  }
}

fn ada_claim(paid_to: Output) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [state_input(with_lien(306)), ada_stream_input()],
    outputs: [state_output(with_lien(306)), paid_to],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(1000),
    extra_signatories: [lender],
  }
}

// The lien is in tUSD; the lender claims an ada stream to itself.
test r26_lender_cannot_take_assets_other_than_the_lien_asset() fail {
  let tx = ada_claim(tagged(lender_address(), ada(1_000_000_000), own))
  and {
    linear.validate_claim(ada_stream(), ada_stream_input().output, tx),
    run_withdraw(tx),
    run_spend(with_lien(306), Claim, tx),
  }
}

// C24: the same claim is fine when everything released reaches the owner.
test c24_lender_claim_pays_the_owner_every_released_asset() {
  run_spend(
    with_lien(306),
    Claim,
    ada_claim(tagged(owner_address(), ada(1_000_000_000), own)),
  )
}

test r27_lender_cannot_drain_the_state_ada() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [state_input(with_lien(306))],
    outputs: [
      Output {
        ..state_output(with_lien(306)),
        value: assets.merge(
          ada(1_000_000),
          assets.from_asset(own, "account", 1),
        ),
      },
    ],
    validity_range: from(400),
    extra_signatories: [lender],
  }
  run_spend(with_lien(306), Claim, tx)
}

// The account's withdraw-0 must not authorize some other contract that
// trusts Script(own) while the lender holds the pen: a lender-triggered
// claim may spend only the state, the account's streams and the lender's
// own UTxOs.
test r28_lender_claim_cannot_spend_other_contracts() fail {
  let foreign = Input {
    output_reference: OutputReference {
      transaction_id: #"4444444444444444444444444444444444444444444444444444444444444444",
      output_index: 0,
    },
    output: Output {
      address: from_script(employer),
      value: ada(5_000_000),
      datum: InlineDatum(Void),
      reference_script: None,
    },
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      state_input(with_lien(306)),
      stream_input(stream(1000), 1000, 0),
      foreign,
    ],
    outputs: [
      state_output(with_lien(206)),
      stream_output(stream(1000), 900),
      tagged(lender_address(), assets.merge(ada(1_500_000), tusd(100)), own),
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(100),
    extra_signatories: [lender],
  }
  run_spend(with_lien(306), Claim, tx)
}

// Without the foreign input the same lender claim passes.
test c24_lender_claim_with_own_inputs_only() {
  let tx = Transaction {
    ..placeholder,
    inputs: [state_input(with_lien(306)), stream_input(stream(1000), 1000, 0)],
    outputs: [
      state_output(with_lien(206)),
      stream_output(stream(1000), 900),
      tagged(lender_address(), assets.merge(ada(1_500_000), tusd(100)), own),
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(100),
    extra_signatories: [lender],
  }
  run_spend(with_lien(306), Claim, tx)
}

// ------------------------------------------------------- datum decoding

/// A stream datum with an extra trailing field.
fn padded_datum() -> Data {
  let d: Data = stream(1000)
  let fields = builtin.snd_pair(builtin.un_constr_data(d))
  builtin.constr_data(0, list.concat(fields, [builtin.i_data(7)]))
}

// The account and the vesting validator agree on what a stream is: a datum
// the vesting validator cannot decode is not a stream here either, so no
// claimable stream is invisible to `claimed`.
test padded_datum_is_not_a_stream() {
  let output = Output {
    ..stream_output(stream(1000), 1000),
    datum: InlineDatum(padded_datum()),
  }
  !rules.is_stream(output, vesting_hash, own)
}

test padded_datum_does_not_decode() fail {
  expect datum: VestingDatum = padded_datum()
  datum.end_time == 1000
}

// ------------------------------------------ the locker's cancel (R29, C26)

/// A stream to the account that the account itself locked (`locker` is
/// `Script(own)`), recoverable from 2000. It counts as collateral: only a
/// stream the owner's key locked is left out (`eligible_stream`).
fn self_locked() -> VestingDatum {
  VestingDatum { ..stream(1000), locker: Script(own) }
}

/// After its recovery time, the owner cancels the self-locked stream through
/// the account's withdraw-0: everything in it leaves, with no continuation.
/// The lender is paid `repaid`, and the next state carries `next`.
fn cancel_tx(repaid: Int, next: AccountState) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [state_input(with_lien(306)), stream_input(self_locked(), 1000, 0)],
    outputs: [
      state_output(next),
      tagged(lender_address(), assets.merge(ada(1_500_000), tusd(repaid)), own),
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(2001),
    extra_signatories: [owner],
  }
}

// The vesting validator accepts the cancel and the withdraw-0 authorizes it:
// only `spend` decides whether the lender is repaid.
test r29_only_the_state_rule_stops_a_cancel_that_repays_nothing() {
  let tx = cancel_tx(0, with_lien(306))
  and {
    linear.validate_cancel(self_locked(), tx),
    run_withdraw(tx),
  }
}

// What a stream releases counts the same whichever vesting redeemer spent it:
// the owner cannot recover their own collateral around the lien.
test r29_owner_cancel_of_a_script_locked_stream_still_repays() fail {
  run_spend(with_lien(306), Claim, cancel_tx(0, with_lien(306)))
}

// C26: the same cancel is fine when it repays like a claim.
test c26_owner_cancel_under_a_lien_repays_like_a_claim() {
  let tx = cancel_tx(306, AccountState { ..with_lien(306), lien: None })
  and {
    linear.validate_cancel(self_locked(), tx),
    run_withdraw(tx),
    run_spend(with_lien(306), Claim, tx),
  }
}
