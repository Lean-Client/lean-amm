import AmmProofs.Extensions

/-!
# A swap on the live AMM: fund safety

`swap_ok` is about `LeanAmm.swap`, the very definition `build/lean_amm.so` is compiled from (this file
changes nothing in `LeanAmm/`; the build's sha256 is unchanged). For a successful swap, it names the accounts
the instruction walked (user, pool, authority, mints in and out, vaults in and out, the user's token accounts
in and out, the input token program, the next slot) and, given where the loader put them (`SwapLayout`), says
(`SwapDone`):

* the user signed; the pool is this program's; the vaults and the authority are the ones the pool recorded;
* the output is `Math.swapOut` of the pool's counted reserves (plus a curve's virtual ones), at least the
  minimum asked and less than the reserve;
* the input vault's balance rose by exactly the amount in and the user's input account's fell by it; the output
  vault's fell by exactly the output and the user's output account's rose by it;
* the pool's two counts became reserve + amount in and reserve − output, and the product of the counted
  reserves (virtual ones added) did not fall (`SwapDone.vaults`: if the vaults held what the pool counts, they
  still do, and the product of what they hold did not fall);
* the output vault paid out on a call whose authority is the vault's owner, the pool's recorded authority, and,
  under Agave's signer rule, unless that authority signed the transaction (no key controls it), it is the
  address `["auth", pool key, bump]` derives with the program's id;
* no other byte of memory changed but the four balances, the pool's two counts and 840 bytes of stack.

