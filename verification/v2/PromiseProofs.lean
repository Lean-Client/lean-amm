import Promises
import Curve
import LeanAmmV2.Proofs

namespace LeanAmmV2.Review
open LeanSVM LeanAmmV2.Proofs

set_option maxRecDepth 10000
set_option maxHeartbeats 1200000

private theorem swapBooks (onInput : Bool) (x : Swap) (h : Swap.accept onInput x) :
    Swap.claim onInput x := by
  have books := Reserves.swapStep_books h
  exact ⟨books.1, books.2, curve h⟩

-- Both fee sides use the same starting reserves and include both virtual
-- reserves, a nonzero protocol share and partial LP fee compounding.
private def inputCase : Swap :=
  ⟨10000,20000,1000,2000,2000,10000000,5000,3355,11987,16645,8,5,.empty,.empty⟩
private def outputCase : Swap :=
  ⟨10000,20000,1000,2000,2000,10000000,5000,3350,12000,16628,13,9,.empty,.empty⟩

theorem complete : AllPromises where
  rates := by
    constructor
    · intro x h
      obtain ⟨a,b⟩ := h
      unfold Rate.claim
      rw [← b, ← a]
      exact ⟨lpRate_le _ _, protocolRate_le _, protocolRate_toNat _⟩
    · exact ⟨⟨11000000,1000000,12000000,2700000⟩, ⟨rfl,rfl⟩, by decide⟩
  feeOnInput :=
    ⟨swapBooks true, inputCase, by rfl, by unfold Swap.exercise inputCase; decide⟩
  feeOnOutput :=
    ⟨swapBooks false, outputCase, by rfl, by unfold Swap.exercise outputCase; decide⟩
  deposit := by
    constructor
    · intro x h
      obtain ⟨pos,minimum,a,b,_,_,ca,cb⟩ := addStep_ok _ _ _ _ _ _ _ _ _ _ _ h
      exact ⟨pos,minimum,a,b,ca,cb⟩
    · exact ⟨⟨2001,1000,18000,9000,9000,1000,1000,2000,1000,.empty,.empty⟩, by rfl, by decide⟩
  withdrawal := by
    constructor
    · intro x h
      obtain ⟨a,b,ca,cb,ma,mb,_,_⟩ := removeStep_ok _ _ _ _ _ _ _ _ _ _ h
      exact ⟨a,b,ca,cb,ma,mb⟩
    · exact ⟨⟨1000,16695,11980,10000,1669,1198,1669,1198,.empty,.empty⟩, by rfl, by decide⟩
  locking := by
    constructor
    · intro x h
      obtain ⟨a,b,c,_,d⟩ := lockStep_ok h
      exact ⟨a,b,c,d⟩
    · exact ⟨⟨100,5,0,20,30,50,25,30⟩, rfl, by decide⟩
  vesting :=
    ⟨fun _ h => vestStep_keeps h.1 h.2,
      ⟨40,60,5,15,15,30,70⟩, ⟨by decide,rfl⟩, by decide⟩
  adjustment :=
    ⟨fun _ h => adjustOk_spec h, ⟨1,0,0,0,150,150⟩, rfl, by decide⟩

end LeanAmmV2.Review
