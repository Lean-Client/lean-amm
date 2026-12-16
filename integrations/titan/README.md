# Lean AMM v2 for Titan Argos

This is a venue adapter for [Titan's DEX integration process](https://titan-exchange.gitbook.io/titan/getting-started/titan-dex-integrations). It lets Argos discover Lean pools, price exact-input swaps and build route legs. Titan controls production registration and rollout. This package is ready for engineering review.

**Mainnet program** [`E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs`](https://explorer.solana.com/address/E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs) · [AMM integration guide](https://leanclient.app/docs#amm-routing) · [Titan template at d37f568](https://github.com/Titan-Pathfinder/integration-template/tree/d37f568067ffc983c8bf7106ffc0054db0ca978d)

## Review the implementation

| Layer | Where to look |
| --- | --- |
| Pool discovery | [CreatePool parser](lean/creation.rs) and [two finalized transaction fixtures](tests/your_venue_creation.rs) |
| Off-chain quotes | [TradingVenue implementation](lean/mod.rs), [account validation](lean/state.rs) and [integer swap math](lean/math.rs) |
| Route construction | [Protocol mapping, route fields and enum parity tests](wiring.patch) |
| On-chain call | [Lean swap CPI](program/lean_amm_v2.rs) and [router simulation](program/your_venue_route.rs) |

The adapter targets Lean AMM **v2**. The first release accepts classic SPL Token and Token-2022 with ordinary transfers. Allowed extensions are MetadataPointer and TokenMetadata on mints and ImmutableOwner on token accounts. The loader rejects transfer fees, transfer hooks, permanent delegates and unrecognized extensions. Creators can still use those features on Lean. Those pools need separate routing support. Mint and freeze authorities may exist, so apply the router's own asset policy.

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
python3 -B "$adapter/replay.py" "$work/lean"
```

[prepare.py](prepare.py) exports commit `d37f568067ffc983c8bf7106ffc0054db0ca978d` from the local clone into a **new** directory, applies the registration patch, installs the venue files and copies both Cargo locks. It leaves the clone untouched. The resulting workspace has the layout Titan expects. Use the existing clone as the first argument to skip cloning again.

[replay.py](replay.py) checks the AMM executable hash and runs the template's shared tests with the [recorded accounts and executable](../jupiter/tests/fixtures/). It binds an ephemeral loopback port, answers only account reads and never forwards requests. Set `CARGO_NET_OFFLINE=true` once the dependencies are cached. The script rejects missing binaries, skipped venue tests, incomplete wiring and missing route samples. The template's generic structural scorecard checks for Raydium program dumps. The Lean simulations run separately and require each output to match.

The quote benchmark uses the release profile. The allocation guard uses `release-debug` with assertions enabled. To reduce compilation cost, the runner disables optimization for the allocation check and host-side router test harness. The actual route program runs as a release SBF binary in LiteSVM.

## Test evidence

On 2026-12-16 the structural scorecard reported **4/4 layers**. Each replay crossed both directions of four mainnet snapshots. All **416 direct swaps** (two boundaries and 50 seeded amounts per direction) and **80 Titan router swaps** (10 sizes per direction) matched the predicted net credit to the atom. The shared zero-input, monotonicity, marginal-price, allocation and sub-microsecond quote checks passed. We repeated the suite with `TEST_SEED=20261216`.

| Pool | Snapshot slot | Coverage |
| --- | ---: | --- |
| [5CAN…Fxof](../jupiter/tests/fixtures/5CANgpGV7RjsK9SfdyLBJWL8SGpHSt4GBd1DW15xFxof.json) | 481609903 | Single-sided origin, virtual B and 1% fee |
| [8fjn…b3RX](../jupiter/tests/fixtures/8fjnvoBMBbhbn2p2mgGiDCFA3XqP9Nc7ESKTEQ6Jb3RX.json) | 481609903 | Wrapped SOL first, Token-2022 second, dynamic rate |
| [Bb87…AaNH](../jupiter/tests/fixtures/Bb87uJ7Tr9ZnPwzgRLMZasPUQsy4i8aCrZunpEgwAaNH.json) | 481607431 | Virtual liquidity and fees in B |
| [GY5P…g7bT](../jupiter/tests/fixtures/GY5PWuVtpmdqEXviX8x9zhoFxqMorU61DoGmP5eqg7bT.json) | 481609903 | Different reserve depth and fees in B |

[Venue tests](tests/lean_state.rs) also check 17 recorded fills and seven rejected inputs, bad account data, stale state after a failed or cancelled refresh, activation, one-sided liquidity, token restrictions, account order and minimum output. The direct pool creation examples are real. The nested Fair Launch instruction test is synthetic. These are historical, isolated single-leg simulations. Live multi-hop execution still needs validation in Titan's environment.

## Production checklist for Titan

1. **Verify the program.** At finalized mainnet slot `482203430`, ProgramData [`2tjHEXtdLZv9uFeTcVSp9wKaMHQr9tCp3fMfP9EJMrYi`](https://explorer.solana.com/address/2tjHEXtdLZv9uFeTcVSp9wKaMHQr9tCp3fMfP9EJMrYi) reported deployment slot `480486410`. The first 44,616 payload bytes after the 45-byte loader header matched SHA-256 `487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640`. The remaining 44,616 bytes were zero. The program is upgradeable. Recheck the loader, authority, length, padding and hash before admission. Suspend routing on change until revalidated.
2. **Backfill and subscribe.** Filter program-owned accounts on size 1024 and bytes `LEANAMM2` at offset zero (base58 `DkvLjahoKds`). Use the pool pubkey as the market identity. Preserve mint order and keep distinct pools for the same pair. Feed successful, decompiled transactions including inner instructions and resolved lookup addresses to `parse_pool_creations`. Revalidate candidates from account state.
3. **Refresh from a coherent bank.** Read the pool, both mints, both vaults and Clock together. Use a fresh cache as the bank advances, including changes to slot or timestamp. The adapter validates the authority PDA, vault identities and coverage of reserves plus fee liabilities. It drops its prior snapshot on failed refresh. Enforce slot freshness upstream and avoid using the same pool independently twice in one route.
4. **Use the advertised directions and bounds.** Amounts are raw integer atoms. Virtual liquidity shapes prices but cannot be paid out. A pool can have only one executable direction. ExactOut is unsupported. Zero input gives the continuous spot price for an available side. The reported marginal price is the derivative before integer rounding. When the fee comes from input and one effective input atom can buy multiple output atoms, the router range starts at a minimum of 1,000,000 effective input atoms to bound fee rounding to one part per million. Smaller native fills can still be quoted directly. The minimum is an adapter policy, independent of the on-chain program.
5. **Map the leg and enforce slippage.** Assign a production enum variant in both crates. The template uses `LeanAmmV2 { zero_for_one, minimum_out }`. True means A to B. The leg carries 11 native accounts plus the program ID. Use the actual authority and its funded token accounts, with wrapping and ATA setup handled by the router. The native instruction is 20 bytes containing opcode 3, direction 0 or 1, little-endian debit and minimum net credit, then two zero hook counts. The template has no user tolerance field, so this adapter defaults to the full quoted credit. A worse fill fails. Direct callers can supply a positive approved floor through `swap_with_minimum`. Titan must enforce the user's end-to-end minimum after all legs and fees and validate multi-hop and split routes before enabling production traffic.
