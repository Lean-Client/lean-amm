import AmmProofs.Open

/-!
# The live AMM, every successful run: what is proven, and on what assumptions

`entrypoint_ok` is about `LeanAmm.entrypoint`, the function `build/lean_amm.so` is compiled from (nothing in
`LeanAmm/` is changed by these proofs). That build's sha256 is
`c4f6e7e839035d6678a063f2bd9044472736e1db6e0ce46c183dd3bae0cfb48a`, and `Spec.Amm.amm_refines_cpi` is about its
instruction words. The proofs say something of a deployed program only when its bytes are this build's:
`make onchain PROGRAM=<address>` rebuilds it and compares it with the program's bytes on chain. (On 2026-12-05 it
matched mainnet's `AMXwyCL9aEBrbEWdMEi1ro89VCwPhNrQPdeRkGCf9n8E`, whose verified build is at commit 99d1f2d; an
upgrade changes that, so re-run it.) For every run of it that
succeeds, from any machine state `s` to `s'`: the input was parsed without changing anything, the instruction
byte was 0 (open a pool), 1 (deposit), 2 (swap), 3 (withdraw) or 4 (open a curve), and the proof records the accounts reached by that instruction.

**Account selection and assumptions.** Each branch includes the walk equations independently of its layout
premises. `DistinctWalk.unique` fixes the full-account prefix from the first cursor and account count.
`TokenSlots` records the two raw cursor steps and their duplicate resolution. A swap records its last raw slot
directly. A curve also records the creator walk from the state and cursor returned by `openCore`.
The following conclusions depend on the loader, token and program assumptions below for those accounts.
Deriving every layout premise from the loader's serialization remains separate work.

* `OpenDone`: the pool records exactly the accounts given; its vaults are of their mints, owned by its authority,
  empty; the authority is the pool's own address; nothing else changes but the record and the stack.
* `CurveDone`: an opening, then exactly the creator's `amount A` into vault A from an account the creator owns.
* `DepositDone`: exactly the amounts the pool's formulas give move into the vaults, exactly the shares are minted,
  each share's worth does not fall, the LP token is minted only by the pool's authority.
* `SwapDone`: exactly the amount in into one vault, exactly the formula's output (at least the minimum) out of the
  other; the product of the reserves does not fall; tokens leave a vault only on a call the pool's authority signs.
* `WithdrawDone`: exactly the shares burnt, by their holder; exactly the payouts out of the vaults (at most the
  reserves, at least the minima); the 1,000 locked shares stay; each remaining share's worth does not fall.

Each also says that no other byte of memory changed, beyond the accounts' balances and the pool's counts it names
and a bounded stretch of stack.

## The assumptions, in plain words

**What the other programs do.** lean-svm hands every call to another program to a handler about which nothing is
known; these hypotheses say what the handler does, in the common case of what Agave and the real programs do (a
handler meeting one refuses what it does not describe; the real SPL Token also accepts transfers signed by a
delegate and from an account to itself, and moves lamports for native accounts, so it does not meet
`TransferCheckedSpecFor` as stated):

* `TransferCheckedSpecFor MintHarmless` (for SPL Token and for Token-2022): a token transfer that succeeds, of a
  mint that is a plain 82-byte mint or a Token-2022 mint whose extensions are all in `LeanAmm.harmless`'s
  whitelist (mint close authority, confidential transfers, interest-bearing and scaled amounts, metadata,
  groups and their pointers; `MintHarmless`, `tlvOk`), checked that the accounts are of the mint passed, that
  the source is owned by the authority, the decimals and the balance, and moved exactly the amount between the
  two balances and nothing else. It is asked of no other mint.
