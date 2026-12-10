//// Pure accounting rules of a Pay Account. See `spec/adelanto.md` §3.5.
////
//// The vesting math and the bundle check are the contracts-library's own
//// (`contracts_library/vesting/linear`), so collateral is valued exactly as
//// the vesting validator will release it.

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use contracts_library/vesting/linear.{bundle_well_formed, vested_quantity}
use contracts_library/vesting/types.{VestingDatum} as vesting_types

/// The vesting datum of `output` if it is a stream of account `own`: at the
/// vesting script's payment credential, with an inline `VestingDatum` whose
/// beneficiary is `Script(own)`. Anything else is not a stream of this account.
pub fn stream_datum(
  output: Output,
  vesting_hash: ScriptHash,
  own: ScriptHash,
) -> Option<VestingDatum> {
  if output.address.payment_credential == Script(vesting_hash) {
    when output.datum is {
      InlineDatum(data) ->
        if data is datum: VestingDatum {
          if datum.beneficiary == Script(own) {
            Some(datum)
          } else {
            None
          }
        } else {
          None
        }
      _ -> None
    }
  } else {
    None
  }
}

/// Is `output` a stream of account `own`?
pub fn is_stream(
  output: Output,
  vesting_hash: ScriptHash,
  own: ScriptHash,
) -> Bool {
  stream_datum(output, vesting_hash, own) != None
}

/// Total of asset `(policy, name)` held by the streams of `own` among `outputs`.
pub fn stream_total(
  outputs: List<Output>,
  vesting_hash: ScriptHash,
  own: ScriptHash,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, acc) {
      if is_stream(output, vesting_hash, own) {
        acc + assets.quantity_of(output.value, policy, name)
      } else {
        acc
      }
    },
  )
}

/// How much of `(policy, name)` left the streams of `own` in `tx`, measured
/// per stream instance: the spent streams are grouped by `(address, datum)`,
/// and each group releases what it held minus what outputs with that exact
/// address and datum hold, never less than 0. The vesting validator keeps a
/// spent stream's remainder in such an output (its continuation).
///
/// Counting per instance, capped at what each instance held, means value put
/// into some other stream can never offset a release: neither a new stream,
/// nor a copy of a stream the claimer spends and can cancel themselves.
pub fn claimed(
  tx: Transaction,
  vesting_hash: ScriptHash,
  own: ScriptHash,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  let spent = tx.inputs
    |> list.map(fn(input) { input.output })
    |> list.filter(is_stream(_, vesting_hash, own))
  // One group per distinct (address, datum) instance among the spent streams.
  let keys = list.unique(list.map(spent, fn(o) { (o.address, o.datum) }))
  list.foldl(
    keys,
    0,
    fn(key, acc) {
      let (address, datum) = key
      let same = fn(o: Output) { o.address == address && o.datum == datum }
      let qty = fn(os: List<Output>) {
        list.foldl(
          list.filter(os, same),
          0,
          fn(o, n) { n + assets.quantity_of(o.value, policy, name) },
        )
      }
      let out_of_group = qty(spent) - qty(tx.outputs)
      // An instance can be credited with at most what it held: adding value
      // to it (or to a re-created copy of it) never offsets another release.
      if out_of_group > 0 {
        acc + out_of_group
      } else {
        acc
      }
    },
  )
}

/// Every asset released by the spent streams of `own`, per (address, datum)
/// instance, counting only positive outflows (same capping as `claimed`).
pub fn released_value(
  tx: Transaction,
  vesting_hash: ScriptHash,
  own: ScriptHash,
) -> Assets {
  let spent = tx.inputs
    |> list.map(fn(input) { input.output })
    |> list.filter(is_stream(_, vesting_hash, own))
  let keys = list.unique(list.map(spent, fn(o) { (o.address, o.datum) }))
  list.foldl(
    keys,
    assets.zero,
    fn(key, acc) {
      let (address, datum) = key
      let same = fn(o: Output) { o.address == address && o.datum == datum }
      let total = fn(os: List<Output>) {
        list.foldl(
          list.filter(os, same),
          assets.zero,
          fn(o, v) { assets.merge(v, o.value) },
        )
      }
      let diff = assets.merge(total(spent), assets.negate(total(tx.outputs)))
      assets.reduce(
        diff,
        acc,
        fn(p, n, q, a) {
          if q > 0 {
            assets.add(a, p, n, q)
          } else {
            a
          }
        },
      )
    },
  )
}

