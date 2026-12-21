#!/bin/sh
# Run inside the pinned AMM source snapshot under lake env, after building
# LeanAmmV2.Proofs. Only the declarations have a separate review fingerprint.
set -eu
export LEAN_NUM_THREADS=4
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
printf '%s  %s\n' 'd2997fd3f6e6ad27ee63b6d8edf295c6a881cae8a99bac0f0c6585cc33042cd5' SOURCE-SHA256SUMS | sha256sum -c -
sha256sum --quiet -c SOURCE-SHA256SUMS
(cd "$here" && sha256sum -c PROMISES.sha256)

out=$(mktemp -d)
trap 'rm -f "$out/Promises.olean" "$out/Curve.olean" "$out/PromiseProofs.olean"; rmdir "$out"' EXIT
export LEAN_PATH="$out:${LEAN_PATH:?Run from the snapshot under lake env}"
for module in Promises Curve PromiseProofs; do
  nice -n 19 lean -j2 -M 4096 -DwarningAsError=true --root="$here" -o "$out/$module.olean" "$here/$module.lean"
done
nice -n 19 lean -j2 -M 4096 -DwarningAsError=true --root="$here" "$here/CheckPromises.lean"
