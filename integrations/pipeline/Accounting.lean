import Pipeline
import LeanAmmV2.Proofs.Reserves

/-! Source-level conditions for crediting an already funded swap. All
amounts in the conclusions are natural numbers, including sums above u64. -/
namespace Pipeline.Proofs

open LeanSVM LeanAmmV2

theorem exactCredit (b r l p x : UInt64) :
    coversCredit b r l p x = true ↔ r.toNat + l.toNat + p.toNat + x.toNat ≤ b.toNat := by
  simp only [coversCredit, Bool.and_eq_true, decide_eq_true_eq]
  constructor
  · rintro ⟨⟨⟨hr, hl⟩, hp⟩, hx⟩
    have er := UInt64.toNat_sub_of_le _ _ hr
    have el := UInt64.toNat_sub_of_le _ _ hl
    have ep := UInt64.toNat_sub_of_le _ _ hp
    have rbound := UInt64.le_iff_toNat_le.mp hr
    have lbound := UInt64.le_iff_toNat_le.mp hl
    have pbound := UInt64.le_iff_toNat_le.mp hp
    have lower := UInt64.le_iff_toNat_le.mp hx
    omega
  · intro h
    have hr : r ≤ b := UInt64.le_iff_toNat_le.mpr (by omega)
    have er := UInt64.toNat_sub_of_le _ _ hr
    have hl : l ≤ b - r := UInt64.le_iff_toNat_le.mpr (by omega)
    have el := UInt64.toNat_sub_of_le _ _ hl
    have hp : p ≤ b - r - l := UInt64.le_iff_toNat_le.mpr (by omega)
    have ep := UInt64.toNat_sub_of_le _ _ hp
    exact ⟨⟨⟨hr, hl⟩, hp⟩, UInt64.le_iff_toNat_le.mpr (by omega)⟩

/-- For an exact classic SPL transfer the new credit cannot conceal a
pre-existing deficit, even by one unit. -/
theorem noHiddenDeficit {b r l p x : UInt64} {before : Nat}
    (moved : b.toNat = before + x.toNat) :
    coversCredit b r l p x = true ↔ r.toNat + l.toNat + p.toNat ≤ before := by
  rw [exactCredit]
  omega

/-- Conditional on a successful arithmetic step, the input balance equals
the new input obligations plus the prior surplus, and the output reserve
covers the new reserve, payout and any output-side fees exactly. Actual
transfers and bookkeeping writes are outside this statement. -/
theorem prefundedBooks {ri ro x fee out ni no lp pf credited owed protocol : UInt64}
    {aToB : Bool} {s t : SvmState}
    (covered : coversCredit credited ri owed protocol x = true)
    (ok : swapStep ri ro 0 0 x fee (Fees.protocolRate fee) 0 (!aToB) s =
      .ok (out, ni, no, lp, pf) t) :
    let extra := credited.toNat - (ri.toNat + owed.toNat + protocol.toNat + x.toNat)
    credited.toNat = ni.toNat + owed.toNat + protocol.toNat +
      (if aToB then 0 else lp.toNat + pf.toNat) + extra ∧
    ro.toNat = no.toNat + out.toNat + (if aToB then lp.toNat + pf.toNat else 0) := by
  have h := (exactCredit ..).mp covered
  have hb := LeanAmmV2.Proofs.Reserves.swapStep_books ok
  cases aToB <;> simp at hb ⊢ <;> omega

#print axioms exactCredit
#print axioms noHiddenDeficit
#print axioms prefundedBooks
end Pipeline.Proofs
