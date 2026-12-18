import AmmProofs.Swap

/-!
# Deposits and withdrawals on the live AMM: fund safety

Of `LeanAmm.deposit` and `LeanAmm.withdraw` themselves (nothing in `LeanAmm/` changes). Both begin with
`liquidityAccounts`, which walks fourteen accounts and checks them; `liquidityAccounts_ok` says what a success
of it means. `deposit_ok` and `withdraw_ok` then say, given where the loader put the accounts (`LiqLayout`), and
under the token programs' specs (`TransferCheckedSpecFor MintHarmless` for SPL Token and Token-2022, `MintToSpec`
and `BurnSpec` for the LP token, which is an SPL Token mint) and given that the pool's mints are harmless
(`MintOk`), what the instruction did, in the style of `swap_ok`.

The account walk is part of the conclusion. The loader and mint conditions apply to
the cursors reached by the program on this input.
-/

namespace AmmProofs

open LeanSVM LeanSVM.CPI Kit LeanAmm

/-- Two token-program slots. Keep the physical cursors separate from the accounts
resolved by duplicate markers, since the layout concerns the physical cursors. -/
def TokenSlots (s : SvmState) (i : UInt8) (tokenProg progA0 progB0 progA progB : AccountView) : Prop :=
  AccountView.nextCursor tokenProg s = .ok progA0 s ∧
  tokenProgramAt progA0 i tokenProg i tokenProg s = .ok progA s ∧
  AccountView.nextCursor progA0 s = .ok progB0 s ∧
  tokenProgramAt progB0 i tokenProg (i + 1) progA s = .ok progB s

def LiquidityWalk (s : SvmState) (l : Liquidity) (progA0 progB0 : AccountView) : Prop :=
  DistinctWalk s l.user [l.pool, l.auth, l.mintA, l.mintB, l.vaultA, l.vaultB, l.userA, l.userB,
    l.lpMint, l.userLp, l.tokenProg] ∧
  TokenSlots s 11 l.tokenProg progA0 progB0 l.progA l.progB