/// The tag every payment required by account `own` must carry: an inline
/// datum holding the account id. It stops one output from paying for two
/// accounts (double satisfaction).
pub fn tag(own: ScriptHash) -> Data {
  let id: Data = own
  id
}

/// Total of `(policy, name)` paid to `address` in outputs tagged for `own`.
pub fn paid(
  outputs: List<Output>,
  address: Address,
  own: ScriptHash,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  let tagged = InlineDatum(tag(own))
  list.foldl(
    outputs,
    0,
    fn(output, acc) {
      if output.address == address && output.datum == tagged {
        acc + assets.quantity_of(output.value, policy, name)
      } else {
        acc
      }
    },
  )
}

/// What a stream can still release of `(policy, name)` from `now` on: the
/// smaller of what its schedule has left (library `vested_quantity`) and what
/// the UTxO really holds. The vesting contract does not check the datum's
/// totals against the locked value, so the datum alone can overstate it.
pub fn stream_remaining(
  datum: VestingDatum,
  value: Assets,
  policy: PolicyId,
  name: AssetName,
  now: Int,
) -> Int {
  let total = when
    list.find(
      datum.vesting,
      fn(asset) { asset.policy == policy && asset.name == name },
    )
  is {
    Some(asset) -> asset.total
    None -> 0
  }
  let left = total - vested_quantity(
    total,
    datum.start_time,
    datum.end_time,
    now,
  )
  let held = assets.quantity_of(value, policy, name)
  if left < held {
    left
  } else {
    held
  }
}

/// Can this stream back an advance? Its schedule and bundle must be claimable
/// (a malformed one is locked forever), and its locker must not be the owner,
/// who could otherwise recover it after `recovery_time` around the lien.
pub fn eligible_stream(datum: VestingDatum, owner: VerificationKeyHash) -> Bool {
  datum.start_time < datum.end_time && bundle_well_formed(datum.vesting) && datum.locker != VerificationKey(
    owner,
  )
}

/// Collateral of account `own` at `now`: the sum of `stream_remaining` over
/// the eligible streams of `own` among the reference inputs.
pub fn collateral(
  reference_inputs: List<Input>,
  vesting_hash: ScriptHash,
  own: ScriptHash,
  owner: VerificationKeyHash,
  policy: PolicyId,
  name: AssetName,
  now: Int,
) -> Int {
  list.foldl(
    reference_inputs,
    0,
    fn(input, acc) {
      when stream_datum(input.output, vesting_hash, own) is {
        Some(datum) ->
          if eligible_stream(datum, owner) {
            acc + stream_remaining(datum, input.output.value, policy, name, now)
          } else {
            acc
          }
        None -> acc
      }
    },
  )
}

/// What a claim released to be shared out. A negative `claimed` (value added
/// to streams in the same transaction) releases nothing.
pub fn released(claimed: Int) -> Int {
  if claimed > 0 {
    claimed
  } else {
    0
  }
}

/// What a claim must repay: everything released, up to the debt.
pub fn repayment(claimed: Int, debt: Int) -> Int {
  let c = released(claimed)
  if c < debt {
    c
  } else {
    debt
  }
}

/// The debt of an advance: principal plus the fee, rounded up so the lender
/// is never short of the fee.
pub fn advance_debt(principal: Int, fee_bps: Int) -> Int {
  // `/` floors, so ceil(x / y) = 0 - (0 - x) / y for y > 0.
  let fee = 0 - ( 0 - principal * fee_bps ) / 10000
  principal + fee
}

/// Is `debt` within `max_advance_bps` of `collateral`?
pub fn within_limit(debt: Int, max_advance_bps: Int, collateral: Int) -> Bool {
  debt * 10000 <= max_advance_bps * collateral
}
