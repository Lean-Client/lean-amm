#!/usr/bin/env bash
# Offline local replay. All VMs, signers, token mints and account state are disposable.
set -euo pipefail
umask 077
base="$(cd "$(dirname "$0")" && pwd)"
: "${PIPELINE_REPO:?Set PIPELINE_REPO to the Pipeline checkout}"
: "${LEAN_SVM_REPO:?Set LEAN_SVM_REPO to the lean-svm checkout}"
: "${LEAN_V2_SOURCE:?Set LEAN_V2_SOURCE to the v2 release source directory}"
router="$(realpath "$PIPELINE_REPO")"
compiler="$(realpath "$LEAN_SVM_REPO")"
v2="$(realpath "$LEAN_V2_SOURCE")"
so="$(realpath "${PIPELINE_SO:-$router/programs/target/deploy/pipeline.so}")"
router_rev=dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14
compiler_rev=0b534f9df7dbb53c39579a1c89f827b26ae20e42
dest="$(mktemp -d "${TMPDIR:-/tmp}/lean-pipeline.XXXXXXXX")"
printf 'Local results in %s\n' "$dest"
export LEAN_NUM_THREADS=4 CARGO_BUILD_JOBS=2 CARGO_PROFILE_DEV_DEBUG=0
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-stable}" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$dest/target}"
export LEAN_PIPELINE_REPORT="$dest/pipeline-check.json"
export LEAN_PIPELINE_SO="$dest/strategy/lean_pipeline.so" PIPELINE_SBF_DIR="$dest/programs"
export ELAN_NO_PROMPT=1
mkdir "$dest"/{compiler,router,strategy,programs}
git -C "$compiler" archive "$compiler_rev" | tar -xf - -C "$dest/compiler"
git -C "$router" archive "$router_rev" | tar -xf - -C "$dest/router"
patch -s -p1 -d "$dest/compiler" --fuzz=0 < "$base/set-return-data.patch"
cp "$so" "$PIPELINE_SBF_DIR/pipeline.so"
cp "$base"/{Pipeline.lean,Accounting.lean,Syscalls.lean,lakefile.toml} "$dest/strategy/"
while read -r _ file; do
  install -Dm644 "$v2/$file" "$dest/strategy/$file"
done < "$base/v2.sha256"
tests="$dest/router/crates/pipeline-tests/tests"
install -Dm644 "$base/lean_market.rs" "$tests/lean_market.rs"
install -Dm644 "$base/route_test.rs" "$tests/lean/route_test.rs"
run_lean() {
  if [[ -n "${LEAN_RUNNER:-}" ]]; then
    MEM=6G "$LEAN_RUNNER" lake "$@"
  else
    (ulimit -s 1048576 2>/dev/null || true; nice -n 19 lake "$@")
  fi
}
cd "$dest/strategy"
sha256sum -c "$base/v2.sha256"
printf '%s  %s\n' '6853954e502ea682dbce688f1cab2eb05f7b44974530558e39bb4a182c6c512d' "$PIPELINE_SBF_DIR/pipeline.so" | sha256sum -c -
run_lean update
run_lean build Pipeline LeanAmmV2.Proofs.Reserves
run_lean env lean Syscalls.lean
run_lean env lean Accounting.lean | tee "$dest/axioms.txt"
python3 - "$dest/axioms.txt" <<'PY'
import pathlib, re, sys
axioms = {}
for line in pathlib.Path(sys.argv[1]).read_text().splitlines():
    match = re.fullmatch(r"'Pipeline.Proofs\.(\w+)' depends on axioms: \[(.*)\]", line)
    if match:
        axioms[match.group(1)] = set(match.group(2).split(", "))
if set(axioms) != {"exactCredit", "noHiddenDeficit", "prefundedBooks"} or any(
    a - {"propext", "Classical.choice", "Quot.sound"} for a in axioms.values()
):
    raise SystemExit("unexpected proof dependencies")
PY
run_lean exe lean-svm build Pipeline Pipeline.entrypoint -o "$LEAN_PIPELINE_SO"
printf '%s  %s\n' 'ca6bcbcb5fc73584e52bf353d371549d7c84dec3a2eaa919cd9bcd4f219ba580' "$LEAN_PIPELINE_SO" | sha256sum -c -
cd "$dest/router"
nice -n 15 cargo test --offline --locked -p pipeline-tests --test lean_market -- \
    --nocapture --test-threads=1 | tee "$dest/tests.txt"
python3 - "$dest" <<'PY'
import hashlib, json, pathlib, sys
root = pathlib.Path(sys.argv[1])
report = json.loads((root / "pipeline-check.json").read_text())
if report["source"]["kind"] != "svm" or report["summary"] != {"result":"pass", "pass":13, "warn":0, "fail":0, "skip":1}:
    raise SystemExit("unexpected checker summary")
for label, file in [("router", "programs/pipeline.so"), ("strategy", "strategy/lean_pipeline.so")]:
    payload = (root / file).read_bytes().rstrip(b"\0")
    if report[label]["executable_sha256"] != hashlib.sha256(payload).hexdigest():
        raise SystemExit("checker hash mismatch for " + label)
print("Verified offline build, proofs, test suite and checker report in", root)
PY
