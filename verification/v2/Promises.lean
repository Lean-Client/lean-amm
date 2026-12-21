import LeanAmmV2.Program

/-!
# AMM v2 source promises

Review this file and the functions it calls. Each promise requires a proof
for every accepted case and an actual example passing that same predicate.
The final predicate names the branch or edge the example must exercise.
The source helpers operate on amounts after input transfer fees and before
output transfer fees. These are not claims about the whole instruction.
-/
namespace LeanAmmV2.Review
open LeanSVM

structure Checked {α : Type} (accept claim exercise : α → Prop) : Prop where
  holds : ∀ x, accept x → claim x
  witness : ∃ x, accept x ∧ exercise x

-- Rates use parts per billion. The caller supplies base and variable rates.
structure Rate where
  base : UInt64
  variablePart : UInt64
  total : UInt64
  protocol : UInt64

def Rate.accept (x : Rate) :=
  Fees.lpRate x.base x.variablePart = x.total ∧ Fees.protocolRate x.total = x.protocol

def Rate.claim (x : Rate) :=
  let f := x.total.toNat
  f ≤ 890000000 ∧ x.protocol.toNat ≤ f ∧
  x.protocol.toNat = if f < 5000000 then f / 2
    else if f ≤ 10000000 then 2500000 else 2500000 + (f - 10000000) / 10

structure Swap where
  ri : UInt64
  ro : UInt64
  vi : UInt64
  vo : UInt64
  net : UInt64
  fee : UInt64
  compound : UInt64
  out : UInt64
  ni : UInt64
  no : UInt64
  lp : UInt64
  protocol : UInt64
  before : SvmState
  after : SvmState

def Swap.accept (onInput : Bool) (x : Swap) :=
  swapStep x.ri x.ro x.vi x.vo x.net x.fee (Fees.protocolRate x.fee) x.compound onInput x.before =
    .ok (x.out, x.ni, x.no, x.lp, x.protocol) x.after

-- ri/ro are starting real reserves, ni/no final, vi/vo virtual.
-- Both token books balance, and the effective product cannot decrease.
def Swap.claim (onInput : Bool) (x : Swap) :=
  let fees := x.lp.toNat + x.protocol.toNat
  x.ni.toNat + (if onInput then fees else 0) = x.ri.toNat + x.net.toNat ∧
  x.no.toNat + x.out.toNat + (if onInput then 0 else fees) = x.ro.toNat ∧
  (x.ri.toNat + x.vi.toNat) * (x.ro.toNat + x.vo.toNat) ≤
    (x.ni.toNat + x.vi.toNat) * (x.no.toNat + x.vo.toNat)

def Swap.exercise (x : Swap) :=
  0 < x.vi ∧ 0 < x.vo ∧ 0 < x.compound ∧ x.compound < 10000 ∧
  0 < x.out ∧ 0 < x.lp ∧ 0 < x.protocol

structure Deposit where
  sentA : UInt64
  sentB : UInt64
  a : UInt64
  b : UInt64
  supply : UInt64
  minimum : UInt64
  minted : UInt64
  payA : UInt64
  payB : UInt64
  before : SvmState
  after : SvmState

def Deposit.accept (x : Deposit) :=
  addStep x.sentA x.sentB x.a x.b x.supply x.minimum x.before = .ok (x.minted,x.payA,x.payB) x.after

def Deposit.claim (x : Deposit) :=
  0 < x.minted.toNat ∧ x.minimum.toNat ≤ x.minted.toNat ∧
  x.payA.toNat ≤ x.sentA.toNat ∧ x.payB.toNat ≤ x.sentB.toNat ∧
  x.payA.toNat * x.supply.toNat ≥ x.minted.toNat * x.a.toNat ∧
  x.payB.toNat * x.supply.toNat ≥ x.minted.toNat * x.b.toNat

