#!/usr/bin/env python3
"""Assemble a clean Lean venue workspace at a pinned Titan commit."""
import argparse
import io
from pathlib import Path
import shutil
import subprocess
import tarfile

from replay import FIXTURES, PROGRAM

BASE = "d37f568067ffc983c8bf7106ffc0054db0ca978d"
HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("template", type=Path, help="local Titan integration-template clone")
    parser.add_argument("output", type=Path, help="new directory outside the template")
    args = parser.parse_args()
    dest = args.output.resolve()
    # Export exactly BASE, regardless of local edits, branches or untracked files.
    archive = subprocess.check_output(
        ["git", "-C", args.template.resolve(), "archive", "--format=tar", BASE]
    )
    dest.mkdir()
    with tarfile.open(fileobj=io.BytesIO(archive)) as source:
        source.extractall(dest, filter="data")
    subprocess.run(["git", "-C", dest, "apply", "--no-index", "--whitespace=error-all",
                    HERE / "wiring.patch"], check=True)
    program = dest / "program-template/programs/titan-v3-venue-template"
    for source in (HERE / "lean").glob("*.rs"):
        shutil.copyfile(source, dest / "src/your_venue" / source.name)
    for source in (HERE / "tests").glob("*.rs"):
        shutil.copyfile(source, dest / "tests" / source.name)
    for name in ("lean_amm_v2.rs", "extended.rs"):
        shutil.copy(HERE / "program" / name, program / "src/instructions/venues")
    for name in ("your_venue_route.rs", "extended_route.rs"):
        shutil.copy(HERE / "program" / name, program / "tests")
    for name in ("Cargo.toml", "Cargo.lock", "src/lib.rs"):
        target = dest / "test-hook" / name
        target.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(HERE / "test-hook" / name, target)
    shutil.copyfile(HERE / "locks/Cargo.lock", dest / "Cargo.lock")
    shutil.copyfile(HERE / "locks/program.lock", dest / "program-template/Cargo.lock")
    (dest / "tests/fixtures").mkdir(exist_ok=True)
    for source in FIXTURES.glob("*.json"):
        shutil.copy(source, dest / "tests/fixtures")
    for folder in ["programs", "program-template/program-dumps"]:
        (dest / folder).mkdir(exist_ok=True)
        shutil.copyfile(FIXTURES / "lean_amm_v2.so", dest / folder / (PROGRAM + ".so"))
    print(f"Prepared Lean AMM v2 on Titan {BASE} at {dest}")


if __name__ == "__main__":
    main()
