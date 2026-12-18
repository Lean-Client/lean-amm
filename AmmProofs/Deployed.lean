import AmmProofs.Summary
import AmmSpec.Amm.AmmFinal

/-!
# A run of the deployed bytes that exits with 0 is a successful run of the source

`bytecode_succeeds` joins `Spec.Amm.amm_refines_cpi` with `nz_entry`: a run of the build's instruction words
(`Spec.Built.lean_amm`, from `build/lean_amm.so`, sha256 `c4f6e7e8…cfb48a`) that exits with 0 corresponds to a run of
`LeanAmm.entrypoint` that succeeds and leaves every byte from `inputStart` up as the build did. Its assumptions are
`amm_refines_cpi`'s: the input is one `AmmIx` lists, and the runtime's handling of calls has the three properties
stated in `AmmSpec/Amm/AmmFinal.lean`. It assumes nothing about what the called programs do.

`nz_entry`: the source never fails with code 0 (every error it raises is a nonzero constant, or the nonzero code of
a failed call), so code 0 means the source succeeded. Proven here by walking the source, `LeanAmm.entrypoint` and
every function it calls (`NZ`, `nz_basic`).

`bytecode_ok` adds `entrypoint_ok`'s conclusion, `EntrypointDone`, under the token and System programs' specs
(`AmmProofs/Summary.lean`). This identifies the walked accounts. The funds statements additionally need
the layout and mint conditions for those accounts. The token spec
(`Kit.TransferCheckedSpecFor`) is not met by the real SPL Token program, which accepts transfers signed by a
delegate and from an account to itself, and moves lamports for native accounts (the kit's Kit/Token.lean).

A deployed program is covered when its bytes are this build's (`make onchain PROGRAM=<address>`).
-/

namespace AmmProofs.Deployed

open LeanSVM

/-- A computation that never fails with code 0: Solana reads an exit code of 0 as success, so a source run that
"failed" with 0 would be a success that `entrypoint_ok` does not describe. -/
def NZ {α : Type} (m : SolanaM α) : Prop := ∀ s c s', m s = .err c s' → c ≠ 0

theorem nz_def {α : Type} {m : SolanaM α} : NZ m ↔ ∀ s c s', m s = .err c s' → c ≠ 0 := Iff.rfl

theorem nz_bind {α β : Type} {m : SolanaM α} {f : α → SolanaM β} (hm : NZ m) (hf : ∀ a, NZ (f a)) :
    NZ (m >>= f) := by
  intro s c s' h
  show c ≠ 0
  change (match m s with | .ok a s' => f a s' | .err c s' => .err c s') = _ at h
  split at h
  · exact hf _ _ _ _ h
  · rename_i e; cases h; exact hm _ _ _ e

theorem nz_pure {α : Type} (a : α) : NZ (pure a : SolanaM α) := fun _ _ _ h => by cases h
theorem nz_spure {α : Type} (a : α) : NZ (SolanaM.pure a) := fun _ _ _ h => by cases h
theorem nz_fail {α : Type} {c : UInt64} (hc : c ≠ 0) : NZ (SolanaM.fail c : SolanaM α) :=
  fun _ _ _ h => by cases h; exact hc
theorem nz_require {b : Bool} {c : UInt64} (hc : c ≠ 0) : NZ (SolanaM.require b c) := by
  intro s c' s' h; unfold SolanaM.require at h; split at h
  · cases h
  · cases h; exact hc
theorem nz_require_rc (rc : UInt64) : NZ (SolanaM.require (rc == 0) rc) := by
  intro s c' s' h; unfold SolanaM.require at h; split at h
  · cases h
  · rename_i hr; cases h; intro e; subst e; exact hr rfl
theorem nz_ite {α : Type} {p : Prop} [Decidable p] {a b : SolanaM α} (ha : NZ a) (hb : NZ b) :
    NZ (if p then a else b) := by split <;> assumption
theorem nz_dite {α : Type} {p : Prop} [Decidable p] {a : p → SolanaM α} {b : ¬p → SolanaM α}
    (ha : ∀ h, NZ (a h)) (hb : ∀ h, NZ (b h)) : NZ (if h : p then a h else b h) := by
  split
  · exact ha _
  · exact hb _
theorem nz_of_ok {α : Type} {m : SolanaM α} (h : ∀ s, ∃ a s', m s = .ok a s') : NZ m := by
  intro s c s' e; obtain ⟨a, t, e'⟩ := h s; rw [e'] at e; cases e

theorem nz_rawLoadU8 (p : Ptr) : NZ (rawLoadU8 p) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_rawLoadU16 (p : Ptr) : NZ (rawLoadU16 p) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_rawLoadU32 (p : Ptr) : NZ (rawLoadU32 p) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_rawLoadU64 (p : Ptr) : NZ (rawLoadU64 p) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_rawStoreU8 (p : Ptr) (v : UInt8) : NZ (rawStoreU8 p v) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_rawStoreU16 (p : Ptr) (v : UInt16) : NZ (rawStoreU16 p v) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_rawStoreU32 (p : Ptr) (v : UInt32) : NZ (rawStoreU32 p v) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_rawStoreU64 (p : Ptr) (v : UInt64) : NZ (rawStoreU64 p v) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_rawStackAlloc (n : UInt64) : NZ (rawStackAlloc n) := nz_of_ok fun _ => ⟨_, _, rfl⟩
theorem nz_sysMemcpy (a b c : UInt64) : NZ (sysMemcpy a b c) := by
  apply nz_of_ok; intro s; unfold sysMemcpy; exact ⟨_, _, rfl⟩
theorem nz_sysMemcmp (a b c d : UInt64) : NZ (sysMemcmp a b c d) := by
  apply nz_of_ok; intro s; unfold sysMemcmp; exact ⟨_, _, rfl⟩
theorem nz_sysInvoke (a b c d e : UInt64) : NZ (sysInvokeSignedC a b c d e) := by
  apply nz_of_ok; intro s; unfold sysInvokeSignedC; split
  · exact ⟨_, _, rfl⟩
  · dsimp only; split <;> exact ⟨_, _, rfl⟩

theorem nz_loadU8 (p o : UInt64) : NZ (loadU8 p o) := nz_rawLoadU8 _
theorem nz_storeU8 (p o : UInt64) (v : UInt8) : NZ (storeU8 p o v) := nz_rawStoreU8 _ _
theorem nz_loadU16 (p o : UInt64) : NZ (loadU16 p o) := nz_rawLoadU16 _
theorem nz_storeU16 (p o : UInt64) (v : UInt16) : NZ (storeU16 p o v) := nz_rawStoreU16 _ _
theorem nz_loadU32 (p o : UInt64) : NZ (loadU32 p o) := nz_rawLoadU32 _
theorem nz_storeU32 (p o : UInt64) (v : UInt32) : NZ (storeU32 p o v) := nz_rawStoreU32 _ _
theorem nz_loadU64 (p o : UInt64) : NZ (loadU64 p o) := nz_rawLoadU64 _
theorem nz_storeU64 (p o : UInt64) (v : UInt64) : NZ (storeU64 p o v) := nz_rawStoreU64 _ _
theorem nz_stackAlloc (n : UInt64) : NZ (stackAlloc n) := nz_rawStackAlloc _

theorem nz_numAccounts (p : Ptr) : NZ (Input.numAccounts p) := nz_rawLoadU64 _
theorem nz_skipAccounts (c r : UInt64) : NZ (Input.skipAccounts c r) :=
  nz_of_ok fun s => ⟨_, _, Spec.skipAccounts_eq' s c r⟩

-- (so that `intro` in `nz_basic` does not unfold it)
attribute [irreducible] NZ

/-- Walk a computation down to its loads, stores, calls and checks: every `require` and `fail` has a nonzero
code, every failed call returns its nonzero code. -/
syntax "nz_basic" : tactic
set_option hygiene false in
macro_rules
  | `(tactic| nz_basic) => `(tactic| repeat' (first
      | intro _
      | with_reducible exact nz_rawLoadU8 _ | with_reducible exact nz_rawLoadU16 _
      | with_reducible exact nz_rawLoadU32 _ | with_reducible exact nz_rawLoadU64 _
      | with_reducible exact nz_rawStoreU8 _ _ | with_reducible exact nz_rawStoreU16 _ _
      | with_reducible exact nz_rawStoreU32 _ _ | with_reducible exact nz_rawStoreU64 _ _
      | with_reducible exact nz_rawStackAlloc _ | with_reducible exact nz_sysMemcpy _ _ _
      | with_reducible exact nz_sysMemcmp _ _ _ _ | with_reducible exact nz_sysInvoke _ _ _ _ _
      | with_reducible apply nz_loadU8 | with_reducible apply nz_loadU16 | with_reducible apply nz_loadU32
      | with_reducible apply nz_loadU64 | with_reducible apply nz_storeU8 | with_reducible apply nz_storeU16
      | with_reducible apply nz_storeU32 | with_reducible apply nz_storeU64 | with_reducible apply nz_stackAlloc
      | with_reducible apply nz_numAccounts | with_reducible apply nz_skipAccounts
      | with_reducible exact nz_pure _ | with_reducible exact nz_spure _
      | with_reducible exact nz_require_rc _
      | (with_reducible apply nz_require; decide)
      | (with_reducible apply nz_fail; decide)
      | with_reducible apply nz_pubkeyEq
      | with_reducible apply nz_pubkeyCopy
      | with_reducible apply nz_nextCursor
      | with_reducible apply nz_checkSystemProg
      | with_reducible apply nz_checkTokenProg
      | with_reducible apply nz_checkTokenOr2022Prog
      | with_reducible apply nz_systemAllocateSigned
      | with_reducible apply nz_tokenTransferChecked
      | with_reducible apply nz_tokenTransferCheckedSigned
      | with_reducible apply nz_tokenMintToSigned
      | with_reducible apply nz_tokenBurn
      | with_reducible apply nz_mulDiv64
      | with_reducible apply nz_mulDiv64Ceil
      | with_reducible apply nz_checkedAdd64
      | with_reducible apply nz_parseIxOnly
      | with_reducible apply nz_tokenProgramAt
      | with_reducible apply nz_checkMint
      | with_reducible apply nz_checkVault
      | with_reducible apply nz_checkLpMint
      | with_reducible apply nz_checkPool
      | with_reducible apply nz_requireRecorded
      | with_reducible apply nz_nextDistinct
      | with_reducible apply nz_swapStep
      | with_reducible apply nz_depositStep
      | with_reducible apply nz_withdrawStep
      | with_reducible apply nz_openCore
      | with_reducible apply nz_liquidityAccounts
      | with_reducible apply nz_openPool
      | with_reducible apply nz_openCurve
      | with_reducible apply nz_deposit
      | with_reducible apply nz_withdraw
      | with_reducible apply nz_swap
      | with_reducible apply nz_ext
      | (simp only [AccountView.dataLen, AccountView.isSigner, AccountView.isWritable, AccountView.isExecutable,
          AccountView.lamports, AccountView.readDataU8, AccountView.readDataU32, AccountView.readDataU64])
      | apply nz_bind
      | apply nz_ite
      | apply nz_dite
      | split))

theorem nz_ext_aux : ∀ (n : Nat) (fuel : UInt64), fuel.toNat = n → ∀ data off stop,
    NZ (LeanAmm.extensionsHarmless data off stop fuel) := by
  intro n
  induction n with
  | zero =>
    intro fuel hf data off stop
    have : fuel = 0 := UInt64.toNat_inj.mp (by simpa using hf)
    subst this
    rw [LeanAmm.extensionsHarmless]; simp only [dite_true]; exact nz_pure _
  | succ n ih =>
    intro fuel hf data off stop
    have h0 : fuel ≠ 0 := by intro e; subst e; simp at hf
    have hf' : (fuel - 1).toNat = n := by
      rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
    rw [LeanAmm.extensionsHarmless]; simp only [h0, dite_false]
    nz_basic
    all_goals exact ih _ hf' _ _ _

theorem nz_ext (data off stop fuel : UInt64) : NZ (LeanAmm.extensionsHarmless data off stop fuel) :=
  nz_ext_aux _ fuel rfl data off stop

theorem nz_pubkeyEq (a b : Ptr) : NZ (pubkeyEq a b) := by unfold pubkeyEq; nz_basic
theorem nz_pubkeyCopy (a b : Ptr) : NZ (pubkeyCopy a b) := by unfold pubkeyCopy; nz_basic
theorem nz_nextCursor (a : AccountView) : NZ (AccountView.nextCursor a) := by unfold AccountView.nextCursor; nz_basic
theorem nz_checkSystemProg (a : AccountView) : NZ (CPI.checkSystemProg a) := by unfold CPI.checkSystemProg; nz_basic
theorem nz_checkTokenProg (a : AccountView) : NZ (CPI.checkTokenProg a) := by unfold CPI.checkTokenProg; nz_basic
theorem nz_checkTokenOr2022Prog (a : AccountView) : NZ (CPI.checkTokenOr2022Prog a) := by unfold CPI.checkTokenOr2022Prog; nz_basic
theorem nz_checkedAdd64 (a b : UInt64) : NZ (checkedAdd64 a b) := by unfold checkedAdd64; nz_basic
theorem nz_mulDiv64 (a b c : UInt64) : NZ (Math.mulDiv64 a b c) := by unfold Math.mulDiv64; nz_basic
theorem nz_mulDiv64Ceil (a b c : UInt64) : NZ (Math.mulDiv64Ceil a b c) := by unfold Math.mulDiv64Ceil; nz_basic
theorem nz_parseIxOnly (a : Ptr) : NZ (Input.parseIxOnly a) := by unfold Input.parseIxOnly; nz_basic

theorem nz_tokenProgramAt (a : AccountView) (i1 : UInt8) (a1 : AccountView) (i2 : UInt8) (a2 : AccountView) : NZ (LeanAmm.tokenProgramAt a i1 a1 i2 a2) := by unfold LeanAmm.tokenProgramAt; nz_basic
theorem nz_systemAllocateSigned (a b : AccountView) (sp : UInt64) (t : UInt32) (k : Ptr) (bump : UInt8) : NZ (CPI.systemAllocateSigned a b sp t k bump) := by unfold CPI.systemAllocateSigned; nz_basic
theorem nz_tokenTransferChecked (a b c d e : AccountView) (amt : UInt64) (dec : UInt8) : NZ (CPI.tokenTransferChecked a b c d e amt dec) := by unfold CPI.tokenTransferChecked; nz_basic
theorem nz_tokenTransferCheckedSigned (a b c d e : AccountView) (amt : UInt64) (dec : UInt8) (t : UInt32) (k : Ptr) (bump : UInt8) : NZ (CPI.tokenTransferCheckedSigned a b c d e amt dec t k bump) := by unfold CPI.tokenTransferCheckedSigned; nz_basic
theorem nz_tokenMintToSigned (a b c d : AccountView) (amt : UInt64) (t : UInt32) (k : Ptr) (bump : UInt8) : NZ (CPI.tokenMintToSigned a b c d amt t k bump) := by unfold CPI.tokenMintToSigned; nz_basic
theorem nz_tokenBurn (a b c d : AccountView) (amt : UInt64) : NZ (CPI.tokenBurn a b c d amt) := by unfold CPI.tokenBurn; nz_basic
theorem nz_checkMint (a b : AccountView) : NZ (LeanAmm.checkMint a b) := by unfold LeanAmm.checkMint; nz_basic
theorem nz_checkVault (a b c d : AccountView) : NZ (LeanAmm.checkVault a b c d) := by unfold LeanAmm.checkVault; nz_basic
theorem nz_checkLpMint (a b c : AccountView) : NZ (LeanAmm.checkLpMint a b c) := by unfold LeanAmm.checkLpMint; nz_basic
theorem nz_checkPool (a : AccountView) (p : Ptr) : NZ (LeanAmm.checkPool a p) := by unfold LeanAmm.checkPool; nz_basic
theorem nz_requireRecorded (a b : AccountView) (o : UInt64) : NZ (LeanAmm.requireRecorded a b o) := by unfold LeanAmm.requireRecorded; nz_basic
theorem nz_nextDistinct (a : AccountView) : NZ (LeanAmm.nextDistinct a) := by unfold LeanAmm.nextDistinct; nz_basic
theorem nz_swapStep (a b c d : UInt64) (f : UInt16) : NZ (LeanAmm.swapStep a b c d f) := by unfold LeanAmm.swapStep; nz_basic
theorem nz_depositStep (a b c d e f : UInt64) : NZ (LeanAmm.depositStep a b c d e f) := by unfold LeanAmm.depositStep; nz_basic
theorem nz_withdrawStep (a b c d e f : UInt64) : NZ (LeanAmm.withdrawStep a b c d e f) := by unfold LeanAmm.withdrawStep; nz_basic
theorem nz_openCore (a : AccountView) (p i : Ptr) (w : Bool) : NZ (LeanAmm.openCore a p i w) := by unfold LeanAmm.openCore; nz_basic
theorem nz_liquidityAccounts (a : AccountView) (p : Ptr) : NZ (LeanAmm.liquidityAccounts a p) := by unfold LeanAmm.liquidityAccounts; nz_basic
theorem nz_openPool (a : AccountView) (p i : Ptr) (l : UInt64) : NZ (LeanAmm.openPool a p i l) := by unfold LeanAmm.openPool; nz_basic
theorem nz_openCurve (a : AccountView) (p i : Ptr) (l : UInt64) : NZ (LeanAmm.openCurve a p i l) := by unfold LeanAmm.openCurve; nz_basic
theorem nz_deposit (a : AccountView) (p i : Ptr) (l : UInt64) : NZ (LeanAmm.deposit a p i l) := by unfold LeanAmm.deposit; nz_basic
theorem nz_withdraw (a : AccountView) (p i : Ptr) (l : UInt64) : NZ (LeanAmm.withdraw a p i l) := by unfold LeanAmm.withdraw; nz_basic
theorem nz_swap (a : AccountView) (p i : Ptr) (l : UInt64) : NZ (LeanAmm.swap a p i l) := by unfold LeanAmm.swap; nz_basic
theorem nz_entry (input : Ptr) : NZ (LeanAmm.entrypoint input) := by unfold LeanAmm.entrypoint; nz_basic


open Spec Spec.Amm in
/-- **A run of the build that exits with 0 is a successful run of the source with the same account bytes.** For an
input `AmmIx` lists and a handler with `amm_refines_cpi`'s three properties, a run of `build/lean_amm.so`'s
instructions that exits with 0 corresponds to a run of `LeanAmm.entrypoint` that succeeds and leaves every byte from
`inputStart` up as the build did. -/
theorem bytecode_succeeds {env env' : SvmState} {fuel : Nat}
    (hl : Loaded Built.lean_amm env) (hix : AmmIx env)
    (hH : CpiSeesContents env.cpiHandler) (hL : CpiLensBounded env.cpiHandler) (hK : CpiKeepsLens env.cpiHandler)
    (hrun : run Built.lean_amm fuel (start Built.lean_amm env) = some (.exit 0 env')) :
    ∃ s', LeanAmm.entrypoint inputStart env = .ok () s' ∧ (∀ a, a ≥ inputStart → s'.mem a = env'.mem a) := by
  obtain ⟨hc, hm⟩ := amm_refines_cpi env env' fuel 0 hl ⟨hix, hH, hL, hK⟩ hrun
  unfold SolanaM.runEntry at hc hm
  generalize hr : LeanAmm.entrypoint inputStart env = r at hc hm
  cases r with
  | ok u s' =>
    cases u
    exact ⟨s', rfl, hm⟩
  | err c s' =>
    exact absurd hc (nz_def.mp (nz_entry inputStart) env c s' hr)

open Spec Spec.Amm Kit LeanSVM.CPI in
/-- **A run of the build that exits with 0 is a successful run of the source with the same account bytes**
(`bytecode_succeeds`), **and that run satisfies `EntrypointDone`**. The funds conclusions require the
stated layout and mint conditions. The token specs exclude some real SPL Token behavior. -/
theorem bytecode_ok {env env' : SvmState} {fuel : Nat}
    (hl : Loaded Built.lean_amm env) (hix : AmmIx env)
    (hH : CpiSeesContents env.cpiHandler) (hL : CpiLensBounded env.cpiHandler) (hK : CpiKeepsLens env.cpiHandler)
    (hT1 : TransferCheckedSpecFor MintHarmless env.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless env.cpiHandler token2022Key)
    (hM : MintToSpec env.cpiHandler tokenProgramKey) (hB : BurnSpec env.cpiHandler tokenProgramKey)
    (hA0 : AllocateZeroSpec env.cpiHandler)
    (hrun : run Built.lean_amm fuel (start Built.lean_amm env) = some (.exit 0 env')) :
    ∃ s', LeanAmm.entrypoint inputStart env = .ok () s' ∧ (∀ a, a ≥ inputStart → s'.mem a = env'.mem a) ∧
      EntrypointDone inputStart env s' := by
  obtain ⟨s', hr, hm⟩ := bytecode_succeeds hl hix hH hL hK hrun
  exact ⟨s', hr, hm, entrypoint_ok hT1 hT2 hM hB hA0 hr⟩

end AmmProofs.Deployed
