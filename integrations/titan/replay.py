#!/usr/bin/env python3
"""Run Titan's original venue checks with one immutable mainnet snapshot at a time."""
import argparse
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
from threading import Thread

FIXTURES = Path(__file__).resolve().parents[1] / "jupiter/tests/fixtures"
PROGRAM = "E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs"
DIGEST = "487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640"


@contextmanager
def rpc(snapshot):
    # The unmodified suite instantiates RpcClient. Only these two read methods
    # are needed. In particular, there is no forwarding or transaction submission.
    accounts = {
        a["address"]: dict(owner=a["owner"], lamports=a["lamports"],
                           data=[a["data"], "base64"], executable=False, rentEpoch=0)
        for a in snapshot["accounts"]
    }

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 65536:
                self.send_error(400)
                return
            req = json.loads(self.rfile.read(length))
            if req["method"] == "getAccountInfo":
                value = accounts.get(req["params"][0])
            elif req["method"] == "getMultipleAccounts":
                value = [accounts.get(k) for k in req["params"][0]]
            else:
                self.send_error(405)
                return
            result = dict(context=dict(slot=snapshot["slot"]), value=value)
            body = json.dumps(dict(jsonrpc="2.0", id=req["id"], result=result)).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            worker.join()


def check(root, args, env):
    if "--manifest-path" in args:
        # Compile the VM host without the template's on-chain fat LTO. This
        # does not affect the release SBF program or off-chain quote timings.
        env = dict(env, CARGO_PROFILE_RELEASE_LTO="false", CARGO_PROFILE_RELEASE_OPT_LEVEL="0",
                   CARGO_PROFILE_RELEASE_CODEGEN_UNITS="16",
                   CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_OPT_LEVEL="0",
                   CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_CODEGEN_UNITS="16")
        if "CARGO_TARGET_DIR" in env:
            env["CARGO_TARGET_DIR"] = str(Path(env["CARGO_TARGET_DIR"]) / "titan-host")
    print("+ cargo test --locked", *args, flush=True)
    run = subprocess.run(["cargo", "test", "--locked", *args, "--", "--nocapture"],
                         cwd=root, env=env, text=True, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT)
    # The structural scorecard's generic SKIPPED banner refers to Raydium
    # dumps. Actual venue prerequisite skips begin with "SKIP <test name>".
    report = run.stdout
    if (run.returncode or "SKIP " in report or
            not re.search(r"test result: ok\. [1-9]\d* passed", report)):
        print(report)
        raise SystemExit("A required Titan test failed, was skipped or did not run.")
    if "scorecard" in args and not re.search(r"Your venue\s+4/4 layers wired", report):
        raise SystemExit("Incomplete Titan scorecard")
    if "your_venue_route" in args:
        legs = re.findall(r"quote=(\d+) sim=(\d+)", report)
        if len(legs) != 20 or any(q != sim for q, sim in legs):
            print(report)
            raise SystemExit("Expected 20 matching route executions per pool")
        print("20 matching Titan route simulations")
    for line in report.splitlines():
        if any(tag in line for tag in ("test result:", "layers wired", "average quote time:")):
            print(line)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=Path, help="assembled Titan template")
    opts = parser.parse_args()
    root = opts.workspace.resolve()
    binary = (FIXTURES / "lean_amm_v2.so").read_bytes()
    if len(binary) != 44616 or hashlib.sha256(binary).hexdigest() != DIGEST:
        raise SystemExit("AMM executable mismatch")
    for folder in ["programs", "program-template/program-dumps"]:
        dest = root / folder / (PROGRAM + ".so")
        if dest.read_bytes() != binary:
            raise SystemExit(f"Unexpected executable at {dest}")
    router = root / "program-template/target/deploy/titan_v3_venue_template.so"
    if not router.is_file():
        raise SystemExit("Build the template SBF program first.")
    hook = router.with_name("lean_test_hook.so")
    if not hook.is_file() or hook.stat().st_mtime < (root / "test-hook/src/lib.rs").stat().st_mtime:
        raise SystemExit("Build the local transfer-hook fixture first.")
    env = dict(os.environ, SCORECARD_SECTION="venue", RUST_TEST_THREADS="1",
               RUST_LOG="your_venue=info,your_venue_route=info", NO_PROXY="127.0.0.1")
    env.pop("SOLANA_RPC_URL", None)
    env.setdefault("CARGO_BUILD_JOBS", "2")
    program = ["--manifest-path", "program-template/Cargo.toml", "--release"]
    check(root, ["--release", "--lib", "--test", "scorecard", "--test", "lean_state",
                 "--test", "your_venue_creation"], env)
    check(root, program + ["--lib", "--test", "venue_parity"], env)
    check(root, program + ["--test", "extended_route"], env)
    files = sorted(FIXTURES.glob("*.json"))
    if len(files) != 4:
        raise SystemExit("Expected four snapshots")
    for file in files:
        snapshot = json.loads(file.read_text())
        if (snapshot["programId"] != PROGRAM or snapshot["executableSha256"] != DIGEST
                or snapshot["accounts"][0]["address"] != file.stem):
            raise SystemExit(f"Invalid pool fixture {file.name}")
        print(f"Pool {file.stem} / slot {snapshot['slot']}", flush=True)
        with rpc(snapshot) as url:
            current = dict(env, SOLANA_RPC_URL=url, LEAN_TEST_POOL=file.stem)
            check(root, ["--release", "--test", "your_venue"], current)
            check(root, ["--config", "profile.release-debug.opt-level=0",
                         "--profile", "release-debug", "--test", "your_venue",
                         "construction"], current)
            check(root, program + ["--test", "your_venue_route"], current)


if __name__ == "__main__":
    main()
