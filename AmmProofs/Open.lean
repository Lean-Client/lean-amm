import AmmProofs.Liquidity
import AmmProofs.Extensions

/-!
# Opening a pool on the live AMM

Of `LeanAmm.openCore`, `openPool` and `openCurve` themselves. The checks they make of the accounts given
(`checkSystemProg`, `checkVault`, `checkLpMint`) are read-only and give the facts they check; the authority is
shown to be the pool's own address by the zero-byte `Allocate` it signs for (`Kit.systemAllocateSigned_ok`).

The account walk is part of the conclusion. The loader and mint conditions apply to
the cursors reached by the program on this input.
-/

namespace AmmProofs

open LeanSVM LeanSVM.CPI Kit LeanAmm

@[simp] theorem rawLoadU32_apply (p : Ptr) (s : SvmState) : rawLoadU32 p s = .ok (s.readU32 p) s := rfl

theorem load32_ok {β : Type} {p : Ptr} {f : UInt32 → SolanaM β} {s s' : SvmState} {b : β}
    (h : (rawLoadU32 p >>= f) s = .ok b s') : f (s.readU32 p) s = .ok b s' := h

theorem pubkeyEq_bind {β : Type} {p q : Ptr} {f : Bool → SolanaM β} {s s' : SvmState} {b : β}
    (h : (pubkeyEq p q >>= f) s = .ok b s') : f (decide (key s p = key s q)) s = .ok b s' := by
  rw [bind_apply, pubkeyEq_eq] at h; exact h

theorem checkSystemProg_ok {sys : AccountView} {s s' : SvmState} {u : Unit}
    (h : checkSystemProg sys s = .ok u s') : key s (sys + 8) = (0, 0, 0, 0) ∧ s' = s := by
  unfold checkSystemProg loadU64 AccountView.keyPtr at h
  simp only [bind_apply, rawLoadU64_apply, require_apply] at h
  split at h
  · rename_i hc; cases h
    simp only [beq_iff_eq, UInt64.or_eq_zero_iff] at hc
    obtain ⟨⟨⟨h0, h1⟩, h2⟩, h3⟩ := hc
    refine ⟨?_, rfl⟩
    unfold key; simp only [ABI.accKeyOffset, UInt64.add_zero] at h0 h1 h2 h3 ⊢
    rw [h0, h1, h2, h3]
  · cases h

/-- A vault the pool can hold: owned by the token program, of the mint, belonging to `auth`, empty. -/
theorem checkVault_ok {vault mint tp auth : AccountView} {s s' : SvmState} {u : Unit}
    (h : checkVault vault mint tp auth s = .ok u s') :
    s' = s ∧ key s (vault + 40) = key s (tp + 8) ∧ key s (vault + 88) = key s (mint + 8) ∧
    key s (vault + 120) = key s (auth + 8) ∧ s.readU64 (vault + 152) = 0 := by
  unfold checkVault AccountView.ownerPtr AccountView.keyPtr AccountView.dataLen AccountView.dataPtr loadU64 loadU32
    loadU8 at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨k1, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨k2, hs⟩ := require_ok h1; rw [hs] at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨k3, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨k4, hs⟩ := require_ok h1; rw [hs] at h
  have h := load32_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load8_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load32_ok h
  obtain ⟨-, hs⟩ := require_ok h
  simp only [decide_eq_true_eq, beq_iff_eq] at k1 k2 k3 k4
  refine ⟨hs, by simpa using k1, by simpa using k2, ?_, ?_⟩
  · have e : vault + ABI.accDataOffset + 32 = vault + 120 := by rw [UInt64.add_assoc]; rfl
    rw [← e]; simpa using k3
  · have e : vault + ABI.accDataOffset + 64 = vault + 152 := by rw [UInt64.add_assoc]; rfl
    rw [← e]; exact k4

/-- The LP mint: owned by the token program, its mint authority `auth`, no supply. -/
theorem checkLpMint_ok {lp tp auth : AccountView} {s s' : SvmState} {u : Unit}
    (h : checkLpMint lp tp auth s = .ok u s') :
    s' = s ∧ key s (lp + 40) = key s (tp + 8) ∧ key s (lp + 92) = key s (auth + 8) ∧ s.readU64 (lp + 124) = 0 := by
  unfold checkLpMint AccountView.ownerPtr AccountView.keyPtr AccountView.dataLen AccountView.dataPtr loadU64 loadU32
    loadU8 at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨k1, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load32_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨k2, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨k3, hs⟩ := require_ok h1; rw [hs] at h
  have h := load8_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load32_ok h
  obtain ⟨-, hs⟩ := require_ok h
  simp only [decide_eq_true_eq, beq_iff_eq] at k1 k2 k3
  refine ⟨hs, by simpa using k1, ?_, ?_⟩
  · have e : lp + ABI.accDataOffset + 4 = lp + 92 := by rw [UInt64.add_assoc]; rfl
    rw [← e]; simpa using k2
  · have e : lp + ABI.accDataOffset + 36 = lp + 124 := by rw [UInt64.add_assoc]; rfl
    rw [← e]; exact k3

/-- A pool opening walks the LP mint before the system and token programs. -/
def OpenWalk (s : SvmState) (pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 :
    AccountView) : Prop :=
  DistinctWalk s pool [auth, mintA, mintB, vaultA, vaultB, lpMint, sysProg, tokenProg] ∧
  TokenSlots s 8 tokenProg progA0 progB0 progA progB

/-- A curve opening omits the LP mint. -/
def CurveCoreWalk (s : SvmState) (pool auth mintA mintB vaultA vaultB sysProg tokenProg progA progB progA0 progB0 :
    AccountView) : Prop :=
  DistinctWalk s pool [auth, mintA, mintB, vaultA, vaultB, sysProg, tokenProg] ∧
  TokenSlots s 7 tokenProg progA0 progB0 progA progB

/-- The curve reads the creator accounts after the opening. Use exactly the
state and final cursor returned by that call, including any writes it made. -/
def CreatorWalk (s : SvmState) (pool : AccountView) (progId ixPtr : Ptr) (creator creatorA : AccountView) : Prop :=
  ∃ last mintA vaultA progA auth t,
    openCore pool progId ixPtr false s = .ok (last, mintA, vaultA, progA, auth) t ∧
    DistinctWalk t last [creator, creatorA]

/-- Where the loader put a pool opening's accounts: above the stack, which has the 576 bytes the opening (and a
curve's creator transfer) uses; the full accounts in order and apart (pool, authority, mints, vaults, the LP mint
if any, the system and token programs, the slot of A's token program), then B's slot. -/
def OpenLayout (s : SvmState) (pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA0 progB0 : AccountView)
    (withLp : Bool) : Prop :=
  576 ≤ s.stackSp.toNat ∧
  (∀ a ∈ [pool, auth, mintA, mintB, vaultA, vaultB, lpMint, sysProg, tokenProg, progA0, progB0],
    AboveStack s.stackSp a) ∧
  Spaced ([pool, auth, mintA, mintB, vaultA, vaultB] ++ (if withLp then [lpMint] else []) ++
    [sysProg, tokenProg, progA0]) ∧ progA0.toNat + 8 ≤ progB0.toNat ∧
  (mintA + 88).toNat + (s.readU64 (mintA + 80)).toNat ≤ mintB.toNat ∧
  (mintB + 88).toNat + (s.readU64 (mintB + 80)).toNat ≤ vaultA.toNat

/-- What a successful opening checked and wrote, from the state `s` it began in: see `openPool_ok`. -/
def OpenDone (s s' : SvmState)
    (pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB : AccountView)
    (progId ixPtr : UInt64) (withLp : Bool) : Prop :=
  let authKey := bytesAt s.mem (auth + 8) 32
  -- the pool: a new account of this program's, which signed
  s.readU8 (pool + 1) ≠ 0 ∧ key s (pool + 40) = key s progId ∧ s.readU64 (pool + 88) = 0 ∧
  -- the programs and the mints
  key s (sysProg + 8) = (0, 0, 0, 0) ∧ key s (tokenProg + 8) = tokenProgramKey ∧
  (key s (progA + 8) = tokenProgramKey ∨ key s (progA + 8) = token2022Key) ∧
  (key s (progB + 8) = tokenProgramKey ∨ key s (progB + 8) = token2022Key) ∧
  key s (mintA + 8) ≠ key s (mintB + 8) ∧ s.readU16 (ixPtr + 2) ≤ maxFee ∧
  -- the vaults: of their mints, owned by the authority, empty
  key s (vaultA + 40) = key s (progA + 8) ∧ key s (vaultA + 88) = key s (mintA + 8) ∧
  key s (vaultA + 120) = key s (auth + 8) ∧ s.readU64 (vaultA + 152) = 0 ∧
  key s (vaultB + 40) = key s (progB + 8) ∧ key s (vaultB + 88) = key s (mintB + 8) ∧
  key s (vaultB + 120) = key s (auth + 8) ∧ s.readU64 (vaultB + 152) = 0 ∧
  (withLp = true → key s (lpMint + 40) = key s (tokenProg + 8) ∧ key s (lpMint + 92) = key s (auth + 8) ∧
    s.readU64 (lpMint + 124) = 0) ∧
  -- the authority: it did not sign, and the program can sign for it, so it is the pool's own address
  s.readU8 (auth + 1) = 0 ∧
  (∀ (cs : ByteArray → Prop) (pid : ByteArray), AgaveSigners s.cpiHandler cs pid →
    (cs authKey → s.readU8 (auth + 1) ≠ 0) →
    createProgramAddress [tagBytes tagAuth, bytesAt s.mem (pool + 8) 32, ⟨#[s.mem (ixPtr + 1)]⟩] pid =
      some authKey) ∧
  -- the record: exactly the accounts given
  s'.readU64 (pool + 88) = magic ∧ s'.mem (pool + 96) = s.mem (ixPtr + 1) ∧
  s'.mem (pool + 97) = s.mem (mintA + 132) ∧ s'.mem (pool + 98) = s.mem (mintB + 132) ∧
  s'.mem (pool + 100) = (s.readU16 (ixPtr + 2)).toUInt8 ∧ s'.mem (pool + 101) = (s.readU16 (ixPtr + 2) >>> 8).toUInt8 ∧
  key s' (pool + 104) = key s (mintA + 8) ∧ key s' (pool + 136) = key s (mintB + 8) ∧
  key s' (pool + 168) = key s (vaultA + 8) ∧ key s' (pool + 200) = key s (vaultB + 8) ∧
  (withLp = true → key s' (pool + 232) = key s (lpMint + 8)) ∧ key s' (pool + 264) = key s (auth + 8) ∧
  -- and nothing else
  (∀ x : UInt64, x.toNat + 200 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat →
    x.toNat < pool.toNat + 88 ∨ pool.toNat + 296 ≤ x.toNat → s'.mem x = s.mem x) ∧
  s'.stackSp = s.stackSp - 200 ∧ s'.cpiHandler = s.cpiHandler ∧
  -- the mints: only harmless extensions
  MintOk s mintA mintB ∧ MintOk s mintB vaultA

set_option maxHeartbeats 8000000 in
set_option linter.unusedSimpArgs false in
theorem openCore_ok_lp {pool : AccountView} {progId ixPtr : UInt64} {s s' : SvmState}
    {r : AccountView × AccountView × AccountView × AccountView × AccountView}
    (hA0 : AllocateZeroSpec s.cpiHandler)
    (h : openCore pool progId ixPtr true s = .ok r s') :
    ∃ auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 : AccountView,
      OpenWalk s pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 ∧
      (progA = tokenProg ∨ progA = progA0) ∧ (progB = tokenProg ∨ progB = progA ∨ progB = progB0) ∧

      (OpenLayout s pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA0 progB0 true →
        r = (progB0, mintA, vaultA, progA, auth) ∧ OpenDone s s' pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progId ixPtr
          true) := by
  unfold openCore at h
  simp only [ite_true, ite_false, Bool.false_eq_true] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := requireNonDup_ok h1; rw [hs] at h
  obtain ⟨auth, s1, step1, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step1; rw [hs] at step1 h
  obtain ⟨mintA, s1, step2, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step2; rw [hs] at step2 h
  obtain ⟨mintB, s1, step3, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step3; rw [hs] at step3 h
  obtain ⟨vaultA, s1, step4, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step4; rw [hs] at step4 h
  obtain ⟨vaultB, s1, step5, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step5; rw [hs] at step5 h
  obtain ⟨lpMint, s1, step6, h⟩ := bind_ok h
  obtain ⟨hs, -⟩ := nextDistinct_ok step6; rw [hs] at step6 h
  obtain ⟨sysProg, s1, step7, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step7; rw [hs] at step7 h
  obtain ⟨tokenProg, s1, step8, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step8; rw [hs] at step8 h
  obtain ⟨progA0, s1, step9, h⟩ := bind_ok h; have hs := nextCursor_ok step9; rw [hs] at step9 h
  obtain ⟨progA, s1, step10, h⟩ := bind_ok h; obtain ⟨hs, hpa⟩ := tokenProgramAt_ok' step10; rw [hs] at step10 h
  obtain ⟨progB0, s1, step11, h⟩ := bind_ok h; have hs := nextCursor_ok step11; rw [hs] at step11 h
  obtain ⟨progB, s1, step12, h⟩ := bind_ok h; obtain ⟨hs, hpb⟩ := tokenProgramAt_ok' step12; rw [hs] at step12 h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h
  rw [show AccountView.isSigner pool s = .ok (s.readU8 (pool + 1) != 0) s from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hsig, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h
  rw [show AccountView.isWritable pool s = .ok (s.readU8 (pool + 2) != 0) s from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hown, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hz, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hsys, hs⟩ := checkSystemProg_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨htok, hs⟩ := Kit.checkTokenProg_ok h1; rw [hs] at h
  have h := load8_ok h
  have h := load16_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hfee, hs⟩ := require_ok h1; rw [hs] at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hmm, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h
  rw [show AccountView.isSigner auth s = .ok (s.readU8 (auth + 1) != 0) s from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hauthNS, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, hal, h⟩ := bind_ok h
  obtain ⟨decA, s2, h1, h⟩ := bind_ok h; have hHA := checkMint_harmless h1
  obtain ⟨hs, hdA⟩ := checkMint_ok h1; rw [hs] at h
  obtain ⟨decB, s2, h1, h⟩ := bind_ok h; have hHB := checkMint_harmless h1
  obtain ⟨hs, hdB⟩ := checkMint_ok h1; rw [hs] at h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h; obtain ⟨hs, cA1, cA2, cA3, cA4⟩ := checkVault_ok h1; rw [hs] at h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h; obtain ⟨hs, cB1, cB2, cB3, cB4⟩ := checkVault_ok h1; rw [hs] at h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h
  obtain ⟨hs, cL1, cL2, cL3⟩ := checkLpMint_ok h1; rw [hs] at h
  refine ⟨auth, mintA, mintB, vaultA, vaultB, lpMint, sysProg, tokenProg, progA, progB, progA0, progB0,
    ⟨⟨step1, step2, step3, step4, step5, step6, step7, step8, trivial⟩, ⟨step9, step10, step11, step12⟩⟩,
    ?_, ?_, fun hl => ?_⟩
  · rcases hpa with e | e | ⟨e, -⟩ <;> simp [e]
  · rcases hpb with e | e | ⟨e, -⟩ <;> simp [e]
  clear step1 step2 step3 step4 step5 step6 step7 step8 step9 step10 step11 step12
  obtain ⟨hsp, hab, hspc, hB0, hfA, hfB⟩ := hl
  simp only [List.mem_cons, List.mem_nil_iff, or_false, forall_eq_or_imp, forall_eq] at hab
  obtain ⟨Ap, Aa, AmA, AmB, AvA, AvB, Alp, Asy, Atp, ApA0, ApB0⟩ := hab
  simp only [ite_true, List.cons_append, List.nil_append, List.singleton_append, Spaced] at hspc
  obtain ⟨d1, d2, d3, d4, d5, d6, d7, d8, d9, -⟩ := hspc
  have ⟨p1, p2⟩ := Ap; have ⟨a1, a2⟩ := Aa; have ⟨mA1, mA2⟩ := AmA; have ⟨mB1, mB2⟩ := AmB
  have ⟨vA1, vA2⟩ := AvA; have ⟨vB1, vB2⟩ := AvB; have ⟨lp1, lp2⟩ := Alp; have ⟨sy1, sy2⟩ := Asy
  have ⟨tp1, tp2⟩ := Atp; have ⟨pA1, pA2⟩ := ApA0; have ⟨pB1, pB2⟩ := ApB0
  -- the authority's allocation: only the stack changes, and the authority is the pool's address
  have Aks : AboveStack s.stackSp pool.keyPtr := by unfold AboveStack; fr_omega
  obtain ⟨Asp, Ah, Afr, Apda⟩ := Kit.systemAllocateSigned_ok (by omega) Asy Aa Aks hA0 hsys hal
  have A200 : (s.stackSp - 200).toNat + 200 = s.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simpa using (show 200 ≤ s.stackSp.toNat by omega)))]
    simp; omega
  -- the record, written word by word
  unfold storeU64 storeU8 storeU16 pubkeyCopy AccountView.dataPtr AccountView.keyPtr at h
  simp only [UInt64.add_assoc, UInt64.reduceAdd, ABI.accDataOffset, ABI.accKeyOffset, offMagic, offBump, offDecA,
    offDecB, offFee, offMintA, offMintB, offVaultA, offVaultB, offLpMint, offAuth, bind_assoc'] at h
  have hbR : pool.toNat + 4096 < 2 ^ 64 := by omega
  have fact (a : AccountView) (ha : pool.toNat + 400 ≤ a.toNat) (ha' : a.toNat + 2 ^ 24 < 2 ^ 64) (c : UInt64)
      (hc : c.toNat ≤ 64) : pool.toNat + 300 ≤ (a + c).toNat ∧ (a + c).toNat + 8 < 2 ^ 64 := by
    rw [UInt64.toNat_add]; omega
  obtain ⟨fa1, fa1'⟩ := fact mintA (by omega) mA2 8 (by decide)
  obtain ⟨fa2, fa2'⟩ := fact mintA (by omega) mA2 16 (by decide)
  obtain ⟨fa3, fa3'⟩ := fact mintA (by omega) mA2 24 (by decide)
  obtain ⟨fa4, fa4'⟩ := fact mintA (by omega) mA2 32 (by decide)
  obtain ⟨fb1, fb1'⟩ := fact mintB (by omega) mB2 8 (by decide)
  obtain ⟨fb2, fb2'⟩ := fact mintB (by omega) mB2 16 (by decide)
  obtain ⟨fb3, fb3'⟩ := fact mintB (by omega) mB2 24 (by decide)
  obtain ⟨fb4, fb4'⟩ := fact mintB (by omega) mB2 32 (by decide)
  obtain ⟨fc1, fc1'⟩ := fact vaultA (by omega) vA2 8 (by decide)
  obtain ⟨fc2, fc2'⟩ := fact vaultA (by omega) vA2 16 (by decide)
  obtain ⟨fc3, fc3'⟩ := fact vaultA (by omega) vA2 24 (by decide)
  obtain ⟨fc4, fc4'⟩ := fact vaultA (by omega) vA2 32 (by decide)
  obtain ⟨fd1, fd1'⟩ := fact vaultB (by omega) vB2 8 (by decide)
  obtain ⟨fd2, fd2'⟩ := fact vaultB (by omega) vB2 16 (by decide)
  obtain ⟨fd3, fd3'⟩ := fact vaultB (by omega) vB2 24 (by decide)
  obtain ⟨fd4, fd4'⟩ := fact vaultB (by omega) vB2 32 (by decide)
  obtain ⟨fe1, fe1'⟩ := fact lpMint (by omega) lp2 8 (by decide)
  obtain ⟨fe2, fe2'⟩ := fact lpMint (by omega) lp2 16 (by decide)
  obtain ⟨fe3, fe3'⟩ := fact lpMint (by omega) lp2 24 (by decide)
  obtain ⟨fe4, fe4'⟩ := fact lpMint (by omega) lp2 32 (by decide)
  obtain ⟨ff1, ff1'⟩ := fact auth (by omega) a2 8 (by decide)
  obtain ⟨ff2, ff2'⟩ := fact auth (by omega) a2 16 (by decide)
  obtain ⟨ff3, ff3'⟩ := fact auth (by omega) a2 24 (by decide)
  obtain ⟨ff4, ff4'⟩ := fact auth (by omega) a2 32 (by decide)
  clear fact
  repeat
    obtain ⟨_, _, h1, h⟩ := bind_ok h
    first
    | (simp only [rawStoreU64, rawStoreU8, rawStoreU16, SvmState.writeU16, UInt64.add_assoc, UInt64.reduceAdd,
        pure_apply, SvmStep.ok.injEq] at h1; obtain ⟨-, rfl⟩ := h1)
    | (simp only [rawLoadU64_apply, SvmStep.ok.injEq] at h1
       obtain ⟨hv, rfl⟩ := h1
       simp (disch := frame_disch) only [rd_w64_above, rd_w8_above] at hv
       subst hv)
  obtain ⟨hr, hs'⟩ := pure_ok h
  rw [hs']
  refine ⟨hr.symm, ?_⟩
  -- what the allocation left: everything above the stack
  have K : ∀ a : AccountView, s.stackSp.toNat ≤ a.toNat → a.toNat + 64 < 2 ^ 64 → key s1 a = key s a :=
    fun a h1 h2 => key_of_frame Afr fun k hk => by fr_omega
  have R : ∀ a : AccountView, s.stackSp.toNat ≤ a.toNat → a.toNat + 64 < 2 ^ 64 → s1.readU64 a = s.readU64 a :=
    fun a h1 h2 => rd_of_frame Afr fun k hk => by fr_omega
  have M : ∀ a : AccountView, s.stackSp.toNat ≤ a.toNat → s1.mem a = s.mem a := fun a h1 => Afr a (Or.inr h1)
  have ApA : AboveStack s.stackSp progA := by rcases hpa with e | e | ⟨e, -⟩ <;> rw [e] <;> assumption
  have ApB : AboveStack s.stackSp progB := by
    rcases hpb with e | e | ⟨e, -⟩ <;> rw [e] <;> assumption
  have ⟨qA1, qA2⟩ := ApA; have ⟨qB1, qB2⟩ := ApB
  have kA : key s (progA + 8) = tokenProgramKey ∨ key s (progA + 8) = token2022Key := by
    rcases hpa with e | e | ⟨e, k⟩ <;> rw [e]
    · exact Or.inl htok
    · exact Or.inl htok
    · exact k
  have kB : key s (progB + 8) = tokenProgramKey ∨ key s (progB + 8) = token2022Key := by
    rcases hpb with e | e | ⟨e, k⟩ <;> rw [e]
    · exact Or.inl htok
    · exact kA
    · exact k
  rw [K (vaultA + 40) (by fr_omega) (by fr_omega), K (progA + 8) (by fr_omega) (by fr_omega)] at cA1
  rw [K (vaultA + 88) (by fr_omega) (by fr_omega), K (mintA + 8) (by fr_omega) (by fr_omega)] at cA2
  rw [K (vaultA + 120) (by fr_omega) (by fr_omega), K (auth + 8) (by fr_omega) (by fr_omega)] at cA3
  rw [K (vaultB + 40) (by fr_omega) (by fr_omega), K (progB + 8) (by fr_omega) (by fr_omega)] at cB1
  rw [K (vaultB + 88) (by fr_omega) (by fr_omega), K (mintB + 8) (by fr_omega) (by fr_omega)] at cB2
  rw [K (vaultB + 120) (by fr_omega) (by fr_omega), K (auth + 8) (by fr_omega) (by fr_omega)] at cB3
  rw [K (lpMint + 40) (by fr_omega) (by fr_omega), K (tokenProg + 8) (by fr_omega) (by fr_omega)] at cL1
  rw [K (lpMint + 92) (by fr_omega) (by fr_omega), K (auth + 8) (by fr_omega) (by fr_omega)] at cL2
  rw [R (vaultA + 152) (by fr_omega) (by fr_omega)] at cA4
  rw [R (vaultB + 152) (by fr_omega) (by fr_omega)] at cB4
  rw [R (lpMint + 124) (by fr_omega) (by fr_omega)] at cL3
  rw [M (mintA + 132) (by fr_omega)] at hdA
  rw [M (mintB + 132) (by fr_omega)] at hdB
  simp only [decide_eq_true_eq, beq_iff_eq, Bool.not_eq_true', Bool.not_eq_eq_eq_not, Bool.not_true,
    bne_iff_ne, ne_eq, Decidable.not_not] at hsig hown hz hfee hmm hauthNS
  unfold OpenDone
  dsimp only
  refine ⟨hsig, hown, by simpa [AccountView.dataPtr] using hz, hsys, htok, kA, kB, of_decide_eq_false hmm, hfee,
    cA1, cA2, cA3, cA4, cB1, cB2, cB3, cB4, fun _ => ⟨cL1, cL2, cL3⟩, by simpa using hauthNS,
    fun cs pid hA hcs => Apda cs pid hA (fun c => hcs c (by simpa using hauthNS)),
    (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]), (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self, SvmState.readU8]), by rw [← hdA]; exact (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]), by rw [← hdB]; exact (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]), (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]), (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]),
    (by rw [← K (mintA + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), (by rw [← K (mintB + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), (by rw [← K (vaultA + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), (by rw [← K (vaultB + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]),
    fun _ => (by rw [← K (lpMint + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), (by rw [← K (auth + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), fun x hx hp => ?_, ?_, ?_, ?_, ?_⟩
  · simp (disch := fr_omega) only [mem_writeU64_outside, mem_writeU8_ne]
    exact Afr x (by fr_omega)
  · simp only [stackSp_writeU64, stackSp_writeU8]; exact Asp
  · simp only [cpiHandler_writeU64, cpiHandler_writeU8]; exact Ah
  · refine ⟨?_, hfA⟩
    rw [R (mintA + 80) (by fr_omega) (by fr_omega)] at hHA
    exact MintHarmless_congr (fun x h1 h2 => (Afr x (Or.inr (by fr_omega))).symm) (by fr_omega) hHA
  · refine ⟨?_, hfB⟩
    rw [R (mintB + 80) (by fr_omega) (by fr_omega)] at hHB
    exact MintHarmless_congr (fun x h1 h2 => (Afr x (Or.inr (by fr_omega))).symm) (by fr_omega) hHB

set_option maxHeartbeats 8000000 in
set_option linter.unusedSimpArgs false in
theorem openCore_ok_curve {pool : AccountView} {progId ixPtr : UInt64} {s s' : SvmState}
    {r : AccountView × AccountView × AccountView × AccountView × AccountView}
    (hA0 : AllocateZeroSpec s.cpiHandler)
    (h : openCore pool progId ixPtr false s = .ok r s') :
    ∃ auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 : AccountView,
      CurveCoreWalk s pool auth mintA mintB vaultA vaultB sysProg tokenProg progA progB progA0 progB0 ∧
      (progA = tokenProg ∨ progA = progA0) ∧ (progB = tokenProg ∨ progB = progA ∨ progB = progB0) ∧

      lpMint = vaultB ∧
      (OpenLayout s pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA0 progB0 false →
        r = (progB0, mintA, vaultA, progA, auth) ∧ OpenDone s s' pool auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progId ixPtr
          false) := by
  unfold openCore at h
  simp only [ite_true, ite_false, Bool.false_eq_true] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := requireNonDup_ok h1; rw [hs] at h
  obtain ⟨auth, s1, step1, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step1; rw [hs] at step1 h
  obtain ⟨mintA, s1, step2, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step2; rw [hs] at step2 h
  obtain ⟨mintB, s1, step3, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step3; rw [hs] at step3 h
  obtain ⟨vaultA, s1, step4, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step4; rw [hs] at step4 h
  obtain ⟨vaultB, s1, step5, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step5; rw [hs] at step5 h
  obtain ⟨lpMint, s1, h1, h⟩ := bind_ok h
  obtain ⟨hlp, hs⟩ := pure_ok h1; rw [hs] at h; subst hlp
  obtain ⟨sysProg, s1, step6, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step6; rw [hs] at step6 h
  obtain ⟨tokenProg, s1, step7, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step7; rw [hs] at step7 h
  obtain ⟨progA0, s1, step8, h⟩ := bind_ok h; have hs := nextCursor_ok step8; rw [hs] at step8 h
  obtain ⟨progA, s1, step9, h⟩ := bind_ok h; obtain ⟨hs, hpa⟩ := tokenProgramAt_ok' step9; rw [hs] at step9 h
  obtain ⟨progB0, s1, step10, h⟩ := bind_ok h; have hs := nextCursor_ok step10; rw [hs] at step10 h
  obtain ⟨progB, s1, step11, h⟩ := bind_ok h; obtain ⟨hs, hpb⟩ := tokenProgramAt_ok' step11; rw [hs] at step11 h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h
  rw [show AccountView.isSigner pool s = .ok (s.readU8 (pool + 1) != 0) s from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hsig, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h
  rw [show AccountView.isWritable pool s = .ok (s.readU8 (pool + 2) != 0) s from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hown, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hz, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hsys, hs⟩ := checkSystemProg_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨htok, hs⟩ := Kit.checkTokenProg_ok h1; rw [hs] at h
  have h := load8_ok h
  have h := load16_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hfee, hs⟩ := require_ok h1; rw [hs] at h
  have h := pubkeyEq_bind h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hmm, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h
  rw [show AccountView.isSigner auth s = .ok (s.readU8 (auth + 1) != 0) s from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hauthNS, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, hal, h⟩ := bind_ok h
  obtain ⟨decA, s2, h1, h⟩ := bind_ok h; have hHA := checkMint_harmless h1
  obtain ⟨hs, hdA⟩ := checkMint_ok h1; rw [hs] at h
  obtain ⟨decB, s2, h1, h⟩ := bind_ok h; have hHB := checkMint_harmless h1
  obtain ⟨hs, hdB⟩ := checkMint_ok h1; rw [hs] at h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h; obtain ⟨hs, cA1, cA2, cA3, cA4⟩ := checkVault_ok h1; rw [hs] at h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h; obtain ⟨hs, cB1, cB2, cB3, cB4⟩ := checkVault_ok h1; rw [hs] at h
  refine ⟨auth, mintA, mintB, vaultA, vaultB, vaultB, sysProg, tokenProg, progA, progB, progA0, progB0,
    ⟨⟨step1, step2, step3, step4, step5, step6, step7, trivial⟩, ⟨step8, step9, step10, step11⟩⟩,
    ?_, ?_, rfl, fun hl => ?_⟩
  · rcases hpa with e | e | ⟨e, -⟩ <;> simp [e]
  · rcases hpb with e | e | ⟨e, -⟩ <;> simp [e]
  clear step1 step2 step3 step4 step5 step6 step7 step8 step9 step10 step11
  obtain ⟨hsp, hab, hspc, hB0, hfA, hfB⟩ := hl
  simp only [List.mem_cons, List.mem_nil_iff, or_false, forall_eq_or_imp, forall_eq] at hab
  obtain ⟨Ap, Aa, AmA, AmB, AvA, AvB, Alp, Asy, Atp, ApA0, ApB0⟩ := hab
  simp only [Bool.false_eq_true, ite_false, List.cons_append, List.nil_append, List.append_nil, Spaced] at hspc
  obtain ⟨d1, d2, d3, d4, d5, d6, d7, d8, -⟩ := hspc
  have ⟨p1, p2⟩ := Ap; have ⟨a1, a2⟩ := Aa; have ⟨mA1, mA2⟩ := AmA; have ⟨mB1, mB2⟩ := AmB
  have ⟨vA1, vA2⟩ := AvA; have ⟨vB1, vB2⟩ := AvB; have ⟨lp1, lp2⟩ := Alp; have ⟨sy1, sy2⟩ := Asy
  have ⟨tp1, tp2⟩ := Atp; have ⟨pA1, pA2⟩ := ApA0; have ⟨pB1, pB2⟩ := ApB0
  -- the authority's allocation: only the stack changes, and the authority is the pool's address
  have Aks : AboveStack s.stackSp pool.keyPtr := by unfold AboveStack; fr_omega
  obtain ⟨Asp, Ah, Afr, Apda⟩ := Kit.systemAllocateSigned_ok (by omega) Asy Aa Aks hA0 hsys hal
  have A200 : (s.stackSp - 200).toNat + 200 = s.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simpa using (show 200 ≤ s.stackSp.toNat by omega)))]
    simp; omega
  -- the record, written word by word
  unfold storeU64 storeU8 storeU16 pubkeyCopy AccountView.dataPtr AccountView.keyPtr at h
  simp only [UInt64.add_assoc, UInt64.reduceAdd, ABI.accDataOffset, ABI.accKeyOffset, offMagic, offBump, offDecA,
    offDecB, offFee, offMintA, offMintB, offVaultA, offVaultB, offLpMint, offAuth, bind_assoc'] at h
  have hbR : pool.toNat + 4096 < 2 ^ 64 := by omega
  have fact (a : AccountView) (ha : pool.toNat + 400 ≤ a.toNat) (ha' : a.toNat + 2 ^ 24 < 2 ^ 64) (c : UInt64)
      (hc : c.toNat ≤ 64) : pool.toNat + 300 ≤ (a + c).toNat ∧ (a + c).toNat + 8 < 2 ^ 64 := by
    rw [UInt64.toNat_add]; omega
  obtain ⟨fa1, fa1'⟩ := fact mintA (by omega) mA2 8 (by decide)
  obtain ⟨fa2, fa2'⟩ := fact mintA (by omega) mA2 16 (by decide)
  obtain ⟨fa3, fa3'⟩ := fact mintA (by omega) mA2 24 (by decide)
  obtain ⟨fa4, fa4'⟩ := fact mintA (by omega) mA2 32 (by decide)
  obtain ⟨fb1, fb1'⟩ := fact mintB (by omega) mB2 8 (by decide)
  obtain ⟨fb2, fb2'⟩ := fact mintB (by omega) mB2 16 (by decide)
  obtain ⟨fb3, fb3'⟩ := fact mintB (by omega) mB2 24 (by decide)
  obtain ⟨fb4, fb4'⟩ := fact mintB (by omega) mB2 32 (by decide)
  obtain ⟨fc1, fc1'⟩ := fact vaultA (by omega) vA2 8 (by decide)
  obtain ⟨fc2, fc2'⟩ := fact vaultA (by omega) vA2 16 (by decide)
  obtain ⟨fc3, fc3'⟩ := fact vaultA (by omega) vA2 24 (by decide)
  obtain ⟨fc4, fc4'⟩ := fact vaultA (by omega) vA2 32 (by decide)
  obtain ⟨fd1, fd1'⟩ := fact vaultB (by omega) vB2 8 (by decide)
  obtain ⟨fd2, fd2'⟩ := fact vaultB (by omega) vB2 16 (by decide)
  obtain ⟨fd3, fd3'⟩ := fact vaultB (by omega) vB2 24 (by decide)
  obtain ⟨fd4, fd4'⟩ := fact vaultB (by omega) vB2 32 (by decide)
  obtain ⟨ff1, ff1'⟩ := fact auth (by omega) a2 8 (by decide)
  obtain ⟨ff2, ff2'⟩ := fact auth (by omega) a2 16 (by decide)
  obtain ⟨ff3, ff3'⟩ := fact auth (by omega) a2 24 (by decide)
  obtain ⟨ff4, ff4'⟩ := fact auth (by omega) a2 32 (by decide)
  clear fact
  repeat
    obtain ⟨_, _, h1, h⟩ := bind_ok h
    first
    | (simp only [rawStoreU64, rawStoreU8, rawStoreU16, SvmState.writeU16, UInt64.add_assoc, UInt64.reduceAdd,
        pure_apply, SvmStep.ok.injEq] at h1; obtain ⟨-, rfl⟩ := h1)
    | (simp only [rawLoadU64_apply, SvmStep.ok.injEq] at h1
       obtain ⟨hv, rfl⟩ := h1
       simp (disch := frame_disch) only [rd_w64_above, rd_w8_above] at hv
       subst hv)
  obtain ⟨hr, hs'⟩ := pure_ok h
  rw [hs']
  refine ⟨hr.symm, ?_⟩
  -- what the allocation left: everything above the stack
  have K : ∀ a : AccountView, s.stackSp.toNat ≤ a.toNat → a.toNat + 64 < 2 ^ 64 → key s1 a = key s a :=
    fun a h1 h2 => key_of_frame Afr fun k hk => by fr_omega
  have R : ∀ a : AccountView, s.stackSp.toNat ≤ a.toNat → a.toNat + 64 < 2 ^ 64 → s1.readU64 a = s.readU64 a :=
    fun a h1 h2 => rd_of_frame Afr fun k hk => by fr_omega
  have M : ∀ a : AccountView, s.stackSp.toNat ≤ a.toNat → s1.mem a = s.mem a := fun a h1 => Afr a (Or.inr h1)
  have ApA : AboveStack s.stackSp progA := by rcases hpa with e | e | ⟨e, -⟩ <;> rw [e] <;> assumption
  have ApB : AboveStack s.stackSp progB := by
    rcases hpb with e | e | ⟨e, -⟩ <;> rw [e] <;> assumption
  have ⟨qA1, qA2⟩ := ApA; have ⟨qB1, qB2⟩ := ApB
  have kA : key s (progA + 8) = tokenProgramKey ∨ key s (progA + 8) = token2022Key := by
    rcases hpa with e | e | ⟨e, k⟩ <;> rw [e]
    · exact Or.inl htok
    · exact Or.inl htok
    · exact k
  have kB : key s (progB + 8) = tokenProgramKey ∨ key s (progB + 8) = token2022Key := by
    rcases hpb with e | e | ⟨e, k⟩ <;> rw [e]
    · exact Or.inl htok
    · exact kA
    · exact k
  rw [K (vaultA + 40) (by fr_omega) (by fr_omega), K (progA + 8) (by fr_omega) (by fr_omega)] at cA1
  rw [K (vaultA + 88) (by fr_omega) (by fr_omega), K (mintA + 8) (by fr_omega) (by fr_omega)] at cA2
  rw [K (vaultA + 120) (by fr_omega) (by fr_omega), K (auth + 8) (by fr_omega) (by fr_omega)] at cA3
  rw [K (vaultB + 40) (by fr_omega) (by fr_omega), K (progB + 8) (by fr_omega) (by fr_omega)] at cB1
  rw [K (vaultB + 88) (by fr_omega) (by fr_omega), K (mintB + 8) (by fr_omega) (by fr_omega)] at cB2
  rw [K (vaultB + 120) (by fr_omega) (by fr_omega), K (auth + 8) (by fr_omega) (by fr_omega)] at cB3
  rw [R (vaultA + 152) (by fr_omega) (by fr_omega)] at cA4
  rw [R (vaultB + 152) (by fr_omega) (by fr_omega)] at cB4
  rw [M (mintA + 132) (by fr_omega)] at hdA
  rw [M (mintB + 132) (by fr_omega)] at hdB
  simp only [decide_eq_true_eq, beq_iff_eq, Bool.not_eq_true', Bool.not_eq_eq_eq_not, Bool.not_true,
    bne_iff_ne, ne_eq, Decidable.not_not] at hsig hown hz hfee hmm hauthNS
  unfold OpenDone
  dsimp only
  refine ⟨hsig, hown, by simpa [AccountView.dataPtr] using hz, hsys, htok, kA, kB, of_decide_eq_false hmm, hfee,
    cA1, cA2, cA3, cA4, cB1, cB2, cB3, cB4, fun e => absurd e (by decide), by simpa using hauthNS,
    fun cs pid hA hcs => Apda cs pid hA (fun c => hcs c (by simpa using hauthNS)),
    (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]), (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self, SvmState.readU8]), by rw [← hdA]; exact (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]), by rw [← hdB]; exact (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]), (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]), (by simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off, m_w64_off, m_w8_off, mem_writeU8_self]),
    (by rw [← K (mintA + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), (by rw [← K (mintB + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), (by rw [← K (vaultA + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), (by rw [← K (vaultB + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]),
    fun e => absurd e (by decide), (by rw [← K (auth + 8) (by fr_omega) (by fr_omega)]; unfold key; simp only [UInt64.add_assoc, UInt64.reduceAdd]; simp (disch := frame_disch) only [readU64_writeU64_same, rd_w64_off, rd_w8_off]), fun x hx hp => ?_, ?_, ?_, ?_, ?_⟩
  · simp (disch := fr_omega) only [mem_writeU64_outside, mem_writeU8_ne]
    exact Afr x (by fr_omega)
  · simp only [stackSp_writeU64, stackSp_writeU8]; exact Asp
  · simp only [cpiHandler_writeU64, cpiHandler_writeU8]; exact Ah
  · refine ⟨?_, hfA⟩
    rw [R (mintA + 80) (by fr_omega) (by fr_omega)] at hHA
    exact MintHarmless_congr (fun x h1 h2 => (Afr x (Or.inr (by fr_omega))).symm) (by fr_omega) hHA
  · refine ⟨?_, hfB⟩
    rw [R (mintB + 80) (by fr_omega) (by fr_omega)] at hHB
    exact MintHarmless_congr (fun x h1 h2 => (Afr x (Or.inr (by fr_omega))).symm) (by fr_omega) hHB

theorem openPool_ok {a0 : AccountView} {progId ixPtr ixLen : UInt64} {s s' : SvmState} {u : Unit}
    (hA0 : AllocateZeroSpec s.cpiHandler) (h : openPool a0 progId ixPtr ixLen s = .ok u s') :
    ∃ auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 : AccountView,
      OpenWalk s a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 ∧
      (progA = tokenProg ∨ progA = progA0) ∧ (progB = tokenProg ∨ progB = progA ∨ progB = progB0) ∧
      (OpenLayout s a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA0 progB0 true →
        OpenDone s s' a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progId ixPtr true) := by
  unfold openPool at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨r, s1, h1, h⟩ := bind_ok h
  have hs := (pure_ok h).2; subst hs
  obtain ⟨auth, mintA, mintB, vaultA, vaultB, lpMint, sysProg, tokenProg, progA, progB, progA0, progB0, walk, hpa, hpb,
    hd⟩ := openCore_ok_lp hA0 h1
  exact ⟨auth, mintA, mintB, vaultA, vaultB, lpMint, sysProg, tokenProg, progA, progB, progA0, progB0, walk, hpa, hpb,
    fun hl => (hd hl).2⟩

/-- Where the loader put a launch's accounts: as an opening's (with no LP mint), then the creator and the creator's
A account; the two token accounts' data within 10 MiB. -/
def CurveLayout (s : SvmState) (pool auth mintA mintB vaultA vaultB sysProg tokenProg progA0 progB0 creator creatorA :
    AccountView) (ixPtr : UInt64) : Prop :=
  OpenLayout s pool auth mintA mintB vaultA vaultB vaultB sysProg tokenProg progA0 progB0 false ∧
  AboveStack s.stackSp creator ∧ AboveStack s.stackSp creatorA ∧ progB0.toNat + 8 ≤ creator.toNat ∧
  creator.toNat + 10336 ≤ creatorA.toNat ∧
  s.readU64 (vaultA + 80) ≤ 10485760 ∧ s.readU64 (creatorA + 80) ≤ 10485760 ∧
  creatorA.toNat + 10336 ≤ ixPtr.toNat ∧ ixPtr.toNat + 2 ^ 24 < 2 ^ 64

/-- What a successful launch did: an opening as `OpenDone` says (to the state `s1`), then the creator, who signed,
paid exactly `amount A` from an account they own into vault A, the pool counted it as its A reserve and recorded
the virtual B reserve; nothing else changed but those, and 576 bytes of stack in all. (The instruction data lies after
the accounts, as the loader serializes it.) -/
def CurveDone (s s' : SvmState) (pool auth mintA mintB vaultA vaultB sysProg tokenProg progA progB creator creatorA :
    AccountView) (progId ixPtr : UInt64) : Prop :=
  let virtB := s.readU64 (ixPtr + 4)
  let amountA := s.readU64 (ixPtr + 12)
  ∃ s1 : SvmState, OpenDone s s1 pool auth mintA mintB vaultA vaultB vaultB sysProg tokenProg progA progB progId ixPtr
      false ∧
    s.readU8 (creator + 1) ≠ 0 ∧ 0 < virtB.toNat ∧ 0 < amountA.toNat ∧
    bytesAt s.mem (creatorA + 120) 32 = bytesAt s.mem (creator + 8) 32 ∧
    amountA.toNat ≤ (s.readU64 (creatorA + 152)).toNat ∧
    (s'.readU64 (creatorA + 152)).toNat = (s.readU64 (creatorA + 152)).toNat - amountA.toNat ∧
    (s'.readU64 (vaultA + 152)).toNat = (s.readU64 (vaultA + 152)).toNat + amountA.toNat ∧
    s'.readU64 (pool + 296) = amountA ∧ s'.readU64 (pool + 328) = virtB ∧
    (∀ x : UInt64, x.toNat + 576 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat →
      Outside x (creatorA + 152) → Outside x (vaultA + 152) → Outside x (pool + 296) → Outside x (pool + 328) →
      s'.mem x = s1.mem x)

set_option maxHeartbeats 4000000 in
theorem openCurve_ok {a0 : AccountView} {progId ixPtr ixLen : UInt64} {s s' : SvmState} {u : Unit}
    (hA0 : AllocateZeroSpec s.cpiHandler)
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (h : openCurve a0 progId ixPtr ixLen s = .ok u s') :
    ∃ auth mintA mintB vaultA vaultB sysProg tokenProg progA progB progA0 progB0 creator creatorA : AccountView,
      CurveCoreWalk s a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA progB progA0 progB0 ∧
      CreatorWalk s a0 progId ixPtr creator creatorA ∧
      (progA = tokenProg ∨ progA = progA0) ∧ (progB = tokenProg ∨ progB = progA ∨ progB = progB0) ∧
      (CurveLayout s a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA0 progB0 creator creatorA ixPtr →
        CurveDone s s' a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA progB creator creatorA progId
          ixPtr) := by
  unfold openCurve at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨⟨last, mA, vA, pA, au⟩, s1, hoc, h⟩ := bind_ok h
  dsimp only at h
  obtain ⟨auth, mintA, mintB, vaultA, vaultB, lpMint, sysProg, tokenProg, progA, progB, progA0, progB0, walk, hpa, hpb,
    hlp, hd⟩ := openCore_ok_curve hA0 hoc
  rw [hlp] at hd
  obtain ⟨creator, s2, step1, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step1; rw [hs] at step1 h
  obtain ⟨creatorA, s2, step2, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step2; rw [hs] at step2 h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h
  rw [show AccountView.isSigner creator s1 = .ok (s1.readU8 (creator + 1) != 0) s1 from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h; obtain ⟨hcs, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  have h := load64_ok h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h; obtain ⟨hva, hs⟩ := require_ok h1; rw [hs] at h
  have h := load8_ok h
  obtain ⟨_, s2, ht, h⟩ := bind_ok h
  obtain ⟨_, s3, hw1, hfin⟩ := bind_ok h
  refine ⟨auth, mintA, mintB, vaultA, vaultB, sysProg, tokenProg, progA, progB, progA0, progB0, creator, creatorA,
    walk, ⟨last, mA, vA, pA, au, s1, hoc, step1, step2, trivial⟩, hpa, hpb, fun hl => ?_⟩
  clear walk step1 step2
  obtain ⟨hol, Ac, AcA, hc1, hc2, hmv, hmc, hix1, hix2⟩ := hl
  obtain ⟨hr, hod⟩ := hd hol
  simp only [Prod.mk.injEq] at hr
  obtain ⟨e1, e2, e3, e4, e5⟩ := hr
  subst last mA vA pA au
  have hod' := hod
  obtain ⟨-, -, -, -, -, kA, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, -, ofr,
    osp, oh, hMA, -⟩ := hod'
  obtain ⟨hsp, hab, hspc, hB0, hfA, hfB⟩ := hol
  simp only [List.mem_cons, List.mem_nil_iff, or_false, forall_eq_or_imp, forall_eq] at hab
  obtain ⟨Ap, Aa, AmA, AmB, AvA, AvB, -, Asy, Atp, ApA0, ApB0⟩ := hab
  simp only [Bool.false_eq_true, ite_false, List.cons_append, List.nil_append, List.append_nil, Spaced] at hspc
  obtain ⟨d1, d2, d3, d4, d5, d6, d7, d8, -⟩ := hspc
  have ⟨p1, p2⟩ := Ap; have ⟨a1, a2⟩ := Aa; have ⟨mA1, mA2⟩ := AmA; have ⟨mB1, mB2⟩ := AmB
  have ⟨vA1, vA2⟩ := AvA; have ⟨vB1, vB2⟩ := AvB; have ⟨sy1, sy2⟩ := Asy
  have ⟨tp1, tp2⟩ := Atp; have ⟨pA1, pA2⟩ := ApA0; have ⟨pB1, pB2⟩ := ApB0
  have ⟨c1, c2⟩ := Ac; have ⟨cA1, cA2⟩ := AcA
  have ApA : AboveStack s.stackSp progA := by rcases hpa with e | e <;> rw [e] <;> assumption
  have ⟨qA1, qA2⟩ := ApA
  have hqA : tokenProg.toNat ≤ progA.toNat := by rcases hpa with e | e <;> rw [e] <;> omega
  have s200 : (s.stackSp - 200).toNat + 200 = s.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simpa using (show 200 ≤ s.stackSp.toNat by omega)))]
    simp; omega
  have s1N : s1.stackSp.toNat + 200 = s.stackSp.toNat := by rw [osp]; exact s200
  -- the opening's frame, as a predicate
  have F1 : ∀ x : UInt64, (x.toNat + 200 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      (x.toNat < a0.toNat + 88 ∨ a0.toNat + 296 ≤ x.toNat) → s1.mem x = s.mem x := fun x ⟨h1, h2⟩ => ofr x h1 h2
  have hT : TransferCheckedSpecFor MintHarmless s1.cpiHandler (key s (progA + 8)) := by
    rw [oh]; rcases kA with e | e <;> rw [e] <;> assumption
  have s1A : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack s1.stackSp a := fun a ha => ha.mono (by omega)
  obtain ⟨T1, T1sp, -⟩ := Kit.tokenTransferChecked_ok (K := key s (progA + 8)) (by omega)
    (s1A _ ApA) (s1A _ AcA) (s1A _ AmA) (s1A _ AvA) (s1A _ Ac) hT
    (key_of_frame F1 fun k hk => by fr_omega)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame F1 (fun k hk => by fr_omega), rd_of_frame F1 (fun k hk => by fr_omega)]; exact ⟨hmc, hmv⟩)
    (harmless_at hMA.1 hMA.2 (by omega) (by omega) (by omega) fun x h1 h2 => F1 x ⟨Or.inr (by omega), by omega⟩)
    ht
  obtain ⟨-, -, tc3, -, tb1, tb2, tb3, -, F2⟩ := T1
  have s1M : (s1.stackSp - 376).toNat + 376 = s1.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  -- the two counts written
  unfold storeU64 rawStoreU64 AccountView.dataPtr at hw1 hfin
  simp only [SvmStep.ok.injEq, ABI.accDataOffset, offResA, offVirtB, UInt64.add_assoc, UInt64.reduceAdd] at hw1 hfin
  obtain ⟨-, hs3⟩ := hw1; obtain ⟨-, hs'⟩ := hfin
  have rdS : ∀ a : UInt64, a.toNat + 8 ≤ a0.toNat + 296 ∨ a0.toNat + 336 ≤ a.toNat →
      a.toNat + 8 < 2 ^ 64 → s'.readU64 a = s2.readU64 a := by
    intro a ha ha'
    rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs3,
      readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega)]
  have ix4 : s1.readU64 (ixPtr + 4) = s.readU64 (ixPtr + 4) := rd_of_frame F1 fun k hk => by fr_omega
  have ix12 : s1.readU64 (ixPtr + 12) = s.readU64 (ixPtr + 12) := rd_of_frame F1 fun k hk => by fr_omega
  rw [ix12] at tb1 tb2 tb3 hs3 hva
  rw [ix4] at hs' hva
  simp only [Bool.and_eq_true, decide_eq_true_eq] at hva
  unfold CurveDone
  dsimp only
  refine ⟨s1, hod, ?_, UInt64.lt_iff_toNat_lt.mp hva.1, UInt64.lt_iff_toNat_lt.mp hva.2, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · have := F1 (creator + 1) ⟨by fr_omega, by fr_omega⟩
    simp only [bne_iff_ne, ne_eq] at hcs
    show s.mem (creator + 1) ≠ 0
    rw [← this]; exact hcs
  · rw [← bytes_of_frame F1 (fun i hi => by fr_omega) (a := creatorA + 120),
      ← bytes_of_frame F1 (fun i hi => by fr_omega) (a := creator + 8)]; exact tc3
  · rw [← rd_of_frame F1 (fun k hk => by fr_omega) (a := creatorA + 152)]; exact tb2
  · rw [rdS _ (by fr_omega) (by fr_omega), tb1, rd_of_frame F1 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), tb3, rd_of_frame F1 (fun k hk => by fr_omega)]
  · rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs3,
      readU64_writeU64_same]
  · rw [← hs', readU64_writeU64_same]
  · intro x hx o1 o2 o3 o4
    rw [← hs', mem_writeU64_outside _ _ _ _ (by fr_omega) o4, ← hs3, mem_writeU64_outside _ _ _ _ (by fr_omega) o3]
    exact F2 x (by omega) o1 o2

set_option linter.unusedSimpArgs false in
/-- The AMM's entrypoint (`LeanAmm.entrypoint`): a successful run whose instruction is byte 0 parsed its input without
changing anything, and then did what `openPool_ok` says. -/
theorem entrypoint_openPool {input : Ptr} {s s' : SvmState} {u : Unit}
    (hA0 : AllocateZeroSpec s.cpiHandler)
    (h : entrypoint input s = .ok u s') :
    ∃ n a0 ix progId, Input.parseIxOnly input s = .ok (n, a0, ix, progId) s ∧
      (s.readU8 ix.ptr = 0 →
        ∃ auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 : AccountView,
          OpenWalk s a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 ∧
          (progA = tokenProg ∨ progA = progA0) ∧ (progB = tokenProg ∨ progB = progA ∨ progB = progB0) ∧
          (OpenLayout s a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA0 progB0 true →
            OpenDone s s' a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progId ix.ptr true)) := by
  unfold entrypoint at h
  obtain ⟨⟨n, a0, ix, progId⟩, s1, h1, h2⟩ := bind_ok h
  have hs := parseIxOnly_ok h1; rw [hs] at h1 h2
  refine ⟨n, a0, ix, progId, h1, fun hop => ?_⟩
  dsimp only at h2
  obtain ⟨_, s2, h3, h4⟩ := bind_ok h2; obtain ⟨-, hs⟩ := require_ok h3; rw [hs] at h4
  have h5 := load8_ok h4
  rw [UInt64.add_zero, hop] at h5
  simp only [show ((0 : UInt8) == 0) = true from rfl, Bool.false_eq_true, ite_false, ite_true] at h5
  obtain ⟨_, s3, h6, h7⟩ := bind_ok h5; obtain ⟨-, hs⟩ := require_ok h6; rw [hs] at h7
  exact openPool_ok hA0 h7

/-- The AMM's entrypoint (`LeanAmm.entrypoint`): a successful run whose instruction is byte 4 parsed its input without
changing anything, and then did what `openCurve_ok` says. -/
theorem entrypoint_openCurve {input : Ptr} {s s' : SvmState} {u : Unit}
    (hA0 : AllocateZeroSpec s.cpiHandler)
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (h : entrypoint input s = .ok u s') :
    ∃ n a0 ix progId, Input.parseIxOnly input s = .ok (n, a0, ix, progId) s ∧
      (s.readU8 ix.ptr = 4 →
        ∃ auth mintA mintB vaultA vaultB sysProg tokenProg progA progB progA0 progB0 creator creatorA : AccountView,
          CurveCoreWalk s a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA progB progA0 progB0 ∧
          CreatorWalk s a0 progId ix.ptr creator creatorA ∧
          (progA = tokenProg ∨ progA = progA0) ∧ (progB = tokenProg ∨ progB = progA ∨ progB = progB0) ∧
          (CurveLayout s a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA0 progB0 creator creatorA ix.ptr →
            CurveDone s s' a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA progB creator creatorA progId
              ix.ptr)) := by
  unfold entrypoint at h
  obtain ⟨⟨n, a0, ix, progId⟩, s1, h1, h2⟩ := bind_ok h
  have hs := parseIxOnly_ok h1; rw [hs] at h1 h2
  refine ⟨n, a0, ix, progId, h1, fun hop => ?_⟩
  dsimp only at h2
  obtain ⟨_, s2, h3, h4⟩ := bind_ok h2; obtain ⟨-, hs⟩ := require_ok h3; rw [hs] at h4
  have h5 := load8_ok h4
  rw [UInt64.add_zero, hop] at h5
  simp only [show ((4 : UInt8) == 0) = false from rfl, show ((4 : UInt8) == 1) = false from rfl, show ((4 : UInt8) == 2) = false from rfl, show ((4 : UInt8) == 3) = false from rfl, show ((4 : UInt8) == 4) = true from rfl, Bool.false_eq_true, ite_false, ite_true] at h5
  obtain ⟨_, s3, h6, h7⟩ := bind_ok h5; obtain ⟨-, hs⟩ := require_ok h6; rw [hs] at h7
  exact openCurve_ok hA0 hT1 hT2 h7

end AmmProofs
