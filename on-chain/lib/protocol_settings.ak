use adelanto/types.{Params}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

// This module only *reads* the Settings UTxO. The Settings validator itself is
// not compiled here and is not in blueprint/plutus.json: it ships precompiled in
// the `@contracts-library/meshjs` npm package, which the off-chain component
// uses to launch and update it (`just -f off-chain/Justfile settings-init`).
//
// Each Pay Account is bound to one Settings instance through its
// `settings_policy` / `settings_token_name` parameters.

/// The protocol-wide settings stored in the contracts-library Settings UTxO
/// (its datum's `current` field). A single-field record encodes as
/// `Constr(0, [Params])`, the shape the library's `settings_typed` validator
/// requires. See `spec/adelanto.md` §3.2.
pub type ProtocolSettings {
  params: Params,
}

/// Read the parameters from the transaction's reference input that holds the
/// settings NFT (contracts-library `get_settings_datum`). Fails if that
/// reference input is missing or malformed. `settings_policy` and
/// `settings_token_name` must come from validator parameters, never from a
/// datum or redeemer.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> Params {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect ProtocolSettings { params }: ProtocolSettings = datum.current
  params
}
