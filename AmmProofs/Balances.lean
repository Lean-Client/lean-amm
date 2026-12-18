import AmmProofs.Open

/-!
# Balance checks for the five instruction postconditions

Fix the input and the walked accounts. Each postcondition determines a final
vault balance, so changing that word alone rules out the postcondition.
-/

namespace AmmProofs
open LeanSVM Kit LeanAmm

/-- Fixing the token program and slot number fixes both raw cursors and both
resolved programs, including when either slot is a duplicate. -/
theorem TokenSlots.unique {s : SvmState} {i : UInt8}
    {tp x y a b x' y' a' b' : AccountView}
    (h : TokenSlots s i tp x y a b) (h' : TokenSlots s i tp x' y' a' b') :
    x = x' ∧ y = y' ∧ a = a' ∧ b = b' := by
  obtain ⟨hx, ha, hy, hb⟩ := h
  obtain ⟨hx', ha', hy', hb'⟩ := h'
  rw [hx] at hx'; cases hx'
  rw [ha] at ha'; cases ha'
  rw [hy] at hy'; cases hy'
  rw [hb] at hb'; cases hb'
  exact ⟨rfl, rfl, rfl, rfl⟩

/-- Selecting a different creator after the opening cannot evade the layout. -/
theorem CreatorWalk.unique {s : SvmState} {pool a b a' b' : AccountView} {pid ix : Ptr}
    (h : CreatorWalk s pool pid ix a b) (h' : CreatorWalk s pool pid ix a' b') :
    a = a' ∧ b = b' := by
  obtain ⟨_, _, _, _, _, _, hc, hw⟩ := h
  obtain ⟨_, _, _, _, _, _, hc', hw'⟩ := h'
  rw [hc] at hc'
  cases hc'
  simpa using DistinctWalk.unique hw hw' rfl

theorem SwapDone.input_balance {s t : SvmState}
    {user pool auth vaultIn vaultOut userIn userOut : AccountView} {pid ix : Ptr}
    (h : SwapDone s t user pool auth vaultIn vaultOut userIn userOut pid ix) :
    (t.readU64 (vaultIn + 152)).toNat =
      (s.readU64 (vaultIn + 152)).toNat + (s.readU64 (ix + 2)).toNat := by
  obtain ⟨-, -, -, -, -, _, -, -, -, hbal, -⟩ := h
  exact hbal

theorem WithdrawDone.balance {s t : SvmState} {l : Liquidity} {ix : Ptr}
    (h : WithdrawDone s t l ix) :
    (t.readU64 (l.vaultA + 152)).toNat = (s.readU64 (l.vaultA + 152)).toNat -
      Math.payout (s.readU64 (ix + 1)).toNat (s.readU64 (l.pool.dataPtr + offResA)).toNat
        (s.readU64 (l.pool.dataPtr + offShares)).toNat := by
  obtain ⟨_, _, ha, -, -, -, -, -, -, -, -, -, -, -, hbal, -⟩ := h
  exact ha ▸ hbal

theorem DepositDone.balance {s t : SvmState} {l : Liquidity} {ix : Ptr}
    (h : DepositDone s t l ix) :
    let a := (s.readU64 (ix + 1)).toNat
    let b := (s.readU64 (ix + 9)).toNat
    let rA := (s.readU64 (l.pool.dataPtr + offResA)).toNat
    let rB := (s.readU64 (l.pool.dataPtr + offResB)).toNat
    let supply := s.readU64 (l.pool.dataPtr + offShares)
    (t.readU64 (l.vaultA + 152)).toNat = (s.readU64 (l.vaultA + 152)).toNat +
      (if supply = 0 then a else Math.cost (Math.sharesFor a b rA rB supply.toNat) rA supply.toNat) := by
  dsimp only
  rcases h with ⟨hz, -, -, ht⟩ | ⟨hn, _, _, _, _, _, _, hs, ha, -, -, -, -, -, -, -, -, -, ht⟩
  · rw [ite_eq_left hz]
    exact ht.2.2.1
  · rw [ite_eq_right hn, ← hs, ← ha]
    exact ht.2.2.1

theorem CurveDone.balance {s t : SvmState}
    {pool auth mintA mintB vaultA vaultB sysProg tokenProg progA progB creator creatorA : AccountView} {pid ix : Ptr}
    (h : CurveDone s t pool auth mintA mintB vaultA vaultB sysProg tokenProg progA progB creator creatorA pid ix) :
    (t.readU64 (vaultA + 152)).toNat =
      (s.readU64 (vaultA + 152)).toNat + (s.readU64 (ix + 12)).toNat := by
  obtain ⟨_, -, -, -, -, -, -, -, hbal, -⟩ := h
  exact hbal

theorem OpenDone.balance {s t : SvmState}
    {pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 : AccountView} {pid ix : Ptr}
    (h : OpenDone s t pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB pid ix true)
    (layout : OpenLayout s pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA0 progB0 true) :
    t.readU64 (vaultA + 152) = 0 := by
  obtain ⟨-, -, -, -, -, -, -, -, -, -, -, -, hz, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, frame, -⟩ := h
  obtain ⟨-, above, spaced, -⟩ := layout
  obtain ⟨lo, hi⟩ := above vaultA (by simp)
  simp only [ite_true, List.cons_append, List.nil_append, Spaced] at spaced
  obtain ⟨d1, d2, d3, d4, -⟩ := spaced
  rw [← hz]
  apply readU64_congr
  intro k hk
  apply frame
  · right; fr_omega
  · right; fr_omega

end AmmProofs