* That the pool's mints are such mints when a deposit, swap or withdrawal runs (`MintOk`, a premise of those three
  statements, which also says the mint's data lies before the next account). This is proven where the program
  checks it: `checkMint_harmless` (every mint `checkMint` accepts is harmless) at the opening (`OpenDone` and
  `CurveDone` conclude it, and use it for the curve's transfer) and at the first deposit. That it still holds at
  a later instruction rests on Token-2022 not letting a mint gain other extensions after it is initialized (a
  mint with a close authority, closed and re-created, is the case the program's first-deposit re-check addresses):
  a fact about Token-2022, assumed, not proven here.
* `MintToSpec`, `BurnSpec` (SPL Token, the LP token): minting and burning check the mint's authority (or the
  account's owner) and move exactly the amount in the supply and the account's balance, nothing else.
* `AllocateZeroSpec` (the System program): a zero-byte allocation that succeeds changes nothing but the call's
  own account record on the caller's stack.
* `AgaveSigners`: the runtime lets a call succeed only if every account it asks a signature of signed the
  caller's instruction or is derived from the seeds the caller passes. This one appears inside the `…Done`
  properties, as the premise of their statements about the pool's authority.

lean-amm's `RefineRuntime.handler` checks the same rules executably, and agreed with Agave and the real token
programs on all the refinement cases.

**Where the loader puts things** (`SwapLayout`, `LiqLayout`, `OpenLayout`, `CurveLayout`): the accounts lie above
the stack pointer with 16 MiB to spare before the end of memory (`AboveStack`); the instruction's full accounts
follow one another at least 10,336 bytes apart (the 88-byte header and 10 KiB of room each has), a duplicate
slot taking 8; the instruction data follows the accounts; the stack has the bytes the instruction's calls use
(at most 1,184); the token accounts' data are within Solana's 10 MiB.

**What the loader records of signers.** In `OpenDone`, the authority statement assumes that if the caller holds
the authority's signature then the authority's signer flag in the input is set: the loader serializes each
account once, with its signer flag, and marks later occurrences as duplicates.

**Not covered.** Runs that fail (the runtime discards them); the code of the token and system programs and of the
runtime itself (assumed through the hypotheses above). lean-svm's compiler is not trusted: `Spec.Amm.amm_refines_cpi`
relates the build's bytes to this source, on the inputs `AmmIx` lists and under three assumptions about how the
runtime handles calls (`AmmSpec/Amm/AmmFinal.lean`), and `AmmProofs.Deployed.bytecode_succeeds` concludes that a run
of the build that exits with 0 is a successful run of the source with the same account bytes. `bytecode_ok` adds
`EntrypointDone`, including the account equations and the conditional postconditions above.

Every theorem here rests on Lean's three standard axioms only (`propext`, `Classical.choice`, `Quot.sound`).
-/

namespace AmmProofs

open LeanSVM LeanSVM.CPI Kit LeanAmm

/-- A successful run's instruction byte is one of the five instructions. -/
theorem entrypoint_op {input : Ptr} {s s' : SvmState} {u : Unit} (h : entrypoint input s = .ok u s') :
    ∃ n a0 ix progId, Input.parseIxOnly input s = .ok (n, a0, ix, progId) s ∧ s.readU8 ix.ptr ≤ 4 := by
  unfold entrypoint at h
  obtain ⟨⟨n, a0, ix, progId⟩, s1, h1, h2⟩ := bind_ok h
  have hs := parseIxOnly_ok h1; rw [hs] at h1 h2
  refine ⟨n, a0, ix, progId, h1, ?_⟩
  dsimp only at h2
  obtain ⟨_, s2, h3, h4⟩ := bind_ok h2; obtain ⟨-, hs⟩ := require_ok h3; rw [hs] at h4
  have h5 := load8_ok h4
  rw [UInt64.add_zero] at h5
  generalize s.readU8 ix.ptr = op at h5 ⊢
  split at h5
  · rename_i e; simp at e; subst e; decide
  · split at h5
    · rename_i e; simp at e; subst e; decide
    · split at h5
      · rename_i e; simp at e; subst e; decide
      · split at h5
        · rename_i e; simp at e; subst e; decide
        · split at h5
          · rename_i e; simp at e; subst e; decide
          · cases h5

/-- Parsing and account selection for the executed instruction, followed by its
postcondition under the stated layout and mint assumptions for those accounts. -/
def EntrypointDone (input : Ptr) (s s' : SvmState) : Prop :=
  ∃ n a0 ix progId, Input.parseIxOnly input s = .ok (n, a0, ix, progId) s ∧
    ((s.readU8 ix.ptr = 0 ∧
      ∃ auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 : AccountView,
        OpenWalk s a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progA0 progB0 ∧
        (progA = tokenProg ∨ progA = progA0) ∧ (progB = tokenProg ∨ progB = progA ∨ progB = progB0) ∧
        (OpenLayout s a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA0 progB0 true →
          OpenDone s s' a0 auth mintA mintB vaultA vaultB lpMint sysProg tokenProg progA progB progId ix.ptr true)) ∨
    (s.readU8 ix.ptr = 1 ∧
      ∃ (l : Liquidity) (progA0 progB0 : AccountView), l.user = a0 ∧ s.readU8 (a0 + 1) ≠ 0 ∧
        key s (l.pool + 40) = key s progId ∧
        key s (l.pool + 88 + offVaultA) = key s (l.vaultA + 8) ∧ key s (l.pool + 88 + offVaultB) = key s (l.vaultB + 8) ∧
        key s (l.pool + 88 + offLpMint) = key s (l.lpMint + 8) ∧ key s (l.pool + 88 + offAuth) = key s (l.auth + 8) ∧
        LiquidityWalk s l progA0 progB0 ∧
        (LiqLayout s l progA0 progB0 → MintOk s l.mintA l.mintB → MintOk s l.mintB l.vaultA →
          DepositDone s s' l ix.ptr)) ∨
    (s.readU8 ix.ptr = 2 ∧
      ∃ pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 : AccountView,
        SwapWalk s a0 pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 ∧
        (SwapLayout s a0 pool auth mintIn mintOut vaultIn vaultOut userIn userOut progIn progOut0 →
        MintOk s mintIn mintOut → MintOk s mintOut vaultIn →
        SwapDone s s' a0 pool auth vaultIn vaultOut userIn userOut progId ix.ptr)) ∨
    (s.readU8 ix.ptr = 3 ∧
      ∃ (l : Liquidity) (progA0 progB0 : AccountView), l.user = a0 ∧ key s (l.pool + 40) = key s progId ∧
        key s (l.pool + 88 + offVaultA) = key s (l.vaultA + 8) ∧ key s (l.pool + 88 + offVaultB) = key s (l.vaultB + 8) ∧
        key s (l.pool + 88 + offLpMint) = key s (l.lpMint + 8) ∧ key s (l.pool + 88 + offAuth) = key s (l.auth + 8) ∧
        LiquidityWalk s l progA0 progB0 ∧
        (LiqLayout s l progA0 progB0 → MintOk s l.mintA l.mintB → MintOk s l.mintB l.vaultA →
          WithdrawDone s s' l ix.ptr)) ∨
    (s.readU8 ix.ptr = 4 ∧
      ∃ auth mintA mintB vaultA vaultB sysProg tokenProg progA progB progA0 progB0 creator creatorA : AccountView,
        CurveCoreWalk s a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA progB progA0 progB0 ∧
        CreatorWalk s a0 progId ix.ptr creator creatorA ∧
        (progA = tokenProg ∨ progA = progA0) ∧ (progB = tokenProg ∨ progB = progA ∨ progB = progB0) ∧
        (CurveLayout s a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA0 progB0 creator creatorA ix.ptr →
          CurveDone s s' a0 auth mintA mintB vaultA vaultB sysProg tokenProg progA progB creator creatorA progId
            ix.ptr)))

/-- **Every successful run of the AMM's source (`LeanAmm.entrypoint`).** Under the handler specs (see the module doc), the run parsed its
input without changing anything, and its instruction is an opening, a deposit, a swap, a withdrawal or a curve
opening. The walk and conditional funds properties are recorded in `EntrypointDone`. -/
theorem entrypoint_ok {input : Ptr} {s s' : SvmState} {u : Unit}
    (hT1 : TransferCheckedSpecFor MintHarmless s.cpiHandler tokenProgramKey)
    (hT2 : TransferCheckedSpecFor MintHarmless s.cpiHandler token2022Key)
    (hM : MintToSpec s.cpiHandler tokenProgramKey) (hB : BurnSpec s.cpiHandler tokenProgramKey)
    (hA0 : AllocateZeroSpec s.cpiHandler)
    (h : entrypoint input s = .ok u s') : EntrypointDone input s s' := by
  obtain ⟨n, a0, ix, progId, hp, hop⟩ := entrypoint_op h
  have same : ∀ {n' a0' ix' progId'}, Input.parseIxOnly input s = .ok (n', a0', ix', progId') s →
      n' = n ∧ a0' = a0 ∧ ix' = ix ∧ progId' = progId := by
    intro n' a0' ix' progId' hp'
    rw [hp] at hp'
    simp only [SvmStep.ok.injEq, Prod.mk.injEq] at hp'
    exact ⟨hp'.1.1.symm, hp'.1.2.1.symm, hp'.1.2.2.1.symm, hp'.1.2.2.2.symm⟩
  unfold EntrypointDone
  refine ⟨n, a0, ix, progId, hp, ?_⟩
  have hcases : s.readU8 ix.ptr = 0 ∨ s.readU8 ix.ptr = 1 ∨ s.readU8 ix.ptr = 2 ∨ s.readU8 ix.ptr = 3 ∨
      s.readU8 ix.ptr = 4 := by
    generalize s.readU8 ix.ptr = op at hop ⊢
    have := UInt8.le_iff_toNat_le.mp hop
    have h4 : op.toNat ≤ 4 := by simpa using this
    have : op.toNat = 0 ∨ op.toNat = 1 ∨ op.toNat = 2 ∨ op.toNat = 3 ∨ op.toNat = 4 := by omega
    rcases this with e | e | e | e | e
    · left; exact UInt8.toNat_inj.mp (by simpa using e)
    · right; left; exact UInt8.toNat_inj.mp (by simpa using e)
    · right; right; left; exact UInt8.toNat_inj.mp (by simpa using e)
    · right; right; right; left; exact UInt8.toNat_inj.mp (by simpa using e)
    · right; right; right; right; exact UInt8.toNat_inj.mp (by simpa using e)
  rcases hcases with e | e | e | e | e
  · obtain ⟨n', a0', ix', p', hp', k⟩ := entrypoint_openPool hA0 h
    obtain ⟨rfl, rfl, rfl, rfl⟩ := same hp'
    exact Or.inl ⟨e, k e⟩
  · obtain ⟨n', a0', ix', p', hp', k⟩ := entrypoint_deposit hT1 hT2 hM h
    obtain ⟨rfl, rfl, rfl, rfl⟩ := same hp'
    exact Or.inr (Or.inl ⟨e, k e⟩)
  · obtain ⟨n', a0', ix', p', hp', k⟩ := entrypoint_swap hT1 hT2 h
    obtain ⟨rfl, rfl, rfl, rfl⟩ := same hp'
    exact Or.inr (Or.inr (Or.inl ⟨e, k e⟩))
  · obtain ⟨n', a0', ix', p', hp', k⟩ := entrypoint_withdraw hT1 hT2 hB h
    obtain ⟨rfl, rfl, rfl, rfl⟩ := same hp'
    exact Or.inr (Or.inr (Or.inr (Or.inl ⟨e, k e⟩)))
  · obtain ⟨n', a0', ix', p', hp', k⟩ := entrypoint_openCurve hA0 hT1 hT2 h
    obtain ⟨rfl, rfl, rfl, rfl⟩ := same hp'
    exact Or.inr (Or.inr (Or.inr (Or.inr ⟨e, k e⟩)))

end AmmProofs
