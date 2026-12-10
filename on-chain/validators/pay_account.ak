//// `pay_account`: a worker's Pay Account. See `spec/adelanto.md`.
////
//// One multivalidator, so one hash is the account NFT's policy, the state
//// UTxO's address, the stake credential that authorizes vesting claims
//// (withdraw-0, contracts-library authorization model) and the account id
//// that tags every payment the account requires.

use adelanto/rules
use adelanto/types.{
  AccountState, Claim, Lien, MintAction, Open, OpenAdvance, SpendAction,
  account_token_name,
}
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use contracts_library/withdraw_zero
use protocol_settings

validator pay_account(
  owner: VerificationKeyHash,
  seed: OutputReference,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  vesting_hash: ScriptHash,
) {
  /// Open the account (spec §8.1): spend the seed, mint exactly one NFT into
  /// a clean state UTxO with no lien, signed by the owner.
  mint(redeemer: MintAction, own: PolicyId, tx: Transaction) {
    let Open = redeemer
    expect list.any(tx.inputs, fn(input) { input.output_reference == seed })
    expect [Pair(name, 1)] = dict.to_pairs(assets.tokens(tx.mint, own))
    expect name == account_token_name
    expect list.has(tx.extra_signatories, owner)
    expect [state] = list.filter(tx.outputs, holds_nft(_, own))
    expect state.address == address.from_script(own)
    expect
      assets.without_lovelace(state.value) == assets.from_asset(
        own,
        account_token_name,
        1,
      )
    expect InlineDatum(data) = state.datum
    expect AccountState { lien: None, .. }: AccountState = data
    True
  }

  /// Run the rules of the state UTxO (spec §8.4–§8.7).
  spend(
    datum: Option<AccountState>,
    redeemer: SpendAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(state) = datum
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    expect Script(own) = own_input.output.address.payment_credential
    expect holds_nft(own_input.output, own)

    // The state continues: same address, same tokens, same owner address.
    expect [next] = list.filter(tx.outputs, holds_nft(_, own))
    expect next.address == own_input.output.address
    expect
      assets.without_lovelace(next.value) == assets.without_lovelace(
        own_input.output.value,
      )
    expect InlineDatum(next_data) = next.datum
    expect next_state: AccountState = next_data
    expect next_state.owner_address == state.owner_address

    let signed = fn(key) { list.has(tx.extra_signatories, key) }

    when redeemer is {
      Claim ->
        when state.lien is {
          None -> signed(owner) && next_state.lien == None
          Some(lien) -> {
            let claimed = rules.claimed(
              tx,
              vesting_hash,
              own,
              lien.policy,
              lien.name,
            )
            let repay = rules.repayment(claimed, lien.debt)
            let owner_signed = signed(owner)
            expect owner_signed || signed(lien.lender_key)
            expect
              rules.paid(
                tx.outputs,
                lien.lender_address,
                own,
                lien.policy,
                lien.name,
              ) >= repay
            let left = lien.debt - repay
            let expected = if left == 0 {
              None
            } else {
              Some(Lien { ..lien, debt: left })
            }
            expect next_state.lien == expected
            // Someone other than the owner built this claim: the owner's
            // share must reach them, tagged.
            owner_signed || and {
              // The lender spends nothing but the state, this account's
              // streams and its own key's UTxOs (so the withdraw-0 cannot
              // authorize any other contract that trusts Script(own)).
              list.all(
                tx.inputs,
                fn(input) {
                  input.output_reference == own_ref || rules.is_stream(
                    input.output,
                    vesting_hash,
                    own,
                  ) || input.output.address.payment_credential == VerificationKey(
                    lien.lender_key,
                  )
                },
              ),
              // The state's ada is not the lender's.
              assets.lovelace_of(next.value) >= assets.lovelace_of(
                own_input.output.value,
              ),
              // Every asset released goes to the owner, tagged, except the
              // repayment in the lien asset.
              list.all(
                assets.flatten(rules.released_value(tx, vesting_hash, own)),
                fn(entry) {
                  let (p, n, q) = entry
                  let need = if p == lien.policy && n == lien.name {
                    q - repay
                  } else {
                    q
                  }
                  rules.paid(tx.outputs, state.owner_address, own, p, n) >= need
                },
              ),
            }
          }
        }

      OpenAdvance { principal, lender_key, lender_address } -> {
        expect None = state.lien
        expect signed(owner) && signed(lender_key)
        let params = protocol_settings.read(
          tx,
          settings_policy,
          settings_token_name,
        )
        expect !params.paused
        expect principal > 0
        expect lender_address != state.owner_address
        expect Finite(now) = tx.validity_range.lower_bound.bound_type
        // The collateral cannot move in the transaction that values it.
        expect
          list.all(
            tx.inputs,
            fn(input) { !rules.is_stream(input.output, vesting_hash, own) },
          )
        let debt = rules.advance_debt(principal, params.fee_bps)
        expect
          rules.paid(
            tx.outputs,
            state.owner_address,
            own,
            params.stream_policy,
            params.stream_name,
          ) >= principal
        expect
          rules.within_limit(
            debt,
            params.max_advance_bps,
            rules.collateral(
              tx.reference_inputs,
              vesting_hash,
              own,
              owner,
              params.stream_policy,
              params.stream_name,
              now,
            ),
          )
        next_state.lien == Some(
          Lien {
            lender_key,
            lender_address,
            debt,
            policy: params.stream_policy,
            name: params.stream_name,
          },
        )
      }
    }
  }

  /// Vesting beneficiary authorizer (withdraw-0): passes only when the state
  /// UTxO is spent too, so `spend` decides every claim.
  withdraw(_redeemer: Data, account: Credential, tx: Transaction) {
    expect Script(own) = account
    list.any(tx.inputs, fn(input) { holds_nft(input.output, own) })
  }

  /// Only registering the stake credential is allowed (contracts-library
  /// `accept_registration`), so no one can deregister it and block claims.
  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

fn holds_nft(output: Output, own: PolicyId) -> Bool {
  assets.quantity_of(output.value, own, account_token_name) >= 1
}
