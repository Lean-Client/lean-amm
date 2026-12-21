import LeanAmmV2.Proofs.Steps

namespace LeanAmmV2.Review
open LeanSVM LeanAmm.Verify LeanAmmV2.Proofs

/-- A successful source swap preserves or increases the product of the
real plus virtual reserves, whether the fee is charged on input or output.
Both the sums and the products are taken in natural numbers. -/
theorem curve {ri ro vi vo net fee proto comp out ni no lp pf : UInt64}
    {onInput : Bool} {s t : SvmState}
    (ok : swapStep ri ro vi vo net fee proto comp onInput s = .ok (out, ni, no, lp, pf) t) :
    (ri.toNat + vi.toNat) * (ro.toNat + vo.toNat) ≤
      (ni.toNat + vi.toNat) * (no.toNat + vo.toNat) := by
  unfold swapStep at ok
  obtain ⟨ei, _, addIn, next⟩ := bind_ok ok
  obtain ⟨eo, _, addOut, next⟩ := bind_ok next
  obtain ⟨_, _, guard, body⟩ := bind_ok next
  have input := (checkedAdd64_ok addIn).1
  have output := (checkedAdd64_ok addOut).1
  have h := (require_ok guard).1
  simp only [Bool.and_eq_true, decide_eq_true_eq] at h
  have bound : comp.toNat ≤ 10000 := UInt64.le_iff_toNat_le.mp h.2
  rw [← input, ← output]
  cases onInput
  · obtain ⟨_, _, _, _, _, _, _, _, _, hi, ho, _, _, product⟩ :=
      swapOut_ok ri ro ei eo net fee proto comp _ t out ni no lp pf bound body
    have left : ei.toNat + net.toNat = ni.toNat + vi.toNat := by omega
    have right : eo.toNat - (ro.toNat - no.toNat) = no.toNat + vo.toNat := by omega
    rw [left, right] at product
    exact product
  · obtain ⟨_, _, small, _, _, share, fees, hi, ho, _, _, product⟩ :=
      swapIn_ok ri ro ei eo net fee proto comp _ t out ni no lp pf bound body
    have left : ei.toNat + (ni.toNat - ri.toNat) = ni.toNat + vi.toNat := by omega
    have right : eo.toNat - out.toNat = no.toNat + vo.toNat := by omega
    rw [left, right] at product
    exact product

end LeanAmmV2.Review
