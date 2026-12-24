import LeanAmmV2.Program

/-!
Local-only, exact-in Pipeline strategy. The program owns a v2 pool and its
positions. Open an ordinary v2 pool and use register_existing_market. Both
entry paths trade against the same reserves and accrue to the same positions.
-/
open LeanSVM LeanSVM.CPI LeanSVM.Math LeanAmmV2
namespace Pipeline

-- Little-endian Pipeline v1 discriminators.
abbrev infoTag : UInt64 := 0x614d07d8ad6c89b4
abbrev resolveTag : UInt64 := 0x3e067b2f6fede10c
abbrev quoteTag : UInt64 := 0xda9825b63b5b8b86
abbrev swapTag : UInt64 := 0x8ca2ea9b6bc1eba1

/-- Restrict this build at creation. Every market_info response therefore
describes a classic SPL pair, with B as fee mint on both paths. -/
@[noinline] def opening (a0 : AccountView) (ix : Ptr) (len n : UInt64) : SolanaM Unit := do
  SolanaM.require (len == 96 && n == 15) Err.invalidInstructionData
  SolanaM.require ((← loadU8 ix 3) == 1 && (← loadU8 ix 4) == 0 &&
    (← loadU8 ix 5) == 0 && (← loadU8 ix 2) &&& 1 == 0) E.badParams
  SolanaM.require ((← loadU64 ix 64) > 0 && (← loadU64 ix 72) > 0 &&
    (← loadU64 ix 48) == 0 && (← loadU64 ix 56) == 0) E.badParams
  checkTokenProg (← resolveAt (← accountAt a0 13) a0)
  checkTokenProg (← resolveAt (← accountAt a0 14) a0)

/-- Market discovery and quotes must support read-only pool accounts. -/
@[noinline] def readPool (pool : AccountView) (pid : Ptr) : SolanaM Unit := do
  AccountView.requireNonDup pool
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr pool) pid) E.badPool
  SolanaM.require ((← AccountView.dataLen pool) == poolSize) E.badPool
  let d := AccountView.dataPtr pool
  SolanaM.require ((← loadU64 d 0) == poolMagic && (← loadU8 d pMode) == 1 &&
    (← loadU8 d pSched) == 0 && (← loadU8 d pDyn) == 0) E.badPool

@[noinline] def marketInfo (d : Ptr) : SolanaM Unit := do
  -- Vec<mint>, Vec<vault>, supports_exact_out=false, fee_mint=Some(1).
  let buf ← stackAlloc 144
  storeU32 buf 0 2
  pubkeyCopy (buf + 4) (d + pMintA)
  pubkeyCopy (buf + 36) (d + pMintB)
  storeU32 buf 68 2
  pubkeyCopy (buf + 72) (d + pVaultA)
  pubkeyCopy (buf + 104) (d + pVaultB)
  storeU8 buf 136 0
  storeU8 buf 137 1
  storeU8 buf 138 1
  sysSetReturnData buf 139

@[noinline] def resolve (d : Ptr) (aToB : Bool) : SolanaM Unit := do
  let buf ← stackAlloc 72
  storeU32 buf 0 2
  pubkeyCopy (buf + 4) (d + (if aToB then pVaultB else pVaultA))
  storeU8 buf 36 1
  pubkeyCopy (buf + 37) (d + pAuth)
  storeU8 buf 69 0
  storeU8 buf 70 1
  sysSetReturnData buf 71

/-- Authenticate exactly the canonical market PDA, never a supplied authority.
Seeds: "market", strategy id, pool address. The pinned router is PiPEf4…wf34. -/
@[noinline] def authenticate (market pool : AccountView) (pid : Ptr) : SolanaM Unit := do
  SolanaM.require (← AccountView.isSigner market) Err.missingRequiredSignature
  let b ← stackAlloc 128
  storeU64 b 48 0x74656b72616d
  storeU64 b 0 (b + 48)
  storeU64 b 8 6
  storeU64 b 16 pid
  storeU64 b 24 32
  storeU64 b 32 (AccountView.keyPtr pool)
  storeU64 b 40 32
  storeU64 b 56 0xc32eb5b8f391d105
  storeU64 b 64 0xbed7bfedc758db83
  storeU64 b 72 0xbc05d420abdd7b6c
  storeU64 b 80 0xffb6598836eaffdb
  let rc ← sysTryFindProgramAddress b 3 (b + 56) (b + 88) (b + 120)
  SolanaM.require (rc == 0) E.badPool
  SolanaM.require (← pubkeyEq (AccountView.keyPtr market) (b + 88)) E.badPool

