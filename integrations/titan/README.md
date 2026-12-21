# Lean AMM v2 for Titan Argos

This is a venue adapter for [Titan's DEX integration process](https://titan-exchange.gitbook.io/titan/getting-started/titan-dex-integrations). It lets Argos discover Lean pools, price exact-input swaps and build route legs. Titan controls production registration and rollout. This package is ready for engineering review.

For the other direction, see [Titan Exchange routes on Lean](./routing.md). That integration has a separate activation switch.

**Mainnet program** [`E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs`](https://explorer.solana.com/address/E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs) · [AMM integration guide](https://leanclient.app/docs#amm-routing) · [Titan template at d37f568](https://github.com/Titan-Pathfinder/integration-template/tree/d37f568067ffc983c8bf7106ffc0054db0ca978d)

## Review the implementation

| Layer | Where to look |
| --- | --- |
| Pool discovery | [CreatePool parser](lean/creation.rs) and [two finalized transaction fixtures](tests/your_venue_creation.rs) |
| Off-chain quotes | [TradingVenue implementation](lean/mod.rs), [account validation](lean/state.rs) and [integer swap math](lean/math.rs) |
| Route construction | [Protocol mapping, route fields and enum parity tests](wiring.patch) |
| On-chain call | [Lean swap CPI](program/lean_amm_v2.rs) and [router simulation](program/your_venue_route.rs) |

## Token-2022 routes

Lean v2 supports both classic SPL Token and Token-2022. A direct swap crosses two token transfers. The Titan template also moves funds into and out of its custody accounts. Each of those four transfers can charge a separate fee and invoke a hook with different accounts.

| Feature | Handling |
| --- | --- |
| [Transfer fees](lean/fees.rs) | Apply SPL ceiling, cap and epoch rules to each actual transfer. Use the amount credited to a vault or custody account. Keep withheld fees separate from spendable balances. |
| [Transfer hooks](lean/hooks.rs) | Read the executable and its validation PDA. Resolve a canonical Execute list for each transfer. Support up to six read-only descriptors plus the program and list. Descriptors may use literal keys or hook-local PDAs with constant and prior-account seeds. |
| Permanent delegate | Expose the authority via `permanent_delegate(mint)`. [A permanent delegate can transfer or burn holder balances](https://solana.com/docs/tokens/extensions/permanent-delegate). Show that authority before a swap and apply the router's asset policy. |
| Ordinary extensions | Support MetadataPointer, TokenMetadata and ImmutableOwner. Mint and freeze authorities may also exist. |

**Hook limits.** A hook can veto a transfer. Quotes are conditional on execution. Reject unknown extensions, missing or malformed hook data, signers, writable extras, aliases with core accounts, external program derivations and seeds derived from instruction or account data. Check both mints' `transfer_hook(mint)`, monitor mutable authorities, re-resolve accounts after updates and simulate the final transaction for the actual wallet before signing. Check transaction size and compute requirements with the selected accounts.

### Choose the builder

1. For a direct Lean swap, `quote` takes the source debit and reports the net destination credit. `swap_with_minimum` takes a positive approved minimum and includes the resolved hook accounts.
2. For Titan, check `requires_custody_route()` after updating the venue. When false, the standard template `build_swap_leg` is available. When true, use [the wallet-aware builder](lean/custody.rs). The ordinary builder refuses these mints to avoid incomplete transactions.
3. Compare complete routes with `custody_quote(&request)?.wallet_out`. The request amount is the wallet debit. `leg_in` and `leg_out` are the router's debit to Lean and the net credit from Lean. No downstream code should charge these transfers again.
4. Pass `custody_route(&request, user, titan_pda)` to the route encoder with the **original** wallet input. See `template_instruction` for a full unsigned example targeting the local test router. [Extended settlement](program/extended.rs) measures actual balances, checks both the AMM and final wallet minimums and preserves pre-existing custody funds. The signed minimums default to the full quote. A worse fill fails.

The extended path supports a single full-weight swap. Use existing wallet and router ATAs and pre-wrap SOL. A withheld balance can prevent closing an ATA. Split and multi-hop extended routes, token ledgers and automatic account creation need separate production work. The native quote bounds apply to the AMM leg. For fee-bearing mints the adapter chooses one interval between fee caps with the widest range of output credits. This avoids upward jumps in marginal price within the advertised interval. An active 100% fee has no positive spot derivative and is excluded from automatic routing.

## Reproduce the checks

Start at the root of this Lean AMM repository or review archive. Use Git, Python 3.12+, Rust 1.97.1 and Solana's `cargo-build-sbf` with platform-tools v1.57. The first build fetches dependencies. No wallet, mainnet endpoint, signature or deployment is needed.

```bash
set -eu
adapter="$PWD/integrations/titan"
work=$(mktemp -d)
git -C "$work" clone https://github.com/Titan-Pathfinder/integration-template.git titan
python3 -B "$adapter/prepare.py" "$work/titan" "$work/lean"
(
  cd "$work/lean/program-template/programs/titan-v3-venue-template"
  cargo build-sbf --tools-version v1.57 --jobs 2 \
    --sbf-out-dir "$work/lean/program-template/target/deploy" -- --locked
)
(
  cd "$work/lean/test-hook"
  cargo build-sbf --tools-version v1.57 --jobs 2 \
    --sbf-out-dir "$work/lean/program-template/target/deploy" -- --locked
)
python3 -B "$adapter/replay.py" "$work/lean"
```

[prepare.py](prepare.py) exports commit `d37f568067ffc983c8bf7106ffc0054db0ca978d` from the local clone into a **new** directory, applies the registration patch, installs the venue files and copies the locked dependency sets and local hook fixture. It leaves the clone untouched. The resulting workspace has the layout Titan expects. Use the existing clone as the first argument to skip cloning again.

[replay.py](replay.py) checks the AMM executable hash and runs the template's shared tests with the [recorded accounts and executable](../jupiter/tests/fixtures/). It binds an ephemeral loopback port, answers only account reads and never forwards requests. Set `CARGO_NET_OFFLINE=true` once the dependencies are cached. The script rejects missing binaries, skipped venue tests, incomplete wiring and missing route samples. The template's generic structural scorecard checks for Raydium program dumps. The Lean simulations run separately and require each output to match.

The [test hook](test-hook/src/lib.rs) exists only for LiteSVM. It verifies the transfer context and can reject a sentinel amount. Never deploy it.

The quote benchmark uses the release profile. The allocation guard uses `release-debug` with assertions enabled. To reduce compilation cost, the runner disables optimization for the allocation check and host-side router test harness. The actual route program runs as a release SBF binary in LiteSVM.

## Test evidence

On 2026-12-16 the structural scorecard reported **4/4 layers**. Each replay crossed both directions of four mainnet snapshots. All **416 direct swaps** (two boundaries and 50 seeded amounts per direction) and **80 Titan router swaps** (10 sizes per direction) matched the predicted net credit to the atom. The shared zero-input, monotonicity, marginal-price, allocation and sub-microsecond quote checks passed. We repeated the suite with `TEST_SEED=20261216`.

| Pool | Snapshot slot | Coverage |
| --- | ---: | --- |
| [5CAN…Fxof](../jupiter/tests/fixtures/5CANgpGV7RjsK9SfdyLBJWL8SGpHSt4GBd1DW15xFxof.json) | 481609903 | Single-sided origin, virtual B and 1% fee |
| [8fjn…b3RX](../jupiter/tests/fixtures/8fjnvoBMBbhbn2p2mgGiDCFA3XqP9Nc7ESKTEQ6Jb3RX.json) | 481609903 | Wrapped SOL first, Token-2022 second, dynamic rate |
| [Bb87…AaNH](../jupiter/tests/fixtures/Bb87uJ7Tr9ZnPwzgRLMZasPUQsy4i8aCrZunpEgwAaNH.json) | 481607431 | Virtual liquidity and fees in B |
| [GY5P…g7bT](../jupiter/tests/fixtures/GY5PWuVtpmdqEXviX8x9zhoFxqMorU61DoGmP5eqg7bT.json) | 481609903 | Different reserve depth and fees in B |

[Venue tests](tests/lean_state.rs) also check 17 recorded fills and seven rejected inputs, bad account data, stale state after a failed or cancelled refresh, activation, one-sided liquidity, token restrictions, account order and minimum output. The direct pool creation examples are real. The nested Fair Launch instruction test is synthetic. Live multi-hop execution still needs validation in Titan's environment.

[Extended route tests](program/extended_route.rs) add synthetic Token-2022 state to the 5CAN snapshot and execute the real Token-2022, Lean, compiled Titan and test hook programs in LiteSVM. Ten direct swaps and ten custody routes cover both directions with a fee, a delegate, a hook, all together and combinations on both mints. The last case runs four hook callbacks. Seven negative route tests check rollback after a hook veto, failed AMM and wallet minimums, elevated account privileges, malformed counts and a partial route weight. The extension fixtures model behavior locally. No live hook issuer is endorsed or tested by those cases.

## Production checklist for Titan

1. **Verify the program.** At finalized mainnet slot `482203430`, ProgramData [`2tjHEXtdLZv9uFeTcVSp9wKaMHQr9tCp3fMfP9EJMrYi`](https://explorer.solana.com/address/2tjHEXtdLZv9uFeTcVSp9wKaMHQr9tCp3fMfP9EJMrYi) reported deployment slot `480486410`. The first 44,616 payload bytes after the 45-byte loader header matched SHA-256 `487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640`. The remaining 44,616 bytes were zero. The program is upgradeable. Recheck the loader, authority, length, padding and hash before admission. Suspend routing on change until revalidated.
2. **Backfill and subscribe.** Filter program-owned accounts on size 1024 and bytes `LEANAMM2` at offset zero (base58 `DkvLjahoKds`). Use the pool pubkey as the market identity. Preserve mint order and keep distinct pools for the same pair. Feed successful, decompiled transactions including inner instructions and resolved lookup addresses to `parse_pool_creations`. Revalidate candidates from account state.
3. **Refresh from a coherent bank.** Read the pool, both mints, both vaults and Clock together. Use the same bank for hook program and list lookups. Refresh subscriptions from `get_required_pubkeys_for_update` after discovery. Use a fresh cache as the bank advances, including changes to slot or timestamp. The adapter validates the authority PDA, vault identities and coverage of reserves plus fee liabilities. It drops its prior snapshot on failed refresh. Enforce slot freshness upstream and avoid using the same pool independently twice in one route.
4. **Use the advertised directions and bounds.** Amounts are raw integer atoms. Virtual liquidity shapes prices but cannot be paid out. A pool can have only one executable direction. ExactOut is unsupported. Zero input gives the continuous spot price for an available side. The reported marginal price is the derivative before integer rounding. When the fee comes from input and one effective input atom can buy multiple output atoms, the router range starts at a minimum of 1,000,000 effective input atoms to bound fee rounding to one part per million. Smaller native fills can still be quoted directly. The minimum is an adapter policy, independent of the on-chain program.
5. **Map the leg and enforce slippage.** Assign matching production enum variants in both crates. The ordinary `LeanAmmV2` leg carries 11 native accounts and the program ID. True means A to B. `LeanAmmV2Extended` adds four account counts in order of AMM input, AMM output, wallet deposit and wallet payout. Append the four lists in this order before the program ID. The native 20-byte instruction contains opcode 3, direction 0 or 1, little-endian debit and minimum net credit, then the two AMM hook counts. Only the first two lists reach Lean. Titan must port the extended dispatch and enforce the user's end-to-end minimum after all fees before enabling production traffic.
