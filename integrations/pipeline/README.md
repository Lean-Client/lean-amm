# Lean AMM v2 on Pipeline

Local prototype for the [Pipeline v1 strategy interface](https://github.com/MetalLegBob/pipeline/blob/dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14/docs/STRATEGY-GUIDE.md).
The strategy is written in Lean 4 and compiled to Solana sBPF v3. The test suite loads both compiled programs into LiteSVM. All pools, signers, trades and fees in this demo exist only inside the simulator.

**Keep this binary local.** Its protocol fee recipient is a test constant and its registration URL is a placeholder. No existing deployment or pool is changed by this build.

## How it works

A creator opens and funds a two-sided pool with the native Lean v2 instruction. The client then calls Pipeline's `register_existing_market` and initializes the two router fee accounts. The strategy itself must be registered once. Both direct and routed trades use the same pool, vaults, position NFT and fee books **on this build**. Accounts owned by an earlier program cannot be registered under this new program.

| Operation | Supported path |
| --- | --- |
| Create and fund | Native Lean v2 CreatePool with classic SPL tokens, positive reserves on both sides, no price adjustment or virtual liquidity, a fixed fee rate and fee collection in mint B |
| Discover | `pipeline_market_info` returns the pair, vaults, exact-input capability and mint B for router fees |
| Resolve | `pipeline_resolve_accounts` returns the output vault and the pool authority in one round |
| Quote | `pipeline_quote` checks activation, account bindings, live vaults and coverage, then uses Lean v2 swap math |
| Trade | `pipeline_swap` verifies the signing Pipeline market PDA and credits the amount transferred by the router. The strategy never pulls a second payment from the trader |
| Manage liquidity | Native Lean v2 position instructions, including LP withdrawal and fee claims |

The pool accepts an exact input. The router charges its own 25 basis points per hop on top of the pool fee. With B as output, Pipeline deducts its fee from the strategy payout. With B as input, the trader pays the router fee in addition to the strategy input. Integrator fees were zero in the fixtures.

This version omits exact-output swaps, Token-2022, dynamic fees, virtual reserves, router-created pools and launchpad graduation. Unknown instruction tags fail. A future graduation target also needs `pipeline_check_seed` and `pipeline_seed_liquidity`, with agreement on LP ownership and initial price.

## Evidence

- [Single-pool tests](lean_market.rs) compare eight native and routed swaps on cloned state. They check the price against an independent integer calculation, the entire pool record, both vault balances, LP and protocol fee claims, and a complete withdrawal. They also exercise one-unit shortfalls, unsolicited deposits, frozen vault quotes, invalid accounts, invalid signers and minimum-output rollback.
- [Two-hop test](route_test.rs) uses two pools with the SPL native mint. It checks both per-hop fees, route events, final output and the trader's prior wrapped SOL balance. Increasing the minimum by one unit rolls back all 11 tracked accounts.
- Pipeline's [official checker](https://github.com/MetalLegBob/pipeline/tree/dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14/crates/pipeline-check) tests the emitted binary. The harness requires all 13 applicable checks to pass and skips only the exact-output refund test.
- [Three source proofs](Accounting.lean) establish the precise credit condition over unbounded sums, rejection of a prior deficit under exact transfer, and conservation of obligations and surplus conditional on a successful v2 arithmetic step. The axiom list is checked. These statements do not prove the compiler, deployed bytes, router, PDA runtime, external transfers or end-to-end behavior.
- [Compiler patch](set-return-data.patch) lowers two calls for return data and canonical PDA derivation. The pure Lean PDA model uses an explicit fixture and otherwise fails. LiteSVM runs the real syscalls. [Syscall fixtures](Syscalls.lean) check the pure model.

## Offline replay

Use Lean 4.36.0, Rust 1.97.1, Python 3, Bash, patch, GNU coreutils and Git. Pre-cache the locked host dependencies for the pinned Pipeline workspace. Prepare these inputs separately.

| Input | Revision |
| --- | --- |
| Pipeline | [dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14](https://github.com/MetalLegBob/pipeline/commit/dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14) |
| lean-svm | [0b534f9df7dbb53c39579a1c89f827b26ae20e42](https://github.com/aeyakovenko/lean-svm/commit/0b534f9df7dbb53c39579a1c89f827b26ae20e42) |
| Lean v2 | Local v2 revision `5d10bef3c87aeb5670bf4b17448f725541d351f1`. Only the eleven files in [v2.sha256](v2.sha256) are used. The source bundle includes them under `v2-source`. |
| Router | Build only `programs/pipeline/Cargo.toml` at the pinned checkout with cargo-build-sbf 4.6.0, platform tools v1.58 and architecture v3. Provide the resulting `pipeline.so` to the replay. |

From this directory, set paths to the two Git checkouts and the release source. The bundle includes a copy of the Lean sources. With Cargo dependencies cached, the following command runs locally.

```bash
export PIPELINE_REPO=/path/to/pipeline
export LEAN_SVM_REPO=/path/to/lean-svm
export LEAN_V2_SOURCE="$PWD/v2-source"
export PIPELINE_SO="$PIPELINE_REPO/programs/target/deploy/pipeline.so"
./replay.sh
```

The script exports clean source trees into a fresh directory and applies the syscall patch to the copy. The last line gives the path to the evidence. Set `LEAN_RUNNER` to the path of a resource-limiting wrapper on a shared server. Fresh simulated keys change account addresses, PDA bumps and compute consumption. The two ELF hashes must remain identical.

| File | Full SHA-256 |
| --- | --- |
| `pipeline.so` | `6853954e502ea682dbce688f1cab2eb05f7b44974530558e39bb4a182c6c512d` |
| `lean_pipeline.so` | `0adbd728b7f4eabfa6e49e91bbea547cd23fa31a21a035425a696e29c39ec0ee` |

The checker trims trailing zeros before computing executable hashes. Replay checks those separately against its JSON report. The router executable hash agrees with [Pipeline's published v0.7.1 hash](https://github.com/MetalLegBob/pipeline/blob/dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14/docs/VERIFICATION.md). A future public test should verify the then-current router, prepare a devnet fee recipient, repeat the checks with that configuration, and publish accurate strategy metadata.
