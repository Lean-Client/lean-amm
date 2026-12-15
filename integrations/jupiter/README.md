# Lean AMM v2 for Jupiter

[Routing specification](https://leanclient.app/docs#amm-routing) · [Jupiter integration notes](https://leanclient.app/docs#jupiter-amm) · [Release and proof scope](https://leanclient.app/amm-v2)

This is a candidate adapter for Jupiter review. The upstream integration team controls the production swap variant, execution path and market admission. The tests exercise the native AMM program locally.

| Item | Value |
| --- | --- |
| Label | Lean AMM v2 |
| Network | Solana mainnet-beta |
| Program ID | `E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs` |
| Deployment | Slot 480486410, upgradeable |
| Executable | 44,616 bytes, SHA-256 `487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640` |
| Market identity | One 1,024-byte `LEANAMM2` account per pool |
| Interface | [jupiter-amm-interface 0.7.0](https://github.com/jup-ag/jupiter-amm-interface/tree/70f56e0495b7c818e4c38e37b2007656892ca2a1/interface) |
| Test kit | [jupiter-amm-test-kit 0.1.0](https://github.com/jup-ag/jupiter-amm-interface/tree/70f56e0495b7c818e4c38e37b2007656892ca2a1/test-kit), RPC feature disabled |
| License | [Apache-2.0](../../LICENSE) |

## Reproduce the tests

From the repository root, with Rust 1.97 and Cargo, run

```sh
cargo test --locked -j 1 --manifest-path integrations/jupiter/Cargo.toml -- --nocapture --test-threads=1
```

Use the committed lockfile. The first build fetches the pinned source and Rust dependencies. Add `--offline` once those are cached. The [upstream kit's dependency notes](https://github.com/jup-ag/jupiter-amm-interface/tree/70f56e0495b7c818e4c38e37b2007656892ca2a1/test-kit#dependency-notes) explain why the Solana sysvar versions matter. No RPC endpoint, wallet or deployment is needed.

The fixture [lean_amm_v2.so](tests/fixtures/lean_amm_v2.so) is the Solana sBPF executable for this release. Its hash is checked before the kit loads it in LiteSVM. To reproduce the binary, use the [mainnet source replay](https://leanclient.app/amm-v2) and compare `build/lean_amm_v2.so`. The program is upgradeable. Verify the cluster, loader, authority, executable length, unused zero padding and hash before admitting live markets. Monitor ProgramData and stop routing on a change.

## Implemented behavior

- [Adapter](src/lib.rs) implements `Amm` and `SingleProgramAmm` for `LeanAmmV2`. Use the same Cargo source and revision for the trait in a consumer. Cargo treats a registry and a git source as different crates.
- [Account checks](src/state.rs) bind the stored PDA bump, mints, vaults, decimals, token programs, liquidity and fee liabilities. Use the pool address as the market key. Retain distinct markets for the same pair.
- Feed the pool, two mints and two vaults through `get_accounts_to_update` and `update`. Provide the corresponding Clock through `AmmContext.clock_ref`. Use one coherent snapshot, enforce freshness upstream and refresh on changes. Until an update succeeds, and after any failed update, the adapter refuses quotes. The implementation makes no network calls.
- [Math](src/math.rs) handles ExactIn in either direction, real and virtual reserves, output or B-only fees, compounding, both schedule types, time or slot activation, and dynamic rates. The quote includes net destination credit, input debit and total pool fee in its actual mint. The protocol share is included. `fee_pct` is the nominal decimal fraction before integer rounding. ExactOut is unsupported.
- Classic SPL Token and Token-2022 accounts with ordinary transfers are eligible. Supported extensions are MetadataPointer and TokenMetadata for mints and ImmutableOwner for accounts. Transfer fees, hooks, permanent delegates and other extensions are excluded. A mint or freeze authority can still exist. Apply your own asset policy.
- Supply funded token accounts and the actual source transfer authority. Both token-program positions are required in the 11 native metas. The adapter does no ATA creation, SOL wrapping or cleanup. A one-sided pool can quote in just one direction at a given state. Avoid reusing the same underlying liquidity in independent legs.
- Following the [kit procedure](https://github.com/jup-ag/jupiter-amm-interface/tree/70f56e0495b7c818e4c38e37b2007656892ca2a1/test-kit), `Swap::Placeholder` carries one direction byte. The test encoder uses a one-unit minimum only inside the isolated harness, which separately checks exact output. Never use that encoder to send trades. Coordinate the production variant and CPI encoding with Jupiter and enforce the approved net minimum. `swap_data` takes the amount and a positive caller-supplied floor.

## Test evidence

[Tests](tests/routing.rs) rebuild the kit's `PoolSnapshot` from the six raw accounts in each [JSON fixture](tests/fixtures). Each trade starts from a fresh snapshot. The fixtures contain public account records, published amounts and expected credits. They do not contain live prices or wallet material.

| Pool | Finalized slot | Native parity trades |
| --- | ---: | ---: |
| `5CANgpGV7RjsK9SfdyLBJWL8SGpHSt4GBd1DW15xFxof` | 481609903 | 4 |
| `8fjnvoBMBbhbn2p2mgGiDCFA3XqP9Nc7ESKTEQ6Jb3RX` | 481609903 | 5 |
| `Bb87uJ7Tr9ZnPwzgRLMZasPUQsy4i8aCrZunpEgwAaNH` | 481607431 | 4 |
| `GY5PWuVtpmdqEXviX8x9zhoFxqMorU61DoGmP5eqg7bT` | 481609903 | 4 |

`official_jupiter_parity` runs 17 ExactIn trades across the four snapshots, including a dynamic pool with a Token-2022 metadata mint. `synthetic_parity` runs nine additional swaps using five locally modified states for schedules, fee collection, compounding and one-sided liquidity. Separate assertions check direction, fee denomination, dust, unsupported pairs, stale account invalidation, bad vaults, extension rejection and minimum encoding.

These tests cover a single native instruction. For cross-program integration, also test actual authority privileges, intermediate accounts, whole-route slippage and the final transaction budget. For the deployment and onboarding process see [Jupiter’s requirements](https://developers.jup.ag/docs/swap/routing/amm/integration). Review also requires project information, traction and security evidence.