/-- Exact-in trade with optional trader, empty strategy extra and a
discriminator-specific trailer. Read no variable field before bounding it. -/
@[noinline] def trade (ix : Ptr) (len trailer : UInt64) : SolanaM Bool := do
  SolanaM.require (len >= 24 + trailer) Err.invalidInstructionData
  let someTrader ← loadU8 ix 19
  SolanaM.require (someTrader <= 1) Err.invalidInstructionData
  let endPos : UInt64 := if someTrader == 1 then 56 else 24
  SolanaM.require (len == endPos + trailer) Err.invalidInstructionData
  SolanaM.require ((← loadU32 ix (endPos - 4)) == 0) Err.invalidInstructionData
  let i ← loadU8 ix 9
  SolanaM.require ((← loadU8 ix 8) == 0 && i <= 1 && (← loadU8 ix 10) == 1 - i) E.badParams
  SolanaM.require ((← loadU64 ix 11) > 0) E.badParams
  return i == 0

/-- One price function for quotes and settlement, reusing v2's exact fee
rounding, protocol split and swap arithmetic. -/
@[noinline] def price (d : Ptr) (aToB : Bool) (amount : UInt64) :
    SolanaM (UInt64 × UInt64 × UInt64 × UInt64 × UInt64) := do
  let now ← nowPoint ((← loadU8 d pByTime) == 1)
  SolanaM.require (now >= (← loadU64 d pAct)) E.notActive
  let a ← loadU64 d pResA
  let b ← loadU64 d pResB
  SolanaM.require (a > 0 && b > 0 && (← loadU64 d pLiq) > 0) E.impaired
  let rate ← loadU64 d pCliff
  swapStep (if aToB then a else b) (if aToB then b else a)
    0 0 amount rate (Fees.protocolRate rate) 0 (!aToB)

/-- Loaded vaults must still be initialized classic SPL accounts.
A frozen account cannot currently settle, even with adequate reserves. -/
@[noinline] def liveVault (vault : AccountView) : SolanaM Unit := do
  SolanaM.require (← isSplToken (AccountView.ownerPtr vault)) E.badVault
  SolanaM.require ((← AccountView.dataLen vault) == 165) E.badVault
  SolanaM.require ((← loadU8 (AccountView.dataPtr vault) 108) == 1) E.badVault

/-- The quoter supplies the fixed ten accounts plus the two resolved ones.
Trader accounts may be placeholders and are never read when quoting. -/
@[noinline] def quote (a0 pool : AccountView) (aToB : Bool) (amount : UInt64) : SolanaM Unit := do
  let d := AccountView.dataPtr pool
  let input ← resolveAt (← accountAt a0 5) a0
  let output ← resolveAt (← accountAt a0 10) a0
  requireRecorded pool input (if aToB then pVaultA else pVaultB) E.badVault
  requireRecorded pool output (if aToB then pVaultB else pVaultA) E.badVault
  requireRecorded pool (← resolveAt (← accountAt a0 6) a0) (if aToB then pMintA else pMintB) E.badMint
  requireRecorded pool (← resolveAt (← accountAt a0 7) a0) (if aToB then pMintB else pMintA) E.badMint
  requireRecorded pool (← resolveAt (← accountAt a0 11) a0) pAuth E.badPool
  checkTokenProg (← resolveAt (← accountAt a0 8) a0)
  checkTokenProg (← resolveAt (← accountAt a0 9) a0)
  liveVault input
  liveVault output
  if aToB then requireSolvent d input output else requireSolvent d output input
  let _ ← checkedAdd64 (← amountOf input) amount
  let (out, _, _, _, _) ← price d aToB amount
  let buf ← stackAlloc 16
  storeU64 buf 0 amount
  storeU64 buf 8 out
  sysSetReturnData buf 16

/-- Classic SPL transfers have no withheld amount. The entire new credit
must be available AFTER excluding all obligations. Donation surplus is
never part of the price. Guard each subtraction before executing it. -/
@[inline] def coversCredit (balance reserve owed protocol sent : UInt64) : Bool :=
  balance >= reserve && balance - reserve >= owed &&
  balance - reserve - owed >= protocol && balance - reserve - owed - protocol >= sent

