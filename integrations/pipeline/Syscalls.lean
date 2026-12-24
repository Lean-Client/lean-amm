import LeanSVM
open LeanSVM
namespace Smoke

def entrypoint (input : Ptr) : SolanaM Unit := do
  -- Synthetic input has zero accounts followed by a fixed 8-byte seed and a 32-byte program ID.
  let seed ← stackAlloc 16
  storeU64 seed 0 (input + 16)
  storeU64 seed 8 8
  let out ← stackAlloc 40
  let rc ← sysTryFindProgramAddress seed 1 (input + 24) out (out + 32)
  SolanaM.require (rc == 0) 55
  sysSetReturnData out 33

private def mock : SvmState := { SvmState.empty with
  findPda := fun mem seeds n prog =>
    if memReadU64 mem seeds == 116 && memReadU64 mem (seeds + 8) == 8 && n == 1 && prog == 124 then
      some (List.replicate 32 90, 254)
    else none }

#guard (SolanaM.runEntry (entrypoint 100) .empty).1 == 55
#guard (SolanaM.runEntry (entrypoint 100) mock).1 == 0
#guard (SolanaM.runEntry (entrypoint 100) mock).2.returnData == (List.replicate 32 90 ++ [254])
#guard (SolanaM.runEntry (sysSetReturnData 100 1025) .empty).1 == 1
#guard (SolanaM.runEntry (sysSetReturnData 100 1024) .empty).2.returnData.length == 1024
#guard (SolanaM.runEntry (sysSetReturnData 100 0) { mock with returnData := [1,2,3] }).2.returnData == []
end Smoke