/-- What a successful `liquidityAccounts` checked: it changed nothing; the user signed; the pool is this
program's; the token program is SPL Token; the authority, mints, vaults and LP mint are the ones the pool
recorded; the two token programs for A and B are SPL Token or Token-2022, each the token program, A's, or the
account in its slot. -/
theorem liquidityAccounts_ok {a0 : AccountView} {progId : Ptr} {l : Liquidity} {s s' : SvmState}
    (h : liquidityAccounts a0 progId s = .ok l s') :
    s' = s ∧ l.user = a0 ∧ s.readU8 (a0 + 1) ≠ 0 ∧ key s (l.pool + 40) = key s progId ∧
    key s (l.tokenProg + 8) = tokenProgramKey ∧
    key s (l.pool + 88 + offAuth) = key s (l.auth + 8) ∧
    key s (l.pool + 88 + offMintA) = key s (l.mintA + 8) ∧ key s (l.pool + 88 + offMintB) = key s (l.mintB + 8) ∧
    key s (l.pool + 88 + offVaultA) = key s (l.vaultA + 8) ∧
    key s (l.pool + 88 + offVaultB) = key s (l.vaultB + 8) ∧
    key s (l.pool + 88 + offLpMint) = key s (l.lpMint + 8) ∧
    (key s (l.progA + 8) = tokenProgramKey ∨ key s (l.progA + 8) = token2022Key) ∧
    (key s (l.progB + 8) = tokenProgramKey ∨ key s (l.progB + 8) = token2022Key) ∧
    ∃ progA0 progB0 : AccountView, LiquidityWalk s l progA0 progB0 ∧
      (l.progA = l.tokenProg ∨ l.progA = progA0) ∧
      (l.progB = l.tokenProg ∨ l.progB = l.progA ∨ l.progB = progB0) := by
  unfold liquidityAccounts at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := requireNonDup_ok h1; rw [hs] at h
  obtain ⟨pool, s1, step1, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step1; rw [hs] at step1 h
  obtain ⟨auth, s1, step2, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step2; rw [hs] at step2 h
  obtain ⟨mintA, s1, step3, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step3; rw [hs] at step3 h
  obtain ⟨mintB, s1, step4, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step4; rw [hs] at step4 h
  obtain ⟨vaultA, s1, step5, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step5; rw [hs] at step5 h
  obtain ⟨vaultB, s1, step6, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step6; rw [hs] at step6 h
  obtain ⟨userA, s1, step7, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step7; rw [hs] at step7 h
  obtain ⟨userB, s1, step8, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step8; rw [hs] at step8 h
  obtain ⟨lpMint, s1, step9, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step9; rw [hs] at step9 h
  obtain ⟨userLp, s1, step10, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step10; rw [hs] at step10 h
  obtain ⟨tokenProg, s1, step11, h⟩ := bind_ok h; obtain ⟨hs, -⟩ := nextDistinct_ok step11; rw [hs] at step11 h
  obtain ⟨progA0, s1, step12, h⟩ := bind_ok h; have hs := nextCursor_ok step12; rw [hs] at step12 h
  obtain ⟨progA, s1, step13, h⟩ := bind_ok h; obtain ⟨hs, hpa⟩ := tokenProgramAt_ok' step13; rw [hs] at step13 h
  obtain ⟨progB0, s1, step14, h⟩ := bind_ok h; have hs := nextCursor_ok step14; rw [hs] at step14 h
  obtain ⟨progB, s1, step15, h⟩ := bind_ok h; obtain ⟨hs, hpb⟩ := tokenProgramAt_ok' step15; rw [hs] at step15 h
  obtain ⟨sig, s1, h1, h⟩ := bind_ok h
  rw [show AccountView.isSigner a0 s = .ok (s.readU8 (a0 + 1) != 0) s from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hsig, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hown⟩ := checkPool_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨htp, hs⟩ := Kit.checkTokenProg_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, r1⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, r2⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, r3⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, r4⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, r5⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, r6⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨rfl, hs⟩ := pure_ok h
  have hkA : key s (progA + 8) = tokenProgramKey ∨ key s (progA + 8) = token2022Key := by
    rcases hpa with e | e | ⟨e, k⟩ <;> subst e
    · exact Or.inl htp
    · exact Or.inl htp
    · exact k
  have hkB : key s (progB + 8) = tokenProgramKey ∨ key s (progB + 8) = token2022Key := by
    rcases hpb with e | e | ⟨e, k⟩ <;> subst e
    · exact Or.inl htp
    · exact hkA
    · exact k
  refine ⟨hs, rfl, by simpa using hsig, hown, htp, r1, r2, r3, r4, r5, r6, hkA, hkB, progA0, progB0,
    ⟨⟨step1, step2, step3, step4, step5, step6, step7, step8, step9, step10, step11, trivial⟩,
      ⟨step12, step13, step14, step15⟩⟩, ?_, ?_⟩
  · rcases hpa with e | e | ⟨e, -⟩
    · exact Or.inl e
    · exact Or.inl e
    · exact Or.inr e
  · rcases hpb with e | e | ⟨e, -⟩
    · exact Or.inl e
    · exact Or.inr (Or.inl e)
    · exact Or.inr (Or.inr e)

/-- Where the loader put a deposit's or a withdrawal's accounts: above the stack, which has the 1,184 bytes the
instruction's calls use, the twelve full accounts in order and apart, then the slots of A's and B's token
programs; and the six token accounts' data within Solana's 10 MiB. -/
def LiqLayout (s : SvmState) (l : Liquidity) (progA0 progB0 : AccountView) : Prop :=
  1184 ≤ s.stackSp.toNat ∧
  (∀ a ∈ [l.user, l.pool, l.auth, l.mintA, l.mintB, l.vaultA, l.vaultB, l.userA, l.userB, l.lpMint, l.userLp,
    l.tokenProg, progA0, progB0], AboveStack s.stackSp a) ∧
  Spaced [l.user, l.pool, l.auth, l.mintA, l.mintB, l.vaultA, l.vaultB, l.userA, l.userB, l.lpMint, l.userLp,
    l.tokenProg, progA0] ∧ progA0.toNat + 8 ≤ progB0.toNat ∧
  s.readU64 (l.vaultA + 80) ≤ 10485760 ∧ s.readU64 (l.vaultB + 80) ≤ 10485760 ∧
  s.readU64 (l.userA + 80) ≤ 10485760 ∧ s.readU64 (l.userB + 80) ≤ 10485760 ∧
  s.readU64 (l.lpMint + 80) ≤ 10485760 ∧ s.readU64 (l.userLp + 80) ≤ 10485760

/-- What a successful withdrawal did, from the state `s` it began in: see `withdraw_ok`. -/
def WithdrawDone (s s' : SvmState) (l : Liquidity) (ixPtr : UInt64) : Prop :=
  let shares := s.readU64 (ixPtr + 1)
  let minA := s.readU64 (ixPtr + 9)
  let minB := s.readU64 (ixPtr + 17)
  let resA := s.readU64 (AccountView.dataPtr l.pool + offResA)
  let resB := s.readU64 (AccountView.dataPtr l.pool + offResB)
  let supply := s.readU64 (AccountView.dataPtr l.pool + offShares)
  let authKey := bytesAt s.mem (l.auth + 8) 32
  ∃ outA outB : UInt64,
    outA.toNat = Math.payout shares.toNat resA.toNat supply.toNat ∧
    outB.toNat = Math.payout shares.toNat resB.toNat supply.toNat ∧
    minA.toNat ≤ outA.toNat ∧ minB.toNat ≤ outB.toNat ∧ outA.toNat ≤ resA.toNat ∧ outB.toNat ≤ resB.toNat ∧
    -- the shares burnt, by their holder
    bytesAt s.mem (l.userLp + 120) 32 = bytesAt s.mem (l.user + 8) 32 ∧
    shares.toNat ≤ (s.readU64 (l.userLp + 152)).toNat ∧
    (s'.readU64 (l.userLp + 152)).toNat = (s.readU64 (l.userLp + 152)).toNat - shares.toNat ∧
    (s'.readU64 (l.lpMint + 124)).toNat = (s.readU64 (l.lpMint + 124)).toNat - shares.toNat ∧
    -- the payouts, from the vaults to the user
    outA.toNat ≤ (s.readU64 (l.vaultA + 152)).toNat ∧ outB.toNat ≤ (s.readU64 (l.vaultB + 152)).toNat ∧
    (s'.readU64 (l.vaultA + 152)).toNat = (s.readU64 (l.vaultA + 152)).toNat - outA.toNat ∧
    (s'.readU64 (l.vaultB + 152)).toNat = (s.readU64 (l.vaultB + 152)).toNat - outB.toNat ∧
    (s'.readU64 (l.userA + 152)).toNat = (s.readU64 (l.userA + 152)).toNat + outA.toNat ∧
    (s'.readU64 (l.userB + 152)).toNat = (s.readU64 (l.userB + 152)).toNat + outB.toNat ∧
    -- the pool's counts, and what each remaining share is worth
    (s'.readU64 (AccountView.dataPtr l.pool + offResA)).toNat = resA.toNat - outA.toNat ∧
    (s'.readU64 (AccountView.dataPtr l.pool + offResB)).toNat = resB.toNat - outB.toNat ∧
    (s'.readU64 (AccountView.dataPtr l.pool + offShares)).toNat = supply.toNat - shares.toNat ∧
    Math.locked ≤ supply.toNat - shares.toNat ∧
    (resA.toNat - outA.toNat) * supply.toNat ≥ resA.toNat * (supply.toNat - shares.toNat) ∧
    (resB.toNat - outB.toNat) * supply.toNat ≥ resB.toNat * (supply.toNat - shares.toNat) ∧
    -- tokens leave the vaults only on calls the pool's authority signed, through the program's seeds
    bytesAt s.mem (l.vaultA + 120) 32 = authKey ∧ bytesAt s.mem (l.vaultB + 120) 32 = authKey ∧
    (∀ (cs : ByteArray → Prop) (pid : ByteArray), AgaveSigners s.cpiHandler cs pid → ¬ cs authKey →
      createProgramAddress [tagBytes tagAuth, bytesAt s.mem (l.pool + 8) 32, ⟨#[s.mem (l.pool + 96)]⟩] pid =
        some authKey) ∧
    -- and nothing else
    (∀ x : UInt64, x.toNat + 1184 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat →
      Outside x (l.userLp + 152) → Outside x (l.lpMint + 124) → Outside x (l.vaultA + 152) →
      Outside x (l.vaultB + 152) → Outside x (l.userA + 152) → Outside x (l.userB + 152) →
      Outside x (AccountView.dataPtr l.pool + offResA) → Outside x (AccountView.dataPtr l.pool + offResB) →
      Outside x (AccountView.dataPtr l.pool + offShares) → s'.mem x = s.mem x)

set_option maxHeartbeats 8000000 in
theorem withdraw_ok {a0 : AccountView} {progId ixPtr ixLen : UInt64} {s s' : SvmState} {u : Unit}
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (hB : BurnSpec s.cpiHandler tokenProgramKey)
    (h : withdraw a0 progId ixPtr ixLen s = .ok u s') :
    ∃ (l : Liquidity) (progA0 progB0 : AccountView), l.user = a0 ∧ key s (l.pool + 40) = key s progId ∧
      key s (l.pool + 88 + offVaultA) = key s (l.vaultA + 8) ∧ key s (l.pool + 88 + offVaultB) = key s (l.vaultB + 8) ∧
      key s (l.pool + 88 + offLpMint) = key s (l.lpMint + 8) ∧ key s (l.pool + 88 + offAuth) = key s (l.auth + 8) ∧
      LiquidityWalk s l progA0 progB0 ∧
      (LiqLayout s l progA0 progB0 → MintOk s l.mintA l.mintB → MintOk s l.mintB l.vaultA →
        WithdrawDone s s' l ixPtr) := by
  unfold withdraw at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨l, s1, h1, h⟩ := bind_ok h
  obtain ⟨hs, hu, hsig, hown, htok, rAuth, rMA, rMB, rVA, rVB, rLp, hkA, hkB, progA0, progB0, walk, hpa, hpb⟩ :=
    liquidityAccounts_ok h1
  rw [hs] at h
  have h := load64_ok h
  have h := load64_ok h
  have h := load64_ok h
  have h := load64_ok h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  have h := load64_ok h
  have h := load64_ok h
  obtain ⟨⟨outA, outB, nA, nB, nS⟩, s1, hws, h⟩ := bind_ok h
  dsimp only at h
  have h := load8_ok h
  have h := load8_ok h
  have h := load8_ok h
  obtain ⟨_, s2, hbu, h⟩ := bind_ok h
  obtain ⟨_, s3, htA, h⟩ := bind_ok h
  obtain ⟨_, s4, htB, h⟩ := bind_ok h
  obtain ⟨_, s5, hw1, h⟩ := bind_ok h
  obtain ⟨_, s6, hw2, h⟩ := bind_ok h
  refine ⟨l, progA0, progB0, hu, hown, rVA, rVB, rLp, rAuth, walk, fun hl hMA hMB => ?_⟩
  clear walk
  obtain ⟨hsp, hab, hspc, hB0, hm1, hm2, hm3, hm4, hm5, hm6⟩ := hl
  simp only [List.mem_cons, List.mem_nil_iff, or_false, forall_eq_or_imp, forall_eq] at hab
  obtain ⟨Au, Ap, Aa, AmA, AmB, AvA, AvB, AuA, AuB, Alp, AuL, Atp, ApA0, ApB0⟩ := hab
  simp only [Spaced] at hspc
  obtain ⟨d1, d2, d3, d4, d5, d6, d7, d8, d9, d10, d11, d12, -⟩ := hspc
  have ⟨u1, u2⟩ := Au; have ⟨p1, p2⟩ := Ap; have ⟨a1, a2⟩ := Aa; have ⟨mA1, mA2⟩ := AmA
  have ⟨mB1, mB2⟩ := AmB; have ⟨vA1, vA2⟩ := AvA; have ⟨vB1, vB2⟩ := AvB; have ⟨uA1, uA2⟩ := AuA
  have ⟨uB1, uB2⟩ := AuB; have ⟨lp1, lp2⟩ := Alp; have ⟨uL1, uL2⟩ := AuL; have ⟨tp1, tp2⟩ := Atp
  have ⟨pA1, pA2⟩ := ApA0; have ⟨pB1, pB2⟩ := ApB0
  have ApA : AboveStack s.stackSp l.progA := by rcases hpa with e | e <;> rw [e] <;> assumption
  have ApB : AboveStack s.stackSp l.progB := by
    rcases hpb with e | e | e <;> rw [e] <;> assumption
  have ⟨qA1, qA2⟩ := ApA; have ⟨qB1, qB2⟩ := ApB
  have hqA : l.tokenProg.toNat ≤ l.progA.toNat := by rcases hpa with e | e <;> rw [e] <;> omega
  have hqB : l.tokenProg.toNat ≤ l.progB.toNat := by rcases hpb with e | e | e <;> rw [e] <;> omega
  -- the arithmetic, and what it leaves of the state
  obtain ⟨F1h, F1lo, F1hi, F1⟩ := withdrawStep_frame (by omega) hws
  obtain ⟨hoA, hoB, hminA, hminB, hleA, hleB, hnA, hnB, hnS, hlock, -, -, hvA, hvB⟩ :=
    AmmProofs.withdrawStep_ok _ _ _ _ _ _ s s1 outA outB nA nB nS (by omega) hws
  have hT : ∀ t : SvmState, t.cpiHandler = s.cpiHandler → ∀ p : AccountView,
      (key s (p + 8) = tokenProgramKey ∨ key s (p + 8) = token2022Key) →
      TransferCheckedSpecFor MintHarmless t.cpiHandler (key s (p + 8)) := by
    intro t ht p hp; rw [ht]; rcases hp with e | e <;> rw [e] <;> assumption
  have hbump : s1.readU8 (l.pool.dataPtr + offBump) = s.mem (l.pool + 96) := by
    show s1.mem (l.pool + 88 + 8) = _
    rw [F1 _ (by fr_omega), UInt64.add_assoc]; rfl
  rw [hbump] at htA htB
  -- the shares burnt
  have s1A : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack s1.stackSp a := fun a ha => ha.mono F1hi
  obtain ⟨Bm, Bsp, Bh⟩ := Kit.tokenBurn_ok (K := tokenProgramKey) (by omega)
    (s1A _ Atp) (s1A _ AuL) (s1A _ Alp) (s1A _ Au) (F1h ▸ hB)
    (by rw [key_of_frame F1 fun k hk => by fr_omega]; exact htok)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame F1 (fun k hk => by fr_omega), rd_of_frame F1 (fun k hk => by fr_omega)]; exact ⟨hm6, hm5⟩)
    hbu
  obtain ⟨bc1, bc2, bl1, bl2, bb1, bb2, F2⟩ := Bm
  have s1N : (s1.stackSp - 272).toNat + 272 = s1.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  have s2N : s2.stackSp.toNat + 272 = s1.stackSp.toNat := by rw [Bsp]; exact s1N
  have G2 : ∀ x : UInt64, (x.toNat + 288 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.userLp + 152) ∧ Outside x (l.lpMint + 124) → s2.mem x = s.mem x := by
    intro x ⟨hx, o1, o2⟩
    rw [F2 x (by omega) o1 o2, F1 x (by omega)]
  have s2H : s2.cpiHandler = s.cpiHandler := Bh.trans F1h
  have s2A : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack s2.stackSp a := fun a ha => ha.mono (by omega)
  have Aks : AboveStack s.stackSp l.pool.keyPtr := by unfold AboveStack; fr_omega
  -- the payout in A, signed for the pool's authority
  obtain ⟨TA, PA, TAsp, TAh⟩ := Kit.tokenTransferCheckedSigned_ok (K := key s (l.progA + 8)) (by omega)
    (s2A _ ApA) (s2A _ AvA) (s2A _ AmA) (s2A _ AuA) (s2A _ Aa) (s2A _ Aks) (hT s2 s2H l.progA hkA)
    (key_of_frame G2 fun k hk => by fr_omega)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame G2 (fun k hk => by fr_omega), rd_of_frame G2 (fun k hk => by fr_omega)]; exact ⟨hm1, hm3⟩)
    (harmless_at hMA.1 hMA.2 (by omega) (by omega) (by omega) fun x h1 h2 =>
      G2 x ⟨Or.inr (by omega), by fr_omega, by fr_omega⟩)
    htA
  obtain ⟨ac1, ac2, ac3, -, ab1, ab2, ab3, -, F3⟩ := TA
  have s2M : (s2.stackSp - 448).toNat + 448 = s2.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  have s3N : s3.stackSp.toNat + 448 = s2.stackSp.toNat := by rw [TAsp]; exact s2M
  have G3 : ∀ x : UInt64, (x.toNat + 736 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.userLp + 152) ∧ Outside x (l.lpMint + 124) ∧ Outside x (l.vaultA + 152) ∧
      Outside x (l.userA + 152) → s3.mem x = s.mem x := by
    intro x ⟨hx, o1, o2, o3, o4⟩
    rw [F3 x (by omega) o3 o4, G2 x ⟨by omega, o1, o2⟩]
  have s3H : s3.cpiHandler = s.cpiHandler := TAh.trans s2H
  have s3A : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack s3.stackSp a := fun a ha => ha.mono (by omega)
  -- the payout in B
  obtain ⟨TB, -, TBsp, TBh⟩ := Kit.tokenTransferCheckedSigned_ok (K := key s (l.progB + 8)) (by omega)
    (s3A _ ApB) (s3A _ AvB) (s3A _ AmB) (s3A _ AuB) (s3A _ Aa) (s3A _ Aks) (hT s3 s3H l.progB hkB)
    (key_of_frame G3 fun k hk => by fr_omega)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame G3 (fun k hk => by fr_omega), rd_of_frame G3 (fun k hk => by fr_omega)]; exact ⟨hm2, hm4⟩)
    (harmless_at hMB.1 hMB.2 (by omega) (by omega) (by omega) fun x h1 h2 =>
      G3 x ⟨Or.inr (by omega), by fr_omega, by fr_omega, by fr_omega, by fr_omega⟩)
    htB
  obtain ⟨bc1', bc2', bc3', -, bb1', bb2', bb3', -, F4⟩ := TB
  have s3M : (s3.stackSp - 448).toNat + 448 = s3.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  have G4 : ∀ x : UInt64, (x.toNat + 1184 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.userLp + 152) ∧ Outside x (l.lpMint + 124) ∧ Outside x (l.vaultA + 152) ∧
      Outside x (l.userA + 152) ∧ Outside x (l.vaultB + 152) ∧ Outside x (l.userB + 152) → s4.mem x = s.mem x := by
    intro x ⟨hx, o1, o2, o3, o4, o5, o6⟩
    rw [F4 x (by omega) o5 o6, G3 x ⟨by omega, o1, o2, o3, o4⟩]
  have H43 : ∀ x : UInt64, (x.toNat + 1184 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.vaultB + 152) ∧ Outside x (l.userB + 152) → s4.mem x = s3.mem x := by
    intro x ⟨hx, o5, o6⟩; exact F4 x (by omega) o5 o6
  have H42 : ∀ x : UInt64, (x.toNat + 1184 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.vaultA + 152) ∧ Outside x (l.userA + 152) ∧ Outside x (l.vaultB + 152) ∧
      Outside x (l.userB + 152) → s4.mem x = s2.mem x := by
    intro x ⟨hx, o3, o4, o5, o6⟩; rw [F4 x (by omega) o5 o6, F3 x (by omega) o3 o4]
  -- the three counts written
  unfold storeU64 rawStoreU64 at hw1 hw2 h
  simp only [SvmStep.ok.injEq] at hw1 hw2 h
  obtain ⟨-, hs5⟩ := hw1; obtain ⟨-, hs6⟩ := hw2; obtain ⟨-, hs'⟩ := h
  have rdS : ∀ a : UInt64, a.toNat + 8 ≤ l.pool.toNat + 296 ∨ l.pool.toNat + 320 ≤ a.toNat →
      a.toNat + 8 < 2 ^ 64 → s'.readU64 a = s4.readU64 a := by
    intro a ha ha'
    rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs6,
      readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs5,
      readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega)]
  unfold WithdrawDone
  dsimp only
  refine ⟨outA, outB, hoA, hoB, hminA, hminB, hleA, hleB, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_,
    by rw [← hnS]; exact hlock, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · rw [← bytes_of_frame F1 (fun i hi => by fr_omega) (a := l.userLp + 120),
      ← bytes_of_frame F1 (fun i hi => by fr_omega) (a := l.user + 8)]; exact bc2
  · rw [← rd_of_frame F1 (fun k hk => by fr_omega) (a := l.userLp + 152)]; exact bl1
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame H42 (fun k hk => by fr_omega), bb1,
      rd_of_frame F1 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame H42 (fun k hk => by fr_omega), bb2,
      rd_of_frame F1 (fun k hk => by fr_omega)]
  · rw [← rd_of_frame G2 (fun k hk => by fr_omega) (a := l.vaultA + 152)]; exact ab2
  · rw [← rd_of_frame G3 (fun k hk => by fr_omega) (a := l.vaultB + 152)]; exact bb2'
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame H43 (fun k hk => by fr_omega), ab1,
      rd_of_frame G2 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), bb1', rd_of_frame G3 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame H43 (fun k hk => by fr_omega), ab3,
      rd_of_frame G2 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), bb3', rd_of_frame G3 (fun k hk => by fr_omega)]
  · rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs6,
      readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs5,
      readU64_writeU64_same, hnA]
  · rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs6,
      readU64_writeU64_same, hnB]
  · rw [← hs', readU64_writeU64_same, hnS]
  · rw [← hnA, ← hnS]; exact hvA
  · rw [← hnB, ← hnS]; exact hvB
  · rw [← bytes_of_frame G2 (fun i hi => by fr_omega) (a := l.vaultA + 120),
      ← bytes_of_frame G2 (fun i hi => by fr_omega) (a := l.auth + 8)]; exact ac3
  · rw [← bytes_of_frame G3 (fun i hi => by fr_omega) (a := l.vaultB + 120),
      ← bytes_of_frame G3 (fun i hi => by fr_omega) (a := l.auth + 8)]; exact bc3'
  · intro cs pid hA hns
    have hkA' : bytesAt s2.mem (l.auth + 8) 32 = bytesAt s.mem (l.auth + 8) 32 :=
      bytes_of_frame G2 (fun i hi => by fr_omega)
    have hkP : bytesAt s2.mem l.pool.keyPtr 32 = bytesAt s.mem (l.pool + 8) 32 :=
      bytes_of_frame G2 (fun i hi => by fr_omega)
    have := PA cs pid (s2H ▸ hA) (hkA' ▸ hns)
    rw [hkA', hkP] at this
    exact this
  · intro x hx o1 o2 o3 o4 o5 o6 o7 o8 o9
    rw [← hs', mem_writeU64_outside _ _ _ _ (by fr_omega) o9, ← hs6, mem_writeU64_outside _ _ _ _ (by fr_omega) o8,
      ← hs5, mem_writeU64_outside _ _ _ _ (by fr_omega) o7]
    exact G4 x ⟨hx, o1, o2, o3, o5, o4, o6⟩

/-! ## Deposits -/

/-- What both kinds of deposit do once their amounts are worked out (as `LeanAmm.deposit`'s code is, in each
branch): take `amtA` and `amtB` from the user into the vaults, mint `mintAmt` LP tokens to the user, signed for
the pool's authority, and write the pool's three counts. -/
def depositTail (l : Liquidity) (amtA amtB : UInt64) (decA decB : UInt8) (mintAmt : UInt64) (bump : UInt8)
    (nA nB nS : UInt64) : SolanaM Unit := do
  tokenTransferChecked l.progA l.userA l.mintA l.vaultA l.user amtA decA
  tokenTransferChecked l.progB l.userB l.mintB l.vaultB l.user amtB decB
  tokenMintToSigned l.tokenProg l.lpMint l.userLp l.auth mintAmt tagAuth (AccountView.keyPtr l.pool) bump
  storeU64 (AccountView.dataPtr l.pool) offResA nA
  storeU64 (AccountView.dataPtr l.pool) offResB nB
  storeU64 (AccountView.dataPtr l.pool) offShares nS

/-- What the tail of a deposit did, seen from the state `s` the deposit began in. -/
def TailDone (s s' : SvmState) (l : Liquidity) (amtA amtB mintAmt nA nB nS : UInt64) (bump : UInt8) : Prop :=
  let authKey := bytesAt s.mem (l.auth + 8) 32
  amtA.toNat ≤ (s.readU64 (l.userA + 152)).toNat ∧ amtB.toNat ≤ (s.readU64 (l.userB + 152)).toNat ∧
  (s'.readU64 (l.vaultA + 152)).toNat = (s.readU64 (l.vaultA + 152)).toNat + amtA.toNat ∧
  (s'.readU64 (l.vaultB + 152)).toNat = (s.readU64 (l.vaultB + 152)).toNat + amtB.toNat ∧
  (s'.readU64 (l.userA + 152)).toNat = (s.readU64 (l.userA + 152)).toNat - amtA.toNat ∧
  (s'.readU64 (l.userB + 152)).toNat = (s.readU64 (l.userB + 152)).toNat - amtB.toNat ∧
  (s'.readU64 (l.lpMint + 124)).toNat = (s.readU64 (l.lpMint + 124)).toNat + mintAmt.toNat ∧
  (s'.readU64 (l.userLp + 152)).toNat = (s.readU64 (l.userLp + 152)).toNat + mintAmt.toNat ∧
  s'.readU64 (AccountView.dataPtr l.pool + offResA) = nA ∧ s'.readU64 (AccountView.dataPtr l.pool + offResB) = nB ∧
  s'.readU64 (AccountView.dataPtr l.pool + offShares) = nS ∧
  bytesAt s.mem (l.lpMint + 88) 4 = ⟨#[1, 0, 0, 0]⟩ ∧ bytesAt s.mem (l.lpMint + 92) 32 = authKey ∧
  (∀ (cs : ByteArray → Prop) (pid : ByteArray), AgaveSigners s.cpiHandler cs pid → ¬ cs authKey →
    createProgramAddress [tagBytes tagAuth, bytesAt s.mem (l.pool + 8) 32, ⟨#[bump]⟩] pid = some authKey) ∧
  (∀ x : UInt64, x.toNat + 1184 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat →
    Outside x (l.userLp + 152) → Outside x (l.lpMint + 124) → Outside x (l.vaultA + 152) →
    Outside x (l.vaultB + 152) → Outside x (l.userA + 152) → Outside x (l.userB + 152) →
    Outside x (AccountView.dataPtr l.pool + offResA) → Outside x (AccountView.dataPtr l.pool + offResB) →
    Outside x (AccountView.dataPtr l.pool + offShares) → s'.mem x = s.mem x)

set_option maxHeartbeats 8000000 in
theorem depositTail_ok {s S s' : SvmState} {l : Liquidity} {progA0 progB0 : AccountView}
    {amtA amtB mintAmt nA nB nS : UInt64} {decA decB bump : UInt8} {u : Unit}
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (hM : MintToSpec s.cpiHandler tokenProgramKey)
    (hl : LiqLayout s l progA0 progB0) (hMA : MintOk s l.mintA l.mintB) (hMB : MintOk s l.mintB l.vaultA)
    (htok : key s (l.tokenProg + 8) = tokenProgramKey)
    (hkA : key s (l.progA + 8) = tokenProgramKey ∨ key s (l.progA + 8) = token2022Key)
    (hkB : key s (l.progB + 8) = tokenProgramKey ∨ key s (l.progB + 8) = token2022Key)
    (hpa : l.progA = l.tokenProg ∨ l.progA = progA0)
    (hpb : l.progB = l.tokenProg ∨ l.progB = l.progA ∨ l.progB = progB0)
    (F0h : S.cpiHandler = s.cpiHandler) (F0lo : s.stackSp.toNat ≤ S.stackSp.toNat + 32)
    (F0hi : S.stackSp.toNat ≤ s.stackSp.toNat)
    (F0 : ∀ x : UInt64, x.toNat + 32 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat → S.mem x = s.mem x)
    (h : depositTail l amtA amtB decA decB mintAmt bump nA nB nS S = .ok u s') :
    TailDone s s' l amtA amtB mintAmt nA nB nS bump := by
  obtain ⟨hsp, hab, hspc, hB0, hm1, hm2, hm3, hm4, hm5, hm6⟩ := hl
  simp only [List.mem_cons, List.mem_nil_iff, or_false, forall_eq_or_imp, forall_eq] at hab
  obtain ⟨Au, Ap, Aa, AmA, AmB, AvA, AvB, AuA, AuB, Alp, AuL, Atp, ApA0, ApB0⟩ := hab
  simp only [Spaced] at hspc
  obtain ⟨d1, d2, d3, d4, d5, d6, d7, d8, d9, d10, d11, d12, -⟩ := hspc
  have ⟨u1, u2⟩ := Au; have ⟨p1, p2⟩ := Ap; have ⟨a1, a2⟩ := Aa; have ⟨mA1, mA2⟩ := AmA
  have ⟨mB1, mB2⟩ := AmB; have ⟨vA1, vA2⟩ := AvA; have ⟨vB1, vB2⟩ := AvB; have ⟨uA1, uA2⟩ := AuA
  have ⟨uB1, uB2⟩ := AuB; have ⟨lp1, lp2⟩ := Alp; have ⟨uL1, uL2⟩ := AuL; have ⟨tp1, tp2⟩ := Atp
  have ⟨pA1, pA2⟩ := ApA0; have ⟨pB1, pB2⟩ := ApB0
  have ApA : AboveStack s.stackSp l.progA := by rcases hpa with e | e <;> rw [e] <;> assumption
  have ApB : AboveStack s.stackSp l.progB := by
    rcases hpb with e | e | e <;> rw [e] <;> assumption
  have ⟨qA1, qA2⟩ := ApA; have ⟨qB1, qB2⟩ := ApB
  have hqA : l.tokenProg.toNat ≤ l.progA.toNat := by rcases hpa with e | e <;> rw [e] <;> omega
  have hqB : l.tokenProg.toNat ≤ l.progB.toNat := by rcases hpb with e | e | e <;> rw [e] <;> omega
  have hT : ∀ t : SvmState, t.cpiHandler = s.cpiHandler → ∀ p : AccountView,
      (key s (p + 8) = tokenProgramKey ∨ key s (p + 8) = token2022Key) →
      TransferCheckedSpecFor MintHarmless t.cpiHandler (key s (p + 8)) := by
    intro t ht p hp; rw [ht]; rcases hp with e | e <;> rw [e] <;> assumption
  unfold depositTail at h
  obtain ⟨_, s1, htA, h⟩ := bind_ok h
  obtain ⟨_, s2, htB, h⟩ := bind_ok h
  obtain ⟨_, s3, hmt, h⟩ := bind_ok h
  obtain ⟨_, s4, hw1, h⟩ := bind_ok h
  obtain ⟨_, s5, hw2, h⟩ := bind_ok h
  -- A into its vault
  have SA : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack S.stackSp a := fun a ha => ha.mono F0hi
  obtain ⟨TA, TAsp, TAh⟩ := Kit.tokenTransferChecked_ok (K := key s (l.progA + 8)) (by omega)
    (SA _ ApA) (SA _ AuA) (SA _ AmA) (SA _ AvA) (SA _ Au) (hT S F0h l.progA hkA)
    (key_of_frame F0 fun k hk => by fr_omega)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame F0 (fun k hk => by fr_omega), rd_of_frame F0 (fun k hk => by fr_omega)]; exact ⟨hm3, hm1⟩)
    (harmless_at hMA.1 hMA.2 (by omega) (by omega) (by omega) fun x h1 h2 => F0 x (Or.inr (by omega)))
    htA
  obtain ⟨-, -, -, -, ab1, ab2, ab3, -, F1⟩ := TA
  have SN : (S.stackSp - 376).toNat + 376 = S.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  have s1N : s1.stackSp.toNat + 376 = S.stackSp.toNat := by rw [TAsp]; exact SN
  have G1 : ∀ x : UInt64, (x.toNat + 408 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.userA + 152) ∧ Outside x (l.vaultA + 152) → s1.mem x = s.mem x := by
    intro x ⟨hx, o1, o2⟩
    rw [F1 x (by omega) o1 o2, F0 x (by omega)]
  have s1H : s1.cpiHandler = s.cpiHandler := TAh.trans F0h
  have s1A : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack s1.stackSp a := fun a ha => ha.mono (by omega)
  -- B into its vault
  obtain ⟨TB, TBsp, TBh⟩ := Kit.tokenTransferChecked_ok (K := key s (l.progB + 8)) (by omega)
    (s1A _ ApB) (s1A _ AuB) (s1A _ AmB) (s1A _ AvB) (s1A _ Au) (hT s1 s1H l.progB hkB)
    (key_of_frame G1 fun k hk => by fr_omega)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame G1 (fun k hk => by fr_omega), rd_of_frame G1 (fun k hk => by fr_omega)]; exact ⟨hm4, hm2⟩)
    (harmless_at hMB.1 hMB.2 (by omega) (by omega) (by omega) fun x h1 h2 =>
      G1 x ⟨Or.inr (by omega), by fr_omega, by fr_omega⟩)
    htB
  obtain ⟨-, -, -, -, bb1, bb2, bb3, -, F2⟩ := TB
  have s1M : (s1.stackSp - 376).toNat + 376 = s1.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  have s2N : s2.stackSp.toNat + 376 = s1.stackSp.toNat := by rw [TBsp]; exact s1M
  have G2 : ∀ x : UInt64, (x.toNat + 784 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.userA + 152) ∧ Outside x (l.vaultA + 152) ∧ Outside x (l.userB + 152) ∧
      Outside x (l.vaultB + 152) → s2.mem x = s.mem x := by
    intro x ⟨hx, o1, o2, o3, o4⟩
    rw [F2 x (by omega) o3 o4, G1 x ⟨by omega, o1, o2⟩]
  have s2H : s2.cpiHandler = s.cpiHandler := TBh.trans s1H
  have s2A : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack s2.stackSp a := fun a ha => ha.mono (by omega)
  have Aks : AboveStack s.stackSp l.pool.keyPtr := by unfold AboveStack; fr_omega
  -- the shares, minted to the user, signed for the pool's authority
  obtain ⟨Mm, PM, Msp, Mh⟩ := Kit.tokenMintToSigned_ok (K := tokenProgramKey) (by omega)
    (s2A _ Atp) (s2A _ Alp) (s2A _ AuL) (s2A _ Aa) (s2A _ Aks) (s2H ▸ hM)
    (by rw [key_of_frame G2 fun k hk => by fr_omega]; exact htok)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame G2 (fun k hk => by fr_omega), rd_of_frame G2 (fun k hk => by fr_omega)]; exact ⟨hm5, hm6⟩)
    hmt
  obtain ⟨mc1, mc2, mc3, mb1, mb2, F3⟩ := Mm
  have s2M : (s2.stackSp - 368).toNat + 368 = s2.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  have G3 : ∀ x : UInt64, (x.toNat + 1184 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.userA + 152) ∧ Outside x (l.vaultA + 152) ∧ Outside x (l.userB + 152) ∧
      Outside x (l.vaultB + 152) ∧ Outside x (l.lpMint + 124) ∧ Outside x (l.userLp + 152) → s3.mem x = s.mem x := by
    intro x ⟨hx, o1, o2, o3, o4, o5, o6⟩
    rw [F3 x (by omega) o5 o6, G2 x ⟨by omega, o1, o2, o3, o4⟩]
  have H31 : ∀ x : UInt64, (x.toNat + 1184 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.userB + 152) ∧ Outside x (l.vaultB + 152) ∧ Outside x (l.lpMint + 124) ∧
      Outside x (l.userLp + 152) → s3.mem x = s1.mem x := by
    intro x ⟨hx, o3, o4, o5, o6⟩; rw [F3 x (by omega) o5 o6, F2 x (by omega) o3 o4]
  have H32 : ∀ x : UInt64, (x.toNat + 1184 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (l.lpMint + 124) ∧ Outside x (l.userLp + 152) → s3.mem x = s2.mem x := by
    intro x ⟨hx, o5, o6⟩; exact F3 x (by omega) o5 o6
  -- the three counts written
  unfold storeU64 rawStoreU64 at hw1 hw2 h
  simp only [SvmStep.ok.injEq] at hw1 hw2 h
  obtain ⟨-, hs4⟩ := hw1; obtain ⟨-, hs5⟩ := hw2; obtain ⟨-, hs'⟩ := h
  have rdS : ∀ a : UInt64, a.toNat + 8 ≤ l.pool.toNat + 296 ∨ l.pool.toNat + 320 ≤ a.toNat →
      a.toNat + 8 < 2 ^ 64 → s'.readU64 a = s3.readU64 a := by
    intro a ha ha'
    rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs5,
      readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs4,
      readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega)]
  unfold TailDone
  dsimp only
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · rw [← rd_of_frame F0 (fun k hk => by fr_omega) (a := l.userA + 152)]; exact ab2
  · rw [← rd_of_frame G1 (fun k hk => by fr_omega) (a := l.userB + 152)]; exact bb2
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame H31 (fun k hk => by fr_omega), ab3,
      rd_of_frame F0 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame H32 (fun k hk => by fr_omega), bb3,
      rd_of_frame G1 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame H31 (fun k hk => by fr_omega), ab1,
      rd_of_frame F0 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame H32 (fun k hk => by fr_omega), bb1,
      rd_of_frame G1 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), mb1, rd_of_frame G2 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), mb2, rd_of_frame G2 (fun k hk => by fr_omega)]
  · rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs5,
      readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs4, readU64_writeU64_same]
  · rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs5,
      readU64_writeU64_same]
  · rw [← hs', readU64_writeU64_same]
  · rw [← bytes_of_frame G2 (fun i hi => by fr_omega) (a := l.lpMint + 88)]; exact mc2
  · rw [← bytes_of_frame G2 (fun i hi => by fr_omega) (a := l.lpMint + 92),
      ← bytes_of_frame G2 (fun i hi => by fr_omega) (a := l.auth + 8)]; exact mc3
  · intro cs pid hA hns
    have hkA' : bytesAt s2.mem (l.auth + 8) 32 = bytesAt s.mem (l.auth + 8) 32 :=
      bytes_of_frame G2 (fun i hi => by fr_omega)
    have hkP : bytesAt s2.mem l.pool.keyPtr 32 = bytesAt s.mem (l.pool + 8) 32 :=
      bytes_of_frame G2 (fun i hi => by fr_omega)
    have := PM cs pid (s2H ▸ hA) (hkA' ▸ hns)
    rw [hkA', hkP] at this
    exact this
  · intro x hx o1 o2 o3 o4 o5 o6 o7 o8 o9
    rw [← hs', mem_writeU64_outside _ _ _ _ (by fr_omega) o9, ← hs5, mem_writeU64_outside _ _ _ _ (by fr_omega) o8,
      ← hs4, mem_writeU64_outside _ _ _ _ (by fr_omega) o7]
    exact G3 x ⟨hx, o5, o3, o6, o4, o2, o1⟩

theorem extensionsHarmless_ok : ∀ (n : Nat) (fuel data off stop : UInt64) (s s' : SvmState) (r : Bool),
    fuel.toNat = n → extensionsHarmless data off stop fuel s = .ok r s' → s' = s := by
  intro n
  induction n with
  | zero =>
    intro fuel data off stop s s' r hf h
    have : fuel = 0 := UInt64.toNat_inj.mp (by simpa using hf)
    subst this
    rw [extensionsHarmless] at h
    simp only [dite_true] at h
    exact (pure_ok h).2
  | succ n ih =>
    intro fuel data off stop s s' r hf h
    rw [extensionsHarmless] at h
    have hne : fuel ≠ 0 := fun e => by subst e; simp at hf
    simp only [hne, dite_false] at h
    split at h
    · exact (pure_ok h).2
    · have h := load16_ok h
      split at h
      · exact (pure_ok h).2
      · split at h
        · exact (pure_ok h).2
        · have h := load16_ok h
          exact ih (fuel - 1) data _ stop s s' r (by
            rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega) h

theorem checkMint_ok {mint tp : AccountView} {s s' : SvmState} {d : UInt8} (h : checkMint mint tp s = .ok d s') :
    s' = s ∧ d = s.mem (mint + 132) := by
  unfold checkMint AccountView.ownerPtr AccountView.keyPtr AccountView.dataLen AccountView.readDataU8
    AccountView.dataPtr at h
  obtain ⟨_, s1, h1, h2⟩ := bind_ok h
  rw [pubkeyEq_eq] at h1; simp only [SvmStep.ok.injEq] at h1; obtain ⟨-, hs⟩ := h1; rw [← hs] at h2
  obtain ⟨_, s1, h1, h3⟩ := bind_ok h2; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h3
  have h4 := load64_ok h3
  obtain ⟨_, s1, h1, h5⟩ := bind_ok h4; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h5
  have h6 := load8_ok h5
  obtain ⟨_, s1, h1, h7⟩ := bind_ok h6; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h7
  dsimp only at h7
  split at h7
  · obtain ⟨_, s1, h1, h8⟩ := bind_ok h7; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h8
    have h9 := load8_ok h8
    obtain ⟨_, s1, h1, h10⟩ := bind_ok h9; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h10
    obtain ⟨_, s1, h1, h11⟩ := bind_ok h10; rw [extensionsHarmless_ok _ _ _ _ _ _ _ _ rfl h1] at h11
    obtain ⟨_, s1, h1, h12⟩ := bind_ok h11; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h12
    simp only [rawLoadU8_apply, SvmStep.ok.injEq] at h12; exact ⟨h12.2.symm, h12.1.symm⟩
  · simp only [rawLoadU8_apply, SvmStep.ok.injEq] at h7; exact ⟨h7.2.symm, h7.1.symm⟩

/-- What a successful deposit did, from the state `s` it began in: the first deposit into an empty pool takes the
maxima, sets the counts to them, and mints `firstShares` less the 1,000 locked; any later one takes `depositStep`'s
amounts (at most the maxima, the shares' worth rounded up), mints its shares, and leaves each share's worth in
either token no lower. Both: the transfers, the mint and the counts as `TailDone` says. -/
def DepositDone (s s' : SvmState) (l : Liquidity) (ixPtr : UInt64) : Prop :=
  let maxA := s.readU64 (ixPtr + 1)
  let maxB := s.readU64 (ixPtr + 9)
  let minShares := s.readU64 (ixPtr + 17)
  let resA := s.readU64 (AccountView.dataPtr l.pool + offResA)
  let resB := s.readU64 (AccountView.dataPtr l.pool + offResB)
  let supply := s.readU64 (AccountView.dataPtr l.pool + offShares)
  let bump := s.readU8 (AccountView.dataPtr l.pool + offBump)
  (supply = 0 ∧ locked < firstShares maxA maxB ∧ minShares ≤ firstShares maxA maxB - locked ∧
    TailDone s s' l maxA maxB (firstShares maxA maxB - locked) maxA maxB (firstShares maxA maxB) bump) ∨
  (supply ≠ 0 ∧ ∃ shares payA payB newA newB newSupply : UInt64,
    shares.toNat = Math.sharesFor maxA.toNat maxB.toNat resA.toNat resB.toNat supply.toNat ∧
    payA.toNat = Math.cost shares.toNat resA.toNat supply.toNat ∧
    payB.toNat = Math.cost shares.toNat resB.toNat supply.toNat ∧
    payA.toNat ≤ maxA.toNat ∧ payB.toNat ≤ maxB.toNat ∧ minShares.toNat ≤ shares.toNat ∧
    newA.toNat = resA.toNat + payA.toNat ∧ newB.toNat = resB.toNat + payB.toNat ∧
    newSupply.toNat = supply.toNat + shares.toNat ∧
    newA.toNat * supply.toNat ≥ resA.toNat * newSupply.toNat ∧
    newB.toNat * supply.toNat ≥ resB.toNat * newSupply.toNat ∧
    TailDone s s' l payA payB shares newA newB newSupply bump)

theorem deposit_ok {a0 : AccountView} {progId ixPtr ixLen : UInt64} {s s' : SvmState} {u : Unit}
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (hM : MintToSpec s.cpiHandler tokenProgramKey)
    (h : deposit a0 progId ixPtr ixLen s = .ok u s') :
    ∃ (l : Liquidity) (progA0 progB0 : AccountView), l.user = a0 ∧ s.readU8 (a0 + 1) ≠ 0 ∧
      key s (l.pool + 40) = key s progId ∧
      key s (l.pool + 88 + offVaultA) = key s (l.vaultA + 8) ∧ key s (l.pool + 88 + offVaultB) = key s (l.vaultB + 8) ∧
      key s (l.pool + 88 + offLpMint) = key s (l.lpMint + 8) ∧ key s (l.pool + 88 + offAuth) = key s (l.auth + 8) ∧
      LiquidityWalk s l progA0 progB0 ∧
      (LiqLayout s l progA0 progB0 → MintOk s l.mintA l.mintB → MintOk s l.mintB l.vaultA →
        DepositDone s s' l ixPtr) := by
  unfold deposit at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨l, s1, h1, h⟩ := bind_ok h
  obtain ⟨hs, hu, hsig, hown, htok, rAuth, rMA, rMB, rVA, rVB, rLp, hkA, hkB, progA0, progB0, walk, hpa, hpb⟩ :=
    liquidityAccounts_ok h1
  rw [hs] at h
  refine ⟨l, progA0, progB0, hu, hu ▸ hsig, hown, rVA, rVB, rLp, rAuth, walk, fun hl hMA hMB => ?_⟩
  clear walk
  have h := load64_ok h
  have h := load64_ok h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  have h := load64_ok h
  have h := load64_ok h
  have h := load64_ok h
  have h := load8_ok h
  have h := load8_ok h
  have h := load8_ok h
  unfold DepositDone
  dsimp only
  have hsp32 : 32 ≤ s.stackSp.toNat := by have := hl.1; omega
  split at h
  · -- the first deposit
    rename_i hz
    obtain ⟨_, s1, h1, h⟩ := bind_ok h; have hs := (checkMint_ok h1).1; rw [hs] at h
    obtain ⟨_, s1, h1, h⟩ := bind_ok h; have hs := (checkMint_ok h1).1; rw [hs] at h
    obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
    dsimp only at h
    obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hlk, hs⟩ := require_ok h1; rw [hs] at h
    obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hmin, hs⟩ := require_ok h1; rw [hs] at h
    left
    refine ⟨by simpa using hz, by simpa using hlk, by simpa using hmin, ?_⟩
    exact depositTail_ok (S := s) hT1 hT2 hM hl hMA hMB htok hkA hkB hpa hpb rfl (by omega) (Nat.le_refl _) (fun _ _ => rfl) h
  · -- any later one
    rename_i hz
    obtain ⟨⟨shares, payA, payB, nA, nB, nS⟩, s1, hds, h⟩ := bind_ok h
    dsimp only at h
    obtain ⟨F1h, F1lo, F1hi, F1⟩ := depositStep_frame hsp32 hds
    obtain ⟨e1, e2, e3, e4, e5, e6, e7, e8, e9, e10, e11⟩ :=
      AmmProofs.depositStep_ok _ _ _ _ _ _ s s1 shares payA payB nA nB nS hsp32 hds
    right
    exact ⟨by simpa using hz, shares, payA, payB, nA, nB, nS, e1, e2, e3, e4, e5, e6, e7, e8, e9, e10, e11,
      depositTail_ok hT1 hT2 hM hl hMA hMB htok hkA hkB hpa hpb F1h F1lo F1hi F1 h⟩

/-- The AMM's entrypoint (`LeanAmm.entrypoint`): a successful run whose instruction is byte 1 parsed its input without
changing anything, and then did what `deposit_ok` says. -/
theorem entrypoint_deposit {input : Ptr} {s s' : SvmState} {u : Unit}
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (hM : MintToSpec s.cpiHandler tokenProgramKey)
    (h : entrypoint input s = .ok u s') :
    ∃ n a0 ix progId, Input.parseIxOnly input s = .ok (n, a0, ix, progId) s ∧
      (s.readU8 ix.ptr = 1 →
        ∃ (l : Liquidity) (progA0 progB0 : AccountView), l.user = a0 ∧ s.readU8 (a0 + 1) ≠ 0 ∧
          key s (l.pool + 40) = key s progId ∧
          key s (l.pool + 88 + offVaultA) = key s (l.vaultA + 8) ∧ key s (l.pool + 88 + offVaultB) = key s (l.vaultB + 8) ∧
          key s (l.pool + 88 + offLpMint) = key s (l.lpMint + 8) ∧ key s (l.pool + 88 + offAuth) = key s (l.auth + 8) ∧
          LiquidityWalk s l progA0 progB0 ∧
          (LiqLayout s l progA0 progB0 → MintOk s l.mintA l.mintB → MintOk s l.mintB l.vaultA →
            DepositDone s s' l ix.ptr)) := by
  unfold entrypoint at h
  obtain ⟨⟨n, a0, ix, progId⟩, s1, h1, h2⟩ := bind_ok h
  have hs := parseIxOnly_ok h1; rw [hs] at h1 h2
  refine ⟨n, a0, ix, progId, h1, fun hop => ?_⟩
  dsimp only at h2
  obtain ⟨_, s2, h3, h4⟩ := bind_ok h2; obtain ⟨-, hs⟩ := require_ok h3; rw [hs] at h4
  have h5 := load8_ok h4
  rw [UInt64.add_zero, hop] at h5
  simp only [show ((1 : UInt8) == 0) = false from rfl, show ((1 : UInt8) == 1) = true from rfl,
    show ((1 : UInt8) == 2) = false from rfl, show ((1 : UInt8) == 3) = false from rfl,
    Bool.false_eq_true, ite_false, ite_true] at h5
  obtain ⟨_, s3, h6, h7⟩ := bind_ok h5; obtain ⟨-, hs⟩ := require_ok h6; rw [hs] at h7
  exact deposit_ok hT1 hT2 hM h7

/-- The AMM's entrypoint (`LeanAmm.entrypoint`): a successful run whose instruction is byte 3 parsed its input without
changing anything, and then did what `withdraw_ok` says. -/
theorem entrypoint_withdraw {input : Ptr} {s s' : SvmState} {u : Unit}
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (hB : BurnSpec s.cpiHandler tokenProgramKey)
    (h : entrypoint input s = .ok u s') :
    ∃ n a0 ix progId, Input.parseIxOnly input s = .ok (n, a0, ix, progId) s ∧
      (s.readU8 ix.ptr = 3 →
        ∃ (l : Liquidity) (progA0 progB0 : AccountView), l.user = a0 ∧ key s (l.pool + 40) = key s progId ∧
          key s (l.pool + 88 + offVaultA) = key s (l.vaultA + 8) ∧ key s (l.pool + 88 + offVaultB) = key s (l.vaultB + 8) ∧
          key s (l.pool + 88 + offLpMint) = key s (l.lpMint + 8) ∧ key s (l.pool + 88 + offAuth) = key s (l.auth + 8) ∧
          LiquidityWalk s l progA0 progB0 ∧
          (LiqLayout s l progA0 progB0 → MintOk s l.mintA l.mintB → MintOk s l.mintB l.vaultA →
            WithdrawDone s s' l ix.ptr)) := by
  unfold entrypoint at h
  obtain ⟨⟨n, a0, ix, progId⟩, s1, h1, h2⟩ := bind_ok h
  have hs := parseIxOnly_ok h1; rw [hs] at h1 h2
  refine ⟨n, a0, ix, progId, h1, fun hop => ?_⟩
  dsimp only at h2
  obtain ⟨_, s2, h3, h4⟩ := bind_ok h2; obtain ⟨-, hs⟩ := require_ok h3; rw [hs] at h4
  have h5 := load8_ok h4
  rw [UInt64.add_zero, hop] at h5
  simp only [show ((3 : UInt8) == 0) = false from rfl, show ((3 : UInt8) == 1) = false from rfl,
    show ((3 : UInt8) == 2) = false from rfl, show ((3 : UInt8) == 3) = true from rfl,
    Bool.false_eq_true, ite_false, ite_true] at h5
  obtain ⟨_, s3, h6, h7⟩ := bind_ok h5; obtain ⟨-, hs⟩ := require_ok h6; rw [hs] at h7
  exact withdraw_ok hT1 hT2 hB h7

end AmmProofs