@[noinline] def checkCredit (d : Ptr) (input : AccountView) (aToB : Bool) (sent : UInt64) :
    SolanaM Unit := do
  let off : UInt64 := if aToB then 0 else 8
  SolanaM.require (coversCredit (← amountOf input) (← loadU64 d (pResA + off))
    (← loadU64 d (pOwedA + off)) (← loadU64 d (pProtoA + off)) sent) E.impaired

@[noinline] def settleSwap (market pool : AccountView) (pid ix : Ptr) (aToB : Bool) : SolanaM Unit := do
  authenticate market pool pid
  checkPool pool pid
  let trader ← nextDistinct pool
  let source ← nextDistinct trader
  let dest ← nextDistinct source
  let input ← nextDistinct dest
  let mintIn ← nextDistinct input
  let mintOut ← nextDistinct mintIn
  let tok ← nextDistinct mintOut
  checkTokenProg tok
  let dup ← AccountView.nextCursor tok
  let outProg ← AccountView.resolveDup dup 8 tok
  checkTokenProg outProg
  let output ← nextDistinct dup
  let auth ← nextDistinct output
  SolanaM.require (← pubkeyEq (ix + 20) (AccountView.keyPtr trader)) E.badParams
  requireRecorded pool auth pAuth E.badPool
  requireRecorded pool input (if aToB then pVaultA else pVaultB) E.badVault
  requireRecorded pool output (if aToB then pVaultB else pVaultA) E.badVault
  requireRecorded pool mintIn (if aToB then pMintA else pMintB) E.badMint
  requireRecorded pool mintOut (if aToB then pMintB else pMintA) E.badMint
  SolanaM.require (← isSplToken (AccountView.ownerPtr mintIn)) E.badMint
  SolanaM.require (← isSplToken (AccountView.ownerPtr mintOut)) E.badMint
  let d := AccountView.dataPtr pool
  let sent ← loadU64 ix 56
  SolanaM.require (sent == (← loadU64 ix 11)) E.badParams
  liveVault input
  liveVault output
  checkCredit d input aToB sent
  if aToB then requireCovered d pResB pOwedB pProtoB output
  else requireCovered d pResA pOwedA pProtoA output
  let (out, newIn, newOut, lp, proto) ← price d aToB sent
  SolanaM.require (out >= (← loadU64 ix 64)) E.slippage
  swapBooks d aToB (!aToB) newIn newOut lp proto
  let before ← amountOf dest
  payOut outProg output mintOut dest auth out (← loadU8 d (if aToB then pDecB else pDecA))
    0 market 0 pool (← loadU8 d pBump)
  let after ← amountOf dest
  SolanaM.require (after >= before && after - before == out) E.slippage
  if aToB then requireSolvent d input output else requireSolvent d output input

/-- Local test only. 0x58 repeated is a synthetic fee recipient. -/
def entrypoint (input : Ptr) : SolanaM Unit := do
  let (n, a0, ix, pid) ← Input.parseIxOnly input
  SolanaM.require (ix.len >= 1) Err.invalidInstructionData
  if (← loadU8 ix.ptr 0) <= 8 then
    if (← loadU8 ix.ptr 0) == 0 then opening a0 ix.ptr ix.len n
    let testDest : UInt64 := 0x5858585858585858
    run testDest testDest testDest testDest input
  else
    SolanaM.require (ix.len >= 8 && n > 0) Err.invalidInstructionData
    let tag ← loadU64 ix.ptr 0
    if tag == infoTag then
      SolanaM.require (ix.len == 8) Err.invalidInstructionData
      readPool a0 pid
      marketInfo (AccountView.dataPtr a0)
    else
      SolanaM.require (n >= 10) Err.notEnoughAccountKeys
      let pool ← nextDistinct a0
      readPool pool pid
      let d := AccountView.dataPtr pool
      if tag == resolveTag then
        let dir ← trade ix.ptr ix.len 1
        SolanaM.require ((← loadU8 ix.ptr (ix.len - 1)) == 0) E.badParams
        resolve d dir
      else if tag == quoteTag then
        let dir ← trade ix.ptr ix.len 0
        SolanaM.require (n == 12) Err.notEnoughAccountKeys
        quote a0 pool dir (← loadU64 ix.ptr 11)
      else if tag == swapTag then
        SolanaM.require (n == 12 && ix.len == 72) Err.invalidInstructionData
        let dir ← trade ix.ptr ix.len 16
        settleSwap a0 pool pid ix.ptr dir
      else SolanaM.fail Err.invalidInstructionData
end Pipeline
