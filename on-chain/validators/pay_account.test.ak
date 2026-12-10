//// Tests of `pay_account`, named after `spec/adelanto.md` §8 (C*, must
//// accept) and §9 (R*, must reject).

use adelanto/fixtures.{
  ada, employer, from, lender, no_lien, nft, other, own, owner, owner_address,
  seed, settings_policy, settings_token_name, state_address, state_input,
  state_output, state_ref, stranger, stream, stream_input, stream_output, tusd,
  untagged, vesting_hash, wallet_input, with_lien,
}
use adelanto/types.{AccountState, Claim, Open, SpendAction, account_token_name}
use cardano/address.{Script, from_verification_key}
use cardano/assets
use cardano/certificate.{
  AlwaysAbstain, Certificate, DelegateCredential, DelegateVote,
  RegisterCredential, UnregisterCredential,
}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, Transaction, placeholder,
}
use contracts_library/vesting/linear
use pay_account

// ------------------------------------------------------------------ runners

fn run_mint(tx: Transaction) -> Bool {
  pay_account.pay_account.mint(
    owner,
    seed,
    settings_policy,
    settings_token_name,
    vesting_hash,
    Open,
    own,
    tx,
  )
}

fn run_spend(state: AccountState, redeemer: SpendAction, tx: Transaction) -> Bool {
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

fn run_publish(certificate: Certificate) -> Bool {
  pay_account.pay_account.publish(
    owner,
    seed,
    settings_policy,
    settings_token_name,
    vesting_hash,
    Void,
    certificate,
    placeholder,
  )
}

// --------------------------------------------------------------------- open

fn open_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: seed,
        output: untagged(owner_address(), ada(10_000_000)),
      },
    ],
    mint: nft(),
    outputs: [state_output(no_lien())],
    extra_signatories: [owner],
  }
}

test c1_c4_open() {
  run_mint(open_tx())
}

test r1_open_without_seed() fail {
  run_mint(
    Transaction {
      ..open_tx(),
      inputs: [wallet_input(owner_address(), ada(10_000_000), 0)],
    },
  )
}

test r2_open_minting_two() fail {
  let two = assets.from_asset(own, account_token_name, 2)
  run_mint(
    Transaction {
      ..open_tx(),
      mint: two,
      outputs: [
        Output {
          ..state_output(no_lien()),
          value: assets.merge(ada(2_000_000), two),
        },
      ],
    },
  )
}

test r2_open_minting_a_second_name() fail {
  run_mint(
    Transaction {
      ..open_tx(),
      mint: assets.merge(nft(), assets.from_asset(own, "other", 1)),
    },
  )
}

test r2_open_redeemer_cannot_burn() fail {
  run_mint(
    Transaction {
      ..open_tx(),
      mint: assets.from_asset(own, account_token_name, -1),
    },
  )
}

test r3_open_nft_sent_elsewhere() fail {
  run_mint(
    Transaction {
      ..open_tx(),
      outputs: [Output { ..state_output(no_lien()), address: owner_address() }],
    },
  )
}

test r3_open_with_a_lien() fail {
  run_mint(Transaction { ..open_tx(), outputs: [state_output(with_lien(100))] })
}

test r3_open_with_an_extra_token() fail {
  run_mint(
    Transaction {
      ..open_tx(),
      outputs: [
        Output {
          ..state_output(no_lien()),
          value: assets.merge(state_output(no_lien()).value, tusd(1)),
        },
      ],
    },
  )
}

test r3_open_with_a_staked_state_address() fail {
  run_mint(
    Transaction {
      ..open_tx(),
      outputs: [
        Output {
          ..state_output(no_lien()),
          address: address.with_delegation_key(state_address(), stranger),
        },
      ],
    },
  )
}

test r4_open_without_owner_signature() fail {
  run_mint(Transaction { ..open_tx(), extra_signatories: [stranger] })
}

// ------------------------------------------------------------------ publish

test c5_publish_registration() {
  run_publish(RegisterCredential { credential: Script(own), deposit: Never })
}

test r5_publish_deregistration() fail {
  run_publish(UnregisterCredential { credential: Script(own), refund: Never })
}

test r5_publish_delegation() fail {
  run_publish(
    DelegateCredential {
      credential: Script(own),
      delegate: DelegateVote(AlwaysAbstain),
    },
  )
}

// ----------------------------------------------------------------- withdraw

test c6_withdraw_with_state_spent() {
  run_withdraw(Transaction { ..placeholder, inputs: [state_input(no_lien())] })
}

test r6_withdraw_without_state_spent() fail {
  run_withdraw(
    Transaction { ..placeholder, inputs: [stream_input(stream(1000), 1000, 0)] },
  )
}