structure Withdrawal where
  burn : UInt64
  a : UInt64
  b : UInt64
  supply : UInt64
  minA : UInt64
  minB : UInt64
  outA : UInt64
  outB : UInt64
  before : SvmState
  after : SvmState

def Withdrawal.accept (x : Withdrawal) :=
  removeStep x.burn x.a x.b x.supply x.minA x.minB x.before = .ok (x.outA,x.outB) x.after

def Withdrawal.claim (x : Withdrawal) :=
  x.outA.toNat = x.burn.toNat * x.a.toNat / x.supply.toNat ∧
  x.outB.toNat = x.burn.toNat * x.b.toNat / x.supply.toNat ∧
  x.outA.toNat ≤ x.a.toNat ∧ x.outB.toNat ≤ x.b.toNat ∧
  x.minA.toNat ≤ x.outA.toNat ∧ x.minB.toNat ≤ x.outB.toNat

structure Lock where
  free : UInt64
  permanent : UInt64
  vesting : UInt64
  addPermanent : UInt64
  addVesting : UInt64
  newFree : UInt64
  newPermanent : UInt64
  newVesting : UInt64

def Lock.accept (x : Lock) :=
  lockStep x.free x.permanent x.vesting x.addPermanent x.addVesting =
    (true,x.newFree,x.newPermanent,x.newVesting)

def Lock.claim (x : Lock) :=
  x.newPermanent.toNat = x.permanent.toNat + x.addPermanent.toNat ∧
  x.newVesting.toNat = x.vesting.toNat + x.addVesting.toNat ∧
  x.newFree.toNat + x.addPermanent.toNat + x.addVesting.toNat = x.free.toNat ∧
  (x.addVesting.toNat = 0 ∨ x.vesting.toNat = 0)

structure Vest where
  locked : UInt64
  free : UInt64
  released : UInt64
  due : UInt64
  newReleased : UInt64
  newLocked : UInt64
  newFree : UInt64

def Vest.accept (x : Vest) :=
  x.free.toNat + x.locked.toNat < 2^64 ∧
  vestStep x.locked x.free x.released x.due = (x.newReleased,x.newLocked,x.newFree)

def Vest.claim (x : Vest) :=
  x.newLocked.toNat ≤ x.locked.toNat ∧
  x.newFree.toNat + x.newLocked.toNat = x.free.toNat + x.locked.toNat

structure Adjust where
  flag : UInt8
  poolPermanent : UInt64
  permanent : UInt64
  vesting : UInt64
  free : UInt64
  supply : UInt64

def Adjust.accept (x : Adjust) :=
  adjustOk x.flag x.poolPermanent x.permanent x.vesting x.free x.supply = true

def Adjust.claim (x : Adjust) :=
  x.flag = 1 ∧ x.poolPermanent = 0 ∧ x.permanent = 0 ∧ x.vesting = 0 ∧ x.free = x.supply

structure AllPromises : Prop where
  rates : Checked Rate.accept Rate.claim (fun x => 0 < x.variablePart ∧ 10000000 < x.total)
  feeOnInput : Checked (Swap.accept true) (Swap.claim true) Swap.exercise
  feeOnOutput : Checked (Swap.accept false) (Swap.claim false) Swap.exercise
  deposit : Checked Deposit.accept Deposit.claim (fun x => 0 < x.minimum ∧ x.payA < x.sentA)
  withdrawal : Checked Withdrawal.accept Withdrawal.claim (fun x =>
    0 < x.minA ∧ 0 < x.minB ∧ x.outA.toNat * x.supply.toNat < x.burn.toNat * x.a.toNat)
  locking : Checked Lock.accept Lock.claim (fun x => 0 < x.addPermanent ∧ 0 < x.addVesting)
  vesting : Checked Vest.accept Vest.claim (fun x => 0 < x.newLocked ∧ x.newFree > x.free)
  adjustment : Checked Adjust.accept Adjust.claim (fun x => 0 < x.supply)

end LeanAmmV2.Review