Assumed: `TransferCheckedSpecFor MintHarmless` for SPL Token and for Token-2022 (the swap accepts either; the
spec is asked only of mints whose extensions are all in the program's whitelist, see `AmmProofs.Extensions`),
that the pool's two mints are such mints (`MintOk`, as `checkMint` checked when the pool opened), and
`AgaveSigners` for the authority part; the layout (accounts above the
stack and 10,336 bytes apart in order, as the loader lays them out; the token accounts' data within 10 MiB).
`entrypoint_swap` lifts it to the program's entrypoint.

The account walk is part of the conclusion. The loader and mint conditions apply to
the cursors reached by the program on this input.
-/

namespace AmmProofs

open LeanSVM LeanSVM.CPI Kit LeanAmm

/-! Reading through a frame: a state that agrees with another wherever `P` holds reads the same there. -/

theorem rd_of_frame {s t : SvmState} {a : UInt64} {P : UInt64 → Prop} (fr : ∀ x, P x → t.mem x = s.mem x)
    (hp : ∀ k : UInt64, k.toNat < 8 → P (a + k)) : t.readU64 a = s.readU64 a :=
  readU64_congr fun k hk => fr _ (hp k (by have := UInt64.lt_iff_toNat_lt.mp hk; simpa using this))

theorem key_of_frame {s t : SvmState} {a : UInt64} {P : UInt64 → Prop} (fr : ∀ x, P x → t.mem x = s.mem x)
    (hp : ∀ k : UInt64, k.toNat < 32 → P (a + k)) : key t a = key s a := by
  have q : ∀ c : UInt64, c.toNat ≤ 24 → t.readU64 (a + c) = s.readU64 (a + c) := fun c hc =>
    rd_of_frame fr fun k hk => by
      rw [UInt64.add_assoc]; exact hp _ (by rw [UInt64.toNat_add]; omega)
  unfold key
  have q0 := q 0 (by decide); rw [UInt64.add_zero] at q0
  rw [q0, q 8 (by decide), q 16 (by decide), q 24 (by decide)]

theorem bytes_of_frame {s t : SvmState} {a : UInt64} {n : Nat} {P : UInt64 → Prop}
    (fr : ∀ x, P x → t.mem x = s.mem x) (hp : ∀ i : Nat, i < n → P (a + i.toUInt64)) :
    bytesAt t.mem a n = bytesAt s.mem a n :=
  bytesAt_congr fun i hi => fr _ (hp i hi)

/-- Address arithmetic about the accounts and the stack, on the goal alone. -/
macro "fr_omega" : tactic => `(tactic| (simp only [Outside, ne_eq, ← UInt64.toNat_inj, UInt64.le_iff_toNat_le,
  UInt64.lt_iff_toNat_lt, UInt64.toNat_add, UInt64.reduceToNat, Nat.reducePow, Nat.toUInt64_eq,
  UInt64.toNat_ofNat, UInt64.toNat_ofNat', AccountView.dataPtr, ABI.accDataOffset, AccountView.keyPtr, ABI.accKeyOffset] at *; omega))

/-- Each account at least 10,336 bytes after the one before (the runtime's 10 KiB of room to grow, and the
88-byte header): how the loader lays out the full accounts of an instruction, in order. -/
def Spaced : List AccountView → Prop
  | a :: b :: l => a.toNat + 10336 ≤ b.toNat ∧ Spaced (b :: l)
  | _ => True

/-- Consecutive full accounts as read by the program, before any writes. -/
def DistinctWalk (s : SvmState) (prev : AccountView) : List AccountView → Prop
  | [] => True
  | a :: rest => nextDistinct prev s = .ok a s ∧ DistinctWalk s a rest

/-- A fixed starting cursor determines every account in a walk of a given length. -/
theorem DistinctWalk.unique {s : SvmState} {a : AccountView} {xs ys : List AccountView}
    (hx : DistinctWalk s a xs) (hy : DistinctWalk s a ys) (hlen : xs.length = ys.length) :
    xs = ys := by
  induction xs generalizing a ys with
  | nil => cases ys <;> simp_all
  | cons x xs ih =>
    cases ys with
    | nil => simp at hlen
    | cons y ys =>
      obtain ⟨h1, hx⟩ := hx
      obtain ⟨h2, hy⟩ := hy
      rw [h1] at h2
      cases h2
      exact congrArg (List.cons x) (ih hx hy (by simpa using hlen))

/-- The final slot may be a duplicate. Record the raw cursor used by the layout. -/
def SwapWalk (s : SvmState) (user pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 :
    AccountView) : Prop :=
  DistinctWalk s user [pool, auth, mintIn, mintOut, vaultIn, vaultOut, userIn, userOut, progIn] ∧
  AccountView.nextCursor progIn s = .ok progOut0 s

/-- Where the loader put a swap's eleven accounts (as the program walks them: user, pool, authority, mints in
and out, vaults in and out, the user's token accounts in and out, the token program of the input side, and
the next slot): above the stack, which has the 840 bytes the swap's calls use, in order and apart; and the
four token accounts' data within Solana's 10 MiB. -/
def SwapLayout (s : SvmState)
    (user pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 : AccountView) : Prop :=
  840 ≤ s.stackSp.toNat ∧
  (∀ a ∈ [user, pool, auth, mintIn, mintOut, vaultIn, vaultOut, userIn, userOut, progIn, progOut0],
    AboveStack s.stackSp a) ∧
  Spaced [user, pool, auth, mintIn, mintOut, vaultIn, vaultOut, userIn, userOut, progIn, progOut0] ∧
  s.readU64 (userIn + 80) ≤ 10485760 ∧ s.readU64 (vaultIn + 80) ≤ 10485760 ∧
  s.readU64 (vaultOut + 80) ≤ 10485760 ∧ s.readU64 (userOut + 80) ≤ 10485760

/-- The pool field for the input side (`a`) or the output side (`b`), as the swap's direction byte picks. -/
abbrev pick (dir : UInt8) (a b : UInt64) : UInt64 := if (dir == 0) = true then a else b

/-- What a successful swap did, from the state `s` it began in: see `swap_ok`. -/
def SwapDone (s s' : SvmState) (user pool auth vaultIn vaultOut userIn userOut : AccountView)
    (progId ixPtr : UInt64) : Prop :=
  let dir := s.readU8 (ixPtr + 1)
  let amountIn := s.readU64 (ixPtr + 2)
  let minOut := s.readU64 (ixPtr + 10)
  let oIn := pick dir offResA offResB
  let oOut := pick dir offResB offResA
  let resIn := s.readU64 (AccountView.dataPtr pool + oIn)
  let resOut := s.readU64 (AccountView.dataPtr pool + oOut)
  let virtIn := s.readU64 (AccountView.dataPtr pool + pick dir offVirtA offVirtB)
  let virtOut := s.readU64 (AccountView.dataPtr pool + pick dir offVirtB offVirtA)
  let fee := s.readU16 (AccountView.dataPtr pool + offFee)
  let authKey := bytesAt s.mem (auth + 8) 32
  s.readU8 (user + 1) ≠ 0 ∧ key s (pool + 40) = key s progId ∧
  key s (pool + 88 + pick dir offVaultA offVaultB) = key s (vaultIn + 8) ∧
  key s (pool + 88 + pick dir offVaultB offVaultA) = key s (vaultOut + 8) ∧
  key s (pool + 88 + offAuth) = key s (auth + 8) ∧
  ∃ out : UInt64,
    out.toNat = Math.swapOut (resIn.toNat + virtIn.toNat) (resOut.toNat + virtOut.toNat) amountIn.toNat fee.toNat ∧
    minOut.toNat ≤ out.toNat ∧ out.toNat < resOut.toNat ∧
    (s'.readU64 (vaultIn + 152)).toNat = (s.readU64 (vaultIn + 152)).toNat + amountIn.toNat ∧
    (s'.readU64 (userIn + 152)).toNat = (s.readU64 (userIn + 152)).toNat - amountIn.toNat ∧
    amountIn.toNat ≤ (s.readU64 (userIn + 152)).toNat ∧
    (s'.readU64 (vaultOut + 152)).toNat = (s.readU64 (vaultOut + 152)).toNat - out.toNat ∧
    out.toNat ≤ (s.readU64 (vaultOut + 152)).toNat ∧
    (s'.readU64 (userOut + 152)).toNat = (s.readU64 (userOut + 152)).toNat + out.toNat ∧
    (s'.readU64 (AccountView.dataPtr pool + oIn)).toNat = resIn.toNat + amountIn.toNat ∧
    (s'.readU64 (AccountView.dataPtr pool + oOut)).toNat = resOut.toNat - out.toNat ∧
    (resIn.toNat + amountIn.toNat + virtIn.toNat) * (resOut.toNat - out.toNat + virtOut.toNat) ≥
      (resIn.toNat + virtIn.toNat) * (resOut.toNat + virtOut.toNat) ∧
    bytesAt s.mem (vaultOut + 120) 32 = authKey ∧
    (∀ (cs : ByteArray → Prop) (pid : ByteArray), AgaveSigners s.cpiHandler cs pid → ¬ cs authKey →
      createProgramAddress [tagBytes tagAuth, bytesAt s.mem (pool + 8) 32, ⟨#[s.mem (pool + 96)]⟩] pid =
        some authKey) ∧
    (∀ x : UInt64, x.toNat + 840 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat →
      Outside x (vaultIn + 152) → Outside x (vaultOut + 152) → Outside x (userIn + 152) →
      Outside x (userOut + 152) → Outside x (AccountView.dataPtr pool + oIn) →
      Outside x (AccountView.dataPtr pool + oOut) → s'.mem x = s.mem x)

set_option maxHeartbeats 4000000 in
theorem swap_ok {a0 : AccountView} {progId ixPtr ixLen : UInt64} {s s' : SvmState} {u : Unit}
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (h : swap a0 progId ixPtr ixLen s = .ok u s') :
    ∃ pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 : AccountView,
      SwapWalk s a0 pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 ∧
      (SwapLayout s a0 pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 →
      MintOk s mintIn mintOut → MintOk s mintOut vaultIn →
      SwapDone s s' a0 pool auth vaultIn vaultOut userIn userOut progId ixPtr) := by
  unfold swap at h
  dsimp only at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨-, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hnd0⟩ := requireNonDup_ok h1; rw [hs] at h
  obtain ⟨pool, s1, step1, h⟩ := bind_ok h; obtain ⟨hs, hnd1⟩ := nextDistinct_ok step1; rw [hs] at step1 h
  obtain ⟨auth, s1, step2, h⟩ := bind_ok h; obtain ⟨hs, hnd2⟩ := nextDistinct_ok step2; rw [hs] at step2 h
  obtain ⟨mintIn, s1, step3, h⟩ := bind_ok h; obtain ⟨hs, hnd3⟩ := nextDistinct_ok step3; rw [hs] at step3 h
  obtain ⟨mintOut, s1, step4, h⟩ := bind_ok h; obtain ⟨hs, hnd4⟩ := nextDistinct_ok step4; rw [hs] at step4 h
  obtain ⟨vaultIn, s1, step5, h⟩ := bind_ok h; obtain ⟨hs, hnd5⟩ := nextDistinct_ok step5; rw [hs] at step5 h
  obtain ⟨vaultOut, s1, step6, h⟩ := bind_ok h; obtain ⟨hs, hnd6⟩ := nextDistinct_ok step6; rw [hs] at step6 h
  obtain ⟨userIn, s1, step7, h⟩ := bind_ok h; obtain ⟨hs, hnd7⟩ := nextDistinct_ok step7; rw [hs] at step7 h
  obtain ⟨userOut, s1, step8, h⟩ := bind_ok h; obtain ⟨hs, hnd8⟩ := nextDistinct_ok step8; rw [hs] at step8 h
  obtain ⟨progIn, s1, step9, h⟩ := bind_ok h; obtain ⟨hs, hnd9⟩ := nextDistinct_ok step9; rw [hs] at step9 h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hkIn, hs⟩ := checkTokenOr2022Prog_ok h1; rw [hs] at h
  obtain ⟨progOut0, s1, step10, h⟩ := bind_ok h; have hs := nextCursor_ok step10; rw [hs] at step10 h
  obtain ⟨progOut, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hpo⟩ := tokenProgramAt_ok h1; rw [hs] at h
  obtain ⟨sig, s1, h1, h⟩ := bind_ok h
  rw [show AccountView.isSigner a0 s = .ok (s.readU8 (a0 + 1) != 0) s from rfl] at h1
  simp only [SvmStep.ok.injEq] at h1; obtain ⟨rfl, hs⟩ := h1; rw [← hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hsig, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hown⟩ := checkPool_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hrAuth⟩ := requireRecorded_ok h1; rw [hs] at h
  have h := load8_ok h
  have h := load64_ok h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hamt, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hrMI⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hrMO⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hrVI⟩ := requireRecorded_ok h1; rw [hs] at h
  obtain ⟨_, s1, h1, h⟩ := bind_ok h; obtain ⟨hs, hrVO⟩ := requireRecorded_ok h1; rw [hs] at h
  have h := load64_ok h
  have h := load64_ok h
  have h := load8_ok h
  have h := load8_ok h
  have h := load16_ok h
  have h := load8_ok h
  have h := load64_ok h
  have h := load64_ok h
  obtain ⟨effIn, s1, h1, h⟩ := bind_ok h; obtain ⟨heIn, heIn', hs⟩ := Kit.checkedAdd64_ok h1; rw [hs] at h
  obtain ⟨effOut, s1, h1, h⟩ := bind_ok h; obtain ⟨heOut, heOut', hs⟩ := Kit.checkedAdd64_ok h1; rw [hs] at h
  obtain ⟨⟨out, nI, nO⟩, s1, hss, h⟩ := bind_ok h
  dsimp only at h
  obtain ⟨_, s2, h1, h⟩ := bind_ok h; obtain ⟨hlt, hs⟩ := require_ok h1; rw [hs] at h
  obtain ⟨newIn, s2, h1, h⟩ := bind_ok h; obtain ⟨hnI, hnI', hs⟩ := Kit.checkedAdd64_ok h1; rw [hs] at h
  obtain ⟨_, s2, ht1, h⟩ := bind_ok h
  obtain ⟨_, s3, ht2, h⟩ := bind_ok h
  obtain ⟨_, s4, hw1, h⟩ := bind_ok h
  refine ⟨pool, auth, mintIn, mintOut, vaultIn, vaultOut, userIn, userOut, progIn, progOut0,
    ⟨⟨step1, step2, step3, step4, step5, step6, step7, step8, step9, trivial⟩, step10⟩, fun hl hMI hMO => ?_⟩
  clear step1 step2 step3 step4 step5 step6 step7 step8 step9 step10
  obtain ⟨hsp, hab, hspc, hm1, hm2, hm3, hm4⟩ := hl
  simp only [List.mem_cons, List.mem_nil_iff, or_false, forall_eq_or_imp, forall_eq] at hab
  obtain ⟨Au, Ap, Aa, Ami, Amo, Avi, Avo, Aui, Auo, Api, Apz⟩ := hab
  simp only [Spaced] at hspc
  obtain ⟨d1, d2, d3, d4, d5, d6, d7, d8, d9, d10, -⟩ := hspc
  have ⟨u1, u2⟩ := Au; have ⟨p1, p2⟩ := Ap; have ⟨a1, a2⟩ := Aa; have ⟨mi1, mi2⟩ := Ami
  have ⟨mo1, mo2⟩ := Amo; have ⟨vi1, vi2⟩ := Avi; have ⟨vo1, vo2⟩ := Avo; have ⟨ui1, ui2⟩ := Aui
  have ⟨uo1, uo2⟩ := Auo; have ⟨pi1, pi2⟩ := Api; have ⟨pz1, pz2⟩ := Apz
  -- the arithmetic, and what it leaves of the state
  obtain ⟨F1h, F1lo, F1hi, F1⟩ := swapStep_frame (by omega) hss
  obtain ⟨hout, hnI2, hnO2, hkk, -, hmin⟩ := AmmProofs.swapStep_ok _ _ _ _ _ s s1 out nI nO (by omega) hss
  -- the two token programs are SPL Token or Token-2022, for which the spec is assumed
  have hT : ∀ t : SvmState, t.cpiHandler = s.cpiHandler → ∀ p : AccountView,
      (key s (p + 8) = tokenProgramKey ∨ key s (p + 8) = token2022Key) →
      TransferCheckedSpecFor MintHarmless t.cpiHandler (key s (p + 8)) := by
    intro t ht p hp; rw [ht]; rcases hp with e | e <;> rw [e] <;> assumption
  -- the deposit into the vault, from the state the arithmetic left
  have s1A : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack s1.stackSp a := fun a ha => ha.mono F1hi
  obtain ⟨T1, T1sp, T1h⟩ := Kit.tokenTransferChecked_ok (K := key s (progIn + 8)) (by omega)
    (s1A _ Api) (s1A _ Aui) (s1A _ Ami) (s1A _ Avi) (s1A _ Au) (hT s1 F1h progIn hkIn)
    (key_of_frame F1 fun k hk => by fr_omega)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame F1 (fun k hk => by fr_omega), rd_of_frame F1 (fun k hk => by fr_omega)]; exact ⟨hm1, hm2⟩)
    (harmless_at hMI.1 hMI.2 (by omega) (by omega) (by omega) fun x h1 h2 => F1 x (Or.inr (by omega)))
    ht1
  obtain ⟨c1a, c1b, c1c, c1d, b1a, b1b, b1c, b1d, F2⟩ := T1
  have s1N : (s1.stackSp - 376).toNat + 376 = s1.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  have s2N : s2.stackSp.toNat + 376 = s1.stackSp.toNat := by rw [T1sp]; exact s1N
  -- s2 against s: the stack the two steps used, and the two balances the deposit moved
  have G2 : ∀ x : UInt64, (x.toNat + 392 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (userIn + 152) ∧ Outside x (vaultIn + 152) → s2.mem x = s.mem x := by
    intro x ⟨hx, o1, o2⟩
    rw [F2 x (by omega) o1 o2, F1 x (by omega)]
  have s2H : s2.cpiHandler = s.cpiHandler := T1h.trans F1h
  have s2A : ∀ a : AccountView, AboveStack s.stackSp a → AboveStack s2.stackSp a := fun a ha => ha.mono (by omega)
  -- the payment out of the vault, signed for the pool's authority
  have hpo' : (progOut = progIn ∨ progOut = progOut0) ∧
      (key s (progOut + 8) = tokenProgramKey ∨ key s (progOut + 8) = token2022Key) := by
    rcases hpo with e | ⟨e, k⟩
    · subst e; exact ⟨Or.inl rfl, hkIn⟩
    · subst e; exact ⟨Or.inr rfl, k⟩
  have Apo : AboveStack s.stackSp progOut := by rcases hpo'.1 with e | e <;> subst e <;> assumption
  have hpoN : progIn.toNat ≤ progOut.toNat := by rcases hpo'.1 with e | e <;> subst e <;> omega
  have ⟨po1, po2⟩ := Apo
  have Aks : AboveStack s.stackSp pool.keyPtr := by unfold AboveStack; fr_omega
  obtain ⟨T2, P2, T2sp, T2h⟩ := Kit.tokenTransferCheckedSigned_ok (K := key s (progOut + 8)) (by omega)
    (s2A _ Apo) (s2A _ Avo) (s2A _ Amo) (s2A _ Auo) (s2A _ Aa) (s2A _ Aks) (hT s2 s2H progOut hpo'.2)
    (key_of_frame G2 fun k hk => by fr_omega)
    (by unfold Apart; fr_omega)
    (by rw [rd_of_frame G2 (fun k hk => by fr_omega), rd_of_frame G2 (fun k hk => by fr_omega)]; exact ⟨hm3, hm4⟩)
    (harmless_at hMO.1 hMO.2 (by omega) (by omega) (by omega) fun x h1 h2 =>
      G2 x ⟨Or.inr (by omega), by fr_omega, by fr_omega⟩)
    ht2
  obtain ⟨c2a, c2b, c2c, c2d, b2a, b2b, b2c, b2d, F3⟩ := T2
  have s2M : (s2.stackSp - 448).toNat + 448 = s2.stackSp.toNat := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega))]; simp; omega
  have G3 : ∀ x : UInt64, (x.toNat + 840 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (userIn + 152) ∧ Outside x (vaultIn + 152) ∧ Outside x (vaultOut + 152) ∧
      Outside x (userOut + 152) → s3.mem x = s.mem x := by
    intro x ⟨hx, o1, o2, o3, o4⟩
    rw [F3 x (by omega) o3 o4, G2 x ⟨by omega, o1, o2⟩]
  have G23 : ∀ x : UInt64, (x.toNat + 840 < s.stackSp.toNat ∨ s.stackSp.toNat ≤ x.toNat) ∧
      Outside x (vaultOut + 152) ∧ Outside x (userOut + 152) → s3.mem x = s2.mem x := by
    intro x ⟨hx, o3, o4⟩
    exact F3 x (by omega) o3 o4
  -- the two counts written
  unfold storeU64 rawStoreU64 at hw1 h
  simp only [SvmStep.ok.injEq] at hw1 h
  obtain ⟨-, hs4⟩ := hw1; obtain ⟨-, hs'⟩ := h
  unfold SwapDone pick
  dsimp only
  generalize hoI : (if (s.readU8 (ixPtr + 1) == 0) = true then offResA else offResB) = oIn at *
  generalize hoO : (if (s.readU8 (ixPtr + 1) == 0) = true then offResB else offResA) = oOut at *
  have hoN : (oIn.toNat = 208 ∧ oOut.toNat = 216) ∨ (oIn.toNat = 216 ∧ oOut.toNat = 208) := by
    rw [← hoI, ← hoO]; split <;> decide
  have rdS : ∀ a : UInt64, a.toNat + 8 ≤ pool.toNat + 296 ∨ pool.toNat + 312 ≤ a.toNat →
      a.toNat + 8 < 2 ^ 64 → s'.readU64 a = s3.readU64 a := by
    intro a ha ha'
    rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs4,
      readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega)]
  simp only [Bool.and_eq_true, decide_eq_true_eq] at hamt
  simp only [decide_eq_true_eq] at hlt
  have hltN := UInt64.lt_iff_toNat_lt.mp hlt
  refine ⟨by simpa using hsig, hown, hrVI, hrVO, hrAuth, out, by rw [hout, heIn, heOut], hmin, hltN,
    ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · -- the vault in
    rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame G23 (fun k hk => by fr_omega), b1c,
      rd_of_frame F1 (fun k hk => by fr_omega)]
  · rw [rdS _ (by fr_omega) (by fr_omega), rd_of_frame G23 (fun k hk => by fr_omega), b1a,
      rd_of_frame F1 (fun k hk => by fr_omega)]
  · rw [← rd_of_frame F1 (fun k hk => by fr_omega) (a := userIn + 152)]; exact b1b
  · rw [rdS _ (by fr_omega) (by fr_omega), b2a, rd_of_frame G2 (fun k hk => by fr_omega)]
  · rw [← rd_of_frame G2 (fun k hk => by fr_omega) (a := vaultOut + 152)]; exact b2b
  · rw [rdS _ (by fr_omega) (by fr_omega), b2c, rd_of_frame G2 (fun k hk => by fr_omega)]
  · rw [← hs', readU64_writeU64_disjoint _ _ _ _ (by fr_omega) (by fr_omega) (by fr_omega), ← hs4,
      readU64_writeU64_same, hnI]
  · rw [← hs', readU64_writeU64_same, UInt64.toNat_sub_of_le _ _ (UInt64.le_of_lt hlt)]
  · have e1 : (s.readU64 (pool.dataPtr + oIn)).toNat + (s.readU64 (ixPtr + 2)).toNat +
        (s.readU64 (pool.dataPtr + if (s.readU8 (ixPtr + 1) == 0) = true then offVirtA else offVirtB)).toNat =
        nI.toNat := by omega
    have e2 : (s.readU64 (pool.dataPtr + oOut)).toNat - out.toNat +
        (s.readU64 (pool.dataPtr + if (s.readU8 (ixPtr + 1) == 0) = true then offVirtB else offVirtA)).toNat =
        nO.toNat := by omega
    rw [e1, e2, ← heIn, ← heOut]; exact hkk
  · rw [← bytes_of_frame G2 (fun i hi => by fr_omega) (a := vaultOut + 120),
      ← bytes_of_frame G2 (fun i hi => by fr_omega) (a := auth + 8)]
    exact c2c
  · intro cs pid hA hns
    have hkA : bytesAt s2.mem (auth + 8) 32 = bytesAt s.mem (auth + 8) 32 :=
      bytes_of_frame G2 (fun i hi => by fr_omega)
    have hkP : bytesAt s2.mem pool.keyPtr 32 = bytesAt s.mem (pool + 8) 32 :=
      bytes_of_frame G2 (fun i hi => by fr_omega)
    have hb : s.readU8 (pool.dataPtr + offBump) = s.mem (pool + 96) := by
      show s.mem (pool + 88 + 8) = _; rw [UInt64.add_assoc]; rfl
    have := P2 cs pid (s2H ▸ hA) (hkA ▸ hns)
    rw [hkA, hkP, hb] at this
    exact this
  · intro x hx o1 o2 o3 o4 o5 o6
    rw [← hs', mem_writeU64_outside _ _ _ _ (by fr_omega) o6, ← hs4, mem_writeU64_outside _ _ _ _ (by fr_omega) o5]
    exact G3 x ⟨hx, o3, o1, o2, o4⟩

/-- If the vaults held exactly what the pool counts before a swap, they still do after, and the product of what
they hold (with a curve's virtual reserves added; 0 but in a curve) did not fall. -/
theorem SwapDone.vaults {s s' : SvmState} {user pool auth vaultIn vaultOut userIn userOut : AccountView}
    {progId ixPtr : UInt64}
    (hd : SwapDone s s' user pool auth vaultIn vaultOut userIn userOut progId ixPtr)
    (hIn : s.readU64 (vaultIn + 152) =
      s.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offResA offResB))
    (hOut : s.readU64 (vaultOut + 152) =
      s.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offResB offResA)) :
    s'.readU64 (vaultIn + 152) =
      s'.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offResA offResB) ∧
    s'.readU64 (vaultOut + 152) =
      s'.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offResB offResA) ∧
    ((s'.readU64 (vaultIn + 152)).toNat +
        (s.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offVirtA offVirtB)).toNat) *
      ((s'.readU64 (vaultOut + 152)).toNat +
        (s.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offVirtB offVirtA)).toNat) ≥
    ((s.readU64 (vaultIn + 152)).toNat +
        (s.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offVirtA offVirtB)).toNat) *
      ((s.readU64 (vaultOut + 152)).toNat +
        (s.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offVirtB offVirtA)).toNat) := by
  dsimp only [SwapDone] at hd
  obtain ⟨-, -, -, -, -, out, -, -, hlt, hvi, -, -, hvo, -, -, hri, hro, hk, -⟩ := hd
  have e1 : (s'.readU64 (vaultIn + 152)).toNat =
      (s.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offResA offResB)).toNat +
        (s.readU64 (ixPtr + 2)).toNat := by rw [hvi, hIn]
  have e2 : (s'.readU64 (vaultOut + 152)).toNat =
      (s.readU64 (AccountView.dataPtr pool + pick (s.readU8 (ixPtr + 1)) offResB offResA)).toNat - out.toNat := by
    rw [hvo, hOut]
  refine ⟨UInt64.toNat_inj.mp (by rw [e1, hri]), UInt64.toNat_inj.mp (by rw [e2, hro]), ?_⟩
  rw [e1, e2, hIn, hOut]; exact hk

theorem parseIxOnly_ok {input : Ptr} {s s' : SvmState} {r : UInt64 × AccountView × LeanSVM.ByteSlice × Ptr}
    (h : Input.parseIxOnly input s = .ok r s') : s' = s := by
  unfold Input.parseIxOnly Input.numAccounts at h
  have h := load64_ok h
  obtain ⟨_, s1, h1, h2⟩ := bind_ok h
  have := Input.skipAccounts_preserves_state _ _ _ _ _ h1; rw [this] at h2
  have h3 := load64_ok h2
  exact (pure_ok h3).2.symm ▸ rfl

/-- The AMM's entrypoint (`LeanAmm.entrypoint`): a successful run whose instruction is a swap (byte 2) parsed its input
without changing anything, and then did what `swap_ok` says, for the accounts the instruction names. -/
theorem entrypoint_swap {input : Ptr} {s s' : SvmState} {u : Unit}
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (h : entrypoint input s = .ok u s') :
    ∃ n a0 ix progId, Input.parseIxOnly input s = .ok (n, a0, ix, progId) s ∧
      (s.readU8 ix.ptr = 2 →
        ∃ pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 : AccountView,
          SwapWalk s a0 pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 ∧
          (SwapLayout s a0 pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 →
          MintOk s mintIn mintOut → MintOk s mintOut vaultIn →
          SwapDone s s' a0 pool auth vaultIn vaultOut userIn userOut progId ix.ptr)) := by
  unfold entrypoint at h
  obtain ⟨⟨n, a0, ix, progId⟩, s1, h1, h2⟩ := bind_ok h
  have hs := parseIxOnly_ok h1; rw [hs] at h1 h2
  refine ⟨n, a0, ix, progId, h1, fun hop => ?_⟩
  dsimp only at h2
  obtain ⟨_, s2, h3, h4⟩ := bind_ok h2; obtain ⟨-, hs⟩ := require_ok h3; rw [hs] at h4
  have h5 := load8_ok h4
  rw [UInt64.add_zero, hop] at h5
  simp only [show ((2 : UInt8) == 0) = false from rfl, show ((2 : UInt8) == 1) = false from rfl,
    show ((2 : UInt8) == 2) = true from rfl, Bool.false_eq_true, ite_false, ite_true] at h5
  obtain ⟨_, s3, h6, h7⟩ := bind_ok h5; obtain ⟨-, hs⟩ := require_ok h6; rw [hs] at h7
  exact swap_ok hT1 hT2 h7

end AmmProofs
