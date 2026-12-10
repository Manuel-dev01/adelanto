//// Test fixtures for the `pay_account` tests. Not used by any validator.

use adelanto/types.{AccountState, Lien, Params, account_token_name}
use aiken/interval
use cardano/address.{
  Address, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, ValidityRange,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use protocol_settings.{ProtocolSettings}

pub const owner = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

pub const lender = #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

pub const employer = #"c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3"

pub const stranger = #"c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4"

/// The hash of the applied `pay_account` script under test.
pub const own = #"d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4"

/// Another account's hash, for cross-account tests.
pub const other = #"d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5"

pub const vesting_hash =
  #"e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"

pub const settings_policy =
  #"f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6"

pub const settings_token_name = "settings"

pub const stream_policy =
  #"07070707070707070707070707070707070707070707070707070707"

pub const stream_name = "tUSD"

pub const seed =
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: 0,
  }

pub const state_ref =
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: 0,
  }

// ------------------------------------------------------------------ values

pub fn ada(lovelace: Int) -> Assets {
  assets.from_lovelace(lovelace)
}

pub fn tusd(quantity: Int) -> Assets {
  assets.from_asset(stream_policy, stream_name, quantity)
}

pub fn nft() -> Assets {
  assets.from_asset(own, account_token_name, 1)
}

// --------------------------------------------------------------- addresses

pub fn owner_address() -> Address {
  from_verification_key(owner)
}

pub fn lender_address() -> Address {
  from_verification_key(lender)
}

pub fn state_address() -> Address {
  from_script(own)
}

// ------------------------------------------------------------------- state

pub fn no_lien() -> AccountState {
  AccountState { owner_address: owner_address(), lien: None }
}

pub fn lien(debt: Int) -> Lien {
  Lien {
    lender_key: lender,
    lender_address: lender_address(),
    debt,
    policy: stream_policy,
    name: stream_name,
  }
}

pub fn with_lien(debt: Int) -> AccountState {
  AccountState { owner_address: owner_address(), lien: Some(lien(debt)) }
}

pub fn state_output(state: AccountState) -> Output {
  Output {
    address: state_address(),
    value: assets.merge(ada(2_000_000), nft()),
    datum: InlineDatum(state),
    reference_script: None,
  }
}

pub fn state_input(state: AccountState) -> Input {
  Input { output_reference: state_ref, output: state_output(state) }
}

// ----------------------------------------------------------------- streams

/// A stream of `total` tUSD to this account over [0, 1000], recoverable by
/// the employer from 2000.
pub fn stream(total: Int) -> VestingDatum {
  VestingDatum {
    beneficiary: Script(own),
    locker: VerificationKey(employer),
    vesting: [VestedAsset { policy: stream_policy, name: stream_name, total }],
    start_time: 0,
    end_time: 1000,
    recovery_time: 2000,
  }
}

pub fn stream_output(datum: VestingDatum, held: Int) -> Output {
  Output {
    address: from_script(vesting_hash),
    value: assets.merge(ada(1_500_000), tusd(held)),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

pub fn stream_input(datum: VestingDatum, held: Int, index: Int) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
      output_index: index,
    },
    output: stream_output(datum, held),
  }
}

// ---------------------------------------------------------------- payments

/// A payment tagged with account `id`.
pub fn tagged(address: Address, value: Assets, id: ByteArray) -> Output {
  let tag: Data = id
  Output { address, value, datum: InlineDatum(tag), reference_script: None }
}

pub fn untagged(address: Address, value: Assets) -> Output {
  Output { address, value, datum: NoDatum, reference_script: None }
}

pub fn wallet_input(address: Address, value: Assets, index: Int) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"3333333333333333333333333333333333333333333333333333333333333333",
      output_index: index,
    },
    output: untagged(address, value),
  }
}

// ---------------------------------------------------------------- settings

pub fn params() -> Params {
  Params {
    paused: False,
    max_advance_bps: 5000,
    fee_bps: 200,
    stream_policy,
    stream_name,
  }
}

pub fn settings_input_under(policy: ByteArray, p: Params) -> Input {
  let current: Data = ProtocolSettings { params: p }
  Input {
    output_reference: OutputReference {
      transaction_id: #"4444444444444444444444444444444444444444444444444444444444444444",
      output_index: 0,
    },
    output: Output {
      address: from_script(policy),
      value: assets.merge(
        ada(2_000_000),
        assets.from_asset(policy, settings_token_name, 1),
      ),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

pub fn settings_input(p: Params) -> Input {
  settings_input_under(settings_policy, p)
}

// -------------------------------------------------------------------- time

/// Valid from `now` (inclusive) with no upper bound.
pub fn from(now: Int) -> ValidityRange {
  interval.after(now)
}
