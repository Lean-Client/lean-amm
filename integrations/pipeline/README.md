# Lean AMM v2 on Pipeline

Solana devnet integration for the [Pipeline v1 strategy interface](https://github.com/MetalLegBob/pipeline/blob/dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14/docs/STRATEGY-GUIDE.md).
The strategy is written in Lean 4 and compiled to Solana sBPF v3. The test suite loads both compiled programs into LiteSVM. The offline tests use simulated signers and token balances.

The [separate devnet strategy](https://explorer.solana.com/address/E8gMMeD23GP9gQgHi38uHiNVkuFkBWh5AtzdhXbLQoC1?cluster=devnet) is upgradeable. It was [deployed at slot 536897809](https://explorer.solana.com/tx/5P6nNHXN9qz1X7zN99kkGnU3yPex6nFu6FvccFPe47bpBCaF3Se2QUrypT7U3o3fQKnVo3YxysZvzPWc8rB9Q6Ub?cluster=devnet) and verified byte for byte. The fee destination matches Lean v2 on devnet. Existing Lean deployments and liquidity are unchanged. DEMO is a test token.

## Try the devnet market

[Request a live quote](https://leanclient.app/pipeline) without connecting a wallet. The [Pipeline market](https://pipeline-devnet.up.railway.app/v1/markets/BSGbTPpDnrBk4W2QdDpgmmQAHgknDzo9gXA5ppUAYK6r) points to the same [Lean pool](https://explorer.solana.com/address/FchHhMXdYpYabCi7STzQy8SdGXZjQVezbWpJAEmU1tZn?cluster=devnet) used by direct swaps. The 1,000 DEMO supply was minted with six decimals and the mint authority was revoked. The original funding and three finalized swaps are below. The table shows trader amounts including router fees and excludes Solana network fees.

| Transaction | Devnet slot | Result |
| --- | --- | --- |
| [Pool created](https://explorer.solana.com/tx/5yXLsjvzvq5obj9PZwLrW6T8FKyBDC4XvupXpmsbvJBgFptMBbVnmZfVvSzpeXMA79zVUJytBRjGoPPi1YDMyJe3?cluster=devnet) | 536898658 | 1,000 DEMO + 0.05 wSOL |
| [Listed on Pipeline](https://explorer.solana.com/tx/2Tbh5Dd5mqee9MDgobFkvegj24gWxSLmcvV42dhu7xz6s1kmmgfpFRfaMzxkLYU43dV3UGejEQvTfHujZVdoEaqT?cluster=devnet) | 536898665 | Both fee accounts initialized |
| [Direct swap](https://explorer.solana.com/tx/5wy8zBMjCManujbBLia5E5Co1LoQEizPnp3sMJTcEQFf9gMP4vaY8Xes2LoAsqUFEycZv3zG9z1K8JmGjXtPof8m?cluster=devnet) | 536898775 | 0.001 wSOL → 19.550169 DEMO |
| [Via Pipeline](https://explorer.solana.com/tx/2Wbc9h79h2hMgm4JmroxW34YDyVa3Ke7EzdFYp1wQsQoHmrYt9jZJDZ728aQX5Ykgg6GzRbZTYApGUPbyvtRyXQv?cluster=devnet) | 536898782 | 19.550169 DEMO → 0.000991522 wSOL |
| [Via Pipeline · reverse](https://explorer.solana.com/tx/3zq3q88WsLE1Cekk4nzBGks1joEA6Co3thmmd18zaNZ5T1aUZUr64r9q766eLYcpAfD12JjkKfiSjhtGGPPkQb1y?cluster=devnet) | 536898789 | 0.00050125 wSOL → 9.87158 DEMO |

The second swap returned 991,522 lamports of wSOL after a 2,486 lamport router fee. In the reverse direction the trader spent 500,000 lamports on the pool and 1,250 on the router. [Pipeline's trade feed](https://pipeline-devnet.up.railway.app/v1/markets/BSGbTPpDnrBk4W2QdDpgmmQAHgknDzo9gXA5ppUAYK6r/trades) contains the routed swaps. The direct swap appears on Solana only.

At slot 536898847, the [hosted checker](https://pipeline-devnet.up.railway.app/v1/markets/BSGbTPpDnrBk4W2QdDpgmmQAHgknDzo9gXA5ppUAYK6r/checks) passed 13 checks and skipped the exact-output refund check. The [snapshot](../../web/src/pipeline-demo.json) records both example quotes, the checker hashes and the receipts. The deployed strategy and router are upgradeable. Check the current versions before relying on these results.

## Client

[client.mjs](client.mjs) builds unsigned instructions and computes integer quotes for the 30 basis point DEMO pair. Call `makeClient(web3)` with `@solana/web3.js` v1. Validate program hashes, pool ownership, mint and vault bindings, spend limits, activation, transfer state and fee coverage independently. Compare net receipts with a simulated transaction before signing. To run the builder tests after installing the web dependencies, use `node --test client.test.mjs` in this directory.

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
| Lean v2 | Use the [published v2 source archive](https://proofs.leanclient.app/amm-evidence/lean-amm-v2-487a7a9b77bd-d2997fd3f6e6ad27.tar.gz) and [archive checksum](../../verification/v2/README.md). Only the eleven files in [v2.sha256](v2.sha256) are used. |
| Router | Build only `programs/pipeline/Cargo.toml` at the pinned checkout with cargo-build-sbf 4.6.0, platform tools v1.58 and architecture v3. Provide the resulting `pipeline.so` to the replay. |

From this directory, set paths to the two Git checkouts and the release source. With Cargo dependencies cached, the following command runs locally.

```bash
export PIPELINE_REPO=/path/to/pipeline
export LEAN_SVM_REPO=/path/to/lean-svm
export LEAN_V2_SOURCE="/path/to/lean-amm-v2-487a7a9b77bd-d2997fd3f6e6ad27"
export PIPELINE_SO="$PIPELINE_REPO/programs/target/deploy/pipeline.so"
./replay.sh
```

The script exports clean source trees into a fresh directory and applies the syscall patch to the copy. The last line gives the path to the evidence. Set `LEAN_RUNNER` to the path of a resource-limiting wrapper on a shared server. Fresh simulated keys change account addresses, PDA bumps and compute consumption. The two ELF hashes must remain identical.

| File | Full SHA-256 |
| --- | --- |
| `pipeline.so` | `6853954e502ea682dbce688f1cab2eb05f7b44974530558e39bb4a182c6c512d` |
| `lean_pipeline.so` | `ca6bcbcb5fc73584e52bf353d371549d7c84dec3a2eaa919cd9bcd4f219ba580` |

The checker trims trailing zeros before computing executable hashes. Replay checks those separately against its JSON report. The router executable hash agrees with [Pipeline's published v0.7.1 hash](https://github.com/MetalLegBob/pipeline/blob/dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14/docs/VERIFICATION.md).
