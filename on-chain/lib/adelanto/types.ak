//// On-chain types of the Adelanto protocol. See `spec/adelanto.md` §3.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}

/// Protocol parameters, held in the contracts-library Settings instance.
pub type Params {
  /// Blocks new advances only. Claims never read Settings.
  paused: Bool,
  /// Largest debt as a share of the collateral, in basis points.
  max_advance_bps: Int,
  /// Fee added to the principal to form the debt, in basis points.
  fee_bps: Int,
  /// The asset streams and debts are denominated in ("" and "" for ada).
  stream_policy: PolicyId,
  stream_name: AssetName,
}

/// The Settings `current` value. A single-field record encodes as
/// `Constr 0 [Params]`, the only shape the library's `settings_typed`
/// validator accepts.
pub type AdelantoSettings {
  params: Params,
}

/// An open advance. The asset is pinned when the lien is opened, so a later
/// Settings change never changes what an open debt is measured in.
pub type Lien {
  lender_key: VerificationKeyHash,
  lender_address: Address,
  debt: Int,
  policy: PolicyId,
  name: AssetName,
}

/// Inline datum of the account's state UTxO.
pub type AccountState {
  owner_address: Address,
  lien: Option<Lien>,
}

/// `mint` redeemer. There is no burn: accounts are permanent.
pub type MintAction {
  Open
}

/// `spend` redeemer of the state UTxO.
pub type SpendAction {
  Claim
  OpenAdvance {
    principal: Int,
    lender_key: VerificationKeyHash,
    lender_address: Address,
  }
}

/// Asset name of the account NFT, under the account's own policy.
pub const account_token_name: AssetName = "account"
