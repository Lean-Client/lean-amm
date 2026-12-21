#!/bin/sh
# Run in the same lake environment as check-promises.sh. Every mutation
# uses a disposable copy of the reviewed source and the actual proof files.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp "$here/check-promises.sh" "$here/CheckPromises.lean" "$here/Curve.lean" "$work/"

reset_case() {
  cp "$here/Promises.lean" "$here/PromiseProofs.lean" "$here/PROMISES.sha256" "$work/"
}
# Simulate a reviewer updating the fingerprint so we also exercise the
# structural gate, independently of the source file checksum.
repin() { (cd "$work" && sha256sum Promises.lean > PROMISES.sha256); }
reject() {
  if sh "$work/check-promises.sh" >"$work/log" 2>&1; then
    echo "Unexpected acceptance of $1" >&2
    exit 1
  fi
  if ! grep -Fq "$2" "$work/log"; then
    cat "$work/log" >&2
    exit 1
  fi
  echo "Rejected $1"
}
reset_case
sh "$work/check-promises.sh"
sed -i 's/f ≤ 890000000/f ≤ 990000000/' "$work/Promises.lean"
reject 'unreviewed fee change' 'Promises.lean: FAILED'

reset_case
sed -i '/^  adjustment : Checked /d' "$work/Promises.lean"
sed -i '/^  adjustment :=/,+1d' "$work/PromiseProofs.lean"
repin
reject 'deletion of a promise and its proof' 'Expected AllPromises fields'

reset_case
sed -i 's/^  adjustment : Checked .*/  adjustment : True/' "$work/Promises.lean"
sed -i '/^  adjustment :=/,+1c\  adjustment := True.intro' "$work/PromiseProofs.lean"
repin
reject 'replacement of a promise by True' 'adjustment must be a Checked promise'

reset_case
sed -i '1a import LeanAmmV2.Proofs' "$work/Promises.lean"
repin
reject 'proof import in the declarations' 'Promises must import only'

reset_case
printf '\nprivate axiom unreviewed : False\n' >> "$work/PromiseProofs.lean"
reject 'unreferenced private axiom' 'Unexpected axiom'

reset_case
# The example remains a successful swap but no longer exercises compounding.
sed -i 's/10000000,5000,3355,11987,16645,8,5/10000000,0,3355,11980,16645,15,5/' "$work/PromiseProofs.lean"
reject 'successful swap missing the requested edge case' 'is false'