test r6_withdraw_with_another_accounts_state() fail {
  let input = state_input(no_lien())
  let output =
    Output {
      ..input.output,
      address: address.from_script(other),
      value: assets.merge(
        ada(2_000_000),
        assets.from_asset(other, account_token_name, 1),
      ),
    }
  run_withdraw(
    Transaction { ..placeholder, inputs: [Input { ..input, output: output }] },
  )
}

// ------------------------------------------------------- claim without lien

/// The owner claims at `now = 400` from a 1000 tUSD stream over [0, 1000]:
/// 400 vested, 600 stay in the continuation.
fn plain_claim_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [state_input(no_lien()), stream_input(stream(1000), 1000, 0)],
    outputs: [
      state_output(no_lien()),
      stream_output(stream(1000), 600),
      untagged(owner_address(), assets.merge(ada(1_500_000), tusd(400))),
    ],
    withdrawals: [Pair(Script(own), 0)],
    validity_range: from(400),
    extra_signatories: [owner],
  }
}

test c7_c9_claim_without_lien() {
  run_spend(no_lien(), Claim, plain_claim_tx())
}

// The library's own vesting validator accepts the same transaction: our
// withdraw-0 is the authorization it asks of a script beneficiary, and the
// withdraw passes because the state UTxO is spent alongside.
test claim_composes_with_library_vesting() {
  let tx = plain_claim_tx()
  let stream_utxo = stream_input(stream(1000), 1000, 0)
  and {
    linear.validate_claim(stream(1000), stream_utxo.output, tx),
    run_withdraw(tx),
    run_spend(no_lien(), Claim, tx),
  }
}

// Without the state UTxO, the withdraw-0 fails, so the vesting validator's
// authorization cannot be satisfied: no one can claim around the account.
test claim_around_the_account_is_impossible() fail {
  let tx =
    Transaction {
      ..plain_claim_tx(),
      inputs: [stream_input(stream(1000), 1000, 0)],
      outputs: [
        stream_output(stream(1000), 600),
        untagged(
          from_verification_key(stranger),
          assets.merge(ada(1_500_000), tusd(400)),
        ),
      ],
      extra_signatories: [stranger],
    }
  run_withdraw(tx)
}

test r7_claim_without_state_continuation() fail {
  run_spend(
    no_lien(),
    Claim,
    Transaction {
      ..plain_claim_tx(),
      outputs: [
        stream_output(stream(1000), 600),
        untagged(owner_address(), nft()),
      ],
    },
  )
}

test r7_claim_moving_state_to_another_address() fail {
  run_spend(
    no_lien(),
    Claim,
    Transaction {
      ..plain_claim_tx(),
      outputs: [
        Output {
          ..state_output(no_lien()),
          address: address.with_delegation_key(state_address(), stranger),
        },
        stream_output(stream(1000), 600),
      ],
    },
  )
}

test r7_claim_changing_owner_address() fail {
  run_spend(
    no_lien(),
    Claim,
    Transaction {
      ..plain_claim_tx(),
      outputs: [
        state_output(
          AccountState {
            owner_address: from_verification_key(stranger),
            lien: None,
          },
        ),
        stream_output(stream(1000), 600),
      ],
    },
  )
}

test r7_claim_adding_a_token_to_state() fail {
  run_spend(
    no_lien(),
    Claim,
    Transaction {
      ..plain_claim_tx(),
      outputs: [
        Output {
          ..state_output(no_lien()),
          value: assets.merge(state_output(no_lien()).value, tusd(1)),
        },
        stream_output(stream(1000), 600),
      ],
    },
  )
}

test r7_claim_with_state_datum_hash() fail {
  run_spend(
    no_lien(),
    Claim,
    Transaction {
      ..plain_claim_tx(),
      outputs: [
        Output {
          ..state_output(no_lien()),
          datum: DatumHash(
            #"5555555555555555555555555555555555555555555555555555555555555555",
          ),
        },
        stream_output(stream(1000), 600),
      ],
    },
  )
}

test r7_claim_with_garbage_state_datum() fail {
  let garbage: Data = 42
  run_spend(
    no_lien(),
    Claim,
    Transaction {
      ..plain_claim_tx(),
      outputs: [
        Output { ..state_output(no_lien()), datum: InlineDatum(garbage) },
        stream_output(stream(1000), 600),
      ],
    },
  )
}

test r8_claim_without_owner_signature() fail {
  run_spend(
    no_lien(),
    Claim,
    Transaction { ..plain_claim_tx(), extra_signatories: [stranger] },
  )
}

test r8_claim_by_employer_or_lender() fail {
  run_spend(
    no_lien(),
    Claim,
    Transaction { ..plain_claim_tx(), extra_signatories: [employer, lender] },
  )
}

test r8_claim_adding_a_lien() fail {
  run_spend(
    no_lien(),
    Claim,
    Transaction {
      ..plain_claim_tx(),
      outputs: [state_output(with_lien(100)), stream_output(stream(1000), 600)],
    },
  )
}
