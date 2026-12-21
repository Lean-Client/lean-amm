import PromiseProofs
import Lean.Util.CollectAxioms

open Lean LeanAmmV2.Review

-- Keep both obligations meaningful even if the definition of Checked changes.
example {α : Type} {accept claim exercise : α → Prop} (p : Checked accept claim exercise) :
    (∀ x, accept x → claim x) ∧ (∃ x, accept x ∧ exercise x) :=
  ⟨p.holds, p.witness⟩

run_cmd do
  let env ← getEnv
  let reviewed := #[`rates, `feeOnInput, `feeOnOutput, `deposit, `withdrawal,
                    `locking, `vesting, `adjustment]
  let some info := getStructureInfo? env ``AllPromises | throwError "Expected AllPromises structure"
  unless info.fieldNames == reviewed do
    throwError "Expected AllPromises fields {reviewed}, found {info.fieldNames}"
  for field in reviewed do
    let some proj := env.find? (``AllPromises ++ field) | throwError "Missing field {field}"
    let .forallE _ arg result _ := proj.type | throwError "Invalid projection {field}"
    unless arg.isConstOf ``AllPromises && result.isAppOfArity ``Checked 4 do
      throwError "AllPromises.{field} must be a Checked promise"

  let some (.thmInfo proof) := env.find? ``complete | throwError "Expected theorem complete"
  unless proof.type.isConstOf ``AllPromises &&
      env.getModuleIdxFor? proof.name == env.getModuleIdx? `PromiseProofs do
    throwError "PromiseProofs must prove complete : AllPromises"

  for mod in [`Promises, `Curve, `PromiseProofs] do
    let some idx := env.getModuleIdx? mod | throwError "Missing module {mod}"
    let data := env.header.moduleData[idx]!
    if mod == `Promises then
      -- Lean adds implicit Init imports for ordinary modules.
      let imports := (data.imports.map (·.module)).filter (· != `Init)
      unless imports == #[`LeanAmmV2.Program] do
        throwError "Promises must import only LeanAmmV2.Program, found {imports}"
      for name in [``Checked, ``AllPromises] do
        unless env.getModuleIdxFor? name == some idx do
          throwError "{name} must be declared in Promises"
    -- Include definitions, private helpers and generated declarations.
    for c in data.constants do
      if c matches .axiomInfo _ then throwError "Unexpected axiom {c.name}"
      for ax in ← collectAxioms c.name do
        unless #[``propext, ``Classical.choice, ``Quot.sound].contains ax do
          throwError "Unexpected axiom {ax} in {c.name}"
    logInfo m!"{mod} passed the axiom check for {data.constants.size} declarations."
  logInfo m!"All {reviewed.size} reviewed promises are proved by complete."
