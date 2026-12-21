# Review AMM v2 source promises

Start with [the eight statements](Promises.lean) and the source functions they call. The [proof bindings](PromiseProofs.lean) and [product proof](Curve.lean) can change independently. Lean checks them again on every [extension replay](README.md#replay).

These statements concern individual Lean functions in the [pinned release snapshot](README.md#replay). A successful helper call is an explicit assumption where applicable. No claim here establishes that every transaction succeeds, that the deployed binary refines the whole source, or that an external token program or hook behaves in a particular way. The [settlement proofs](README.md#ordinary-swap-execution) have separate execution assumptions.

## What gets checked

Each row has a universal theorem and an example. The theorem must hold for every input and result satisfying the premise. The example must satisfy **that same premise** and exercise a specified case. A claim such as “every successful withdrawal respects the minimum” would be vacuously true if withdrawals always failed. Lean must also exhibit a successful withdrawal with positive minimums and rounding.

| Field | Claim | Required example |
| --- | --- | --- |
| `rates` | Given the arguments to `lpRate`, the total is at most 890 million parts per billion. The protocol share follows the stated piecewise rule and fits within that total. | A positive variable component and a total above 1%. |
| `feeOnInput` | Input reserve plus separate fees accounts for the old reserve and net input. The output reserve decreases by the payout. The effective product cannot decrease. | Nonzero virtual reserves, payout, LP and protocol fees, and a partial compounding setting. |
| `feeOnOutput` | The input reserve receives the net input. The payout and separate fees come out of the output reserve. The same product bound holds. | The same conditions, with the fee charged on output. |
| `deposit` | The minted amount is positive and meets the minimum. Payments fit the deposited amounts and cover the new shares on each side. | Positive minimum and unused input on side A. |
| `withdrawal` | Each output equals the proportional share rounded down, fits the reserve and meets its specified minimum. | Positive minimums and a fractional share on side A. |
| `locking` | The amounts added to both locks come out of free liquidity. A new vesting amount requires no existing vesting balance. | Add permanent and vesting liquidity in one step. |
| `vesting` | If the initial sum fits a machine word, the remaining vesting amount cannot increase and the sum of free and vesting liquidity stays constant. | Release some liquidity and leave some locked. |
| `adjustment` | The adjustment guard requires enabled adjustments, zero permanent pool liquidity, an unlocked position and its free amount equal to total liquidity. | A pool with positive liquidity. |

## Follow a swap proof

The product is the input reserve plus its virtual offset, multiplied by the output reserve plus its virtual offset. The offsets are held fixed across a single `swapStep`. All additions and products in the statement use natural numbers. An overflowing machine multiplication cannot satisfy the comparison by wrapping.

Both examples start with 10,000 and 20,000 real units, 1,000 and 2,000 virtual units, 2,000 net input, a 1% fee and 50% LP fee compounding.

| Fee side | Payout | Final real reserves | LP fee outside reserves | Protocol fee |
| --- | ---: | ---: | ---: | ---: |
| Input | 3,355 | 11,987 and 16,645 | 8 | 5 |
| Output | 3,350 | 12,000 and 16,628 | 13 | 9 |

In the first row, 11,987 + 8 + 5 = 12,000. In the second, 16,628 + 3,350 + 13 + 9 = 20,000. The source step prices what reaches the vault. Additional token transfer fees can change the wallet amounts.

[The product theorem](Curve.lean) extracts the successful checked additions and compounding limit from `swapStep`, then applies the two fee-side lemmas in the snapshot. [The bindings](PromiseProofs.lean) combine that theorem with the existing reserve accounting proof. `Swap.accept` takes the total fee rate as an input and computes the protocol rate with `Fees.protocolRate`. The separate `rates` promise covers `lpRate`. Selection of the base and variable fee inputs by the instruction remains outside these statements.

## Replay and review changes

Use the [full replay](README.md#replay) first. To iterate after building the snapshot, stay in its directory and keep the same `extension` path.

```sh
LEAN_NUM_THREADS=4 nice -n 19 lake --no-cache env sh "$extension/check-promises.sh"
LEAN_NUM_THREADS=4 nice -n 19 lake --no-cache env sh "$extension/test-promises.sh"
```

The first command pins the source manifest, checks its files and the declaration fingerprint, then recompiles the declarations and proofs. [The checker](CheckPromises.lean) requires the eight named fields, their paired proof and example types, and a theorem of the full bundle in the proof module. It checks the declaration module imports only the program beyond Lean’s prelude. It rejects new axiom declarations and dependencies outside `propext`, `Classical.choice` and `Quot.sound` across all three modules, including private helpers and generated declarations.

The second command runs six negative controls in temporary copies. They change the rate cap, delete a claim and its proof, replace a field with `True`, import proofs into the statements, add a private axiom, and replace a swap example with a valid swap that skips the requested edge case.

For proof-only changes, keep [the declarations](Promises.lean), [their fingerprint](PROMISES.sha256) and the checker fixed. Changes to the meaning of a claim require human review of the predicates, examples, called source functions and assumptions. Update the fingerprint only after that review. A checksum alone cannot establish the quality of a statement, or prevent someone changing the checker as well. Run untrusted Lean only in an isolated checker.

## Adding a claim

1. Put the case data and predicates in [Promises.lean](Promises.lean). Start with the call, its inputs and the success condition. Keep the desired conclusion out of the premise.
2. Choose a case that would expose a mistake, such as a fee on the opposite side or a nonintegral withdrawal. Add a field of type `Checked accept claim exercise` to `AllPromises` and the corresponding name to the reviewed list in [CheckPromises.lean](CheckPromises.lean).
3. Implement both obligations in [PromiseProofs.lean](PromiseProofs.lean). A proof author can work against the fixed statement. An example that merely supplies an unrelated inhabited type cannot discharge the witness.
4. Review the statement and dependencies, refresh `PROMISES.sha256` with `sha256sum Promises.lean > PROMISES.sha256` in this directory, and rerun both checks. Keep changes to the checker visible for separate review.

This workflow adapts the [Percolator Core approach](https://github.com/aeyakovenko/percolator-lean/blob/main/Percolator/Core/AUDIT.md) of separating statements, examples and proof implementations. The AMM uses its pinned Lean runtime and unchanged on-chain code.
