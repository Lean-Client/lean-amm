# Lean AMM v2 history and live token pages

The recent activity, chart, volume, position and pool routes use one shared finalized snapshot. A refresh runs at startup and once a minute. A timer cannot overlap a refresh. Requests never start RPC work, and data older than three minutes returns 503. The server publishes pool state and history together. A history error leaves the pool view available with its own slot. Readers must treat missing history as unknown.

The server checks the pinned mainnet program and deployed bytes on each refresh. Only finalized transactions up through the verified slot are included. Legacy, v0 and v1 transactions are supported. A missing response or an undecodable swap creates a coverage gap. Do not use partial volume as a full-day total. To run without the v2 reads set the server option `AMM_HISTORY_DISABLED=1` before launch.

The response reports `programFrozen` and `upgradeAuthority`. A frozen deployment must still match the pinned executable and be read after its deployment slot. While upgrades are possible the authority must match the release record. The loader can retain unused bytes in a header after revocation, so the authority option tag determines which state applies.

## GET routes

All addresses use base58. Amounts and on-chain counters use decimal strings of raw units. Version 2 responses include the pinned program, digest, deployment and verification slots and an update time in milliseconds.

| Route | Query | Result |
| --- | --- | --- |
| `/v2/stream` | Required `pool` | Server-sent events for one known pool. Includes provisional confirmed trades as described below. |
| `/v2/activity` | None | The last 1,024 trades in the covered window and observed OpenPool times for the web feed. The start advances past gaps and clipped rows. |
| `/v2/pools` | Optional `pool`, `mint`, `after`, `limit` | Each side has real `reserve`, pricing-only `virtual`, LP `owed`, unclaimed `protocol`, `book`, vault `balance` and token program. |
| `/v2/positions` | Optional `pool`, `nft`, `after`, `limit` | Stored position, NFT mint, unlocked, permanent and vesting balances, release schedule, fee checkpoints and pending counters. |
| `/v2/trades` | Required `pool`, optional `limit` from 1 to 200 | Most recent decoded executions first, with coverage. |
| `/v2/chart` | Required `pool`, optional `since` and `interval` of 60 to 86400 seconds | Execution-price candles, default 300 seconds. No artificial trades in empty buckets. |
| `/v2/volume` | Required Unix seconds `start` and `end` | Mint totals over the half-open interval from start up to, excluding, end. |

Pool and position pages default to 50 rows, up to 100. Use `nextAfter` as the next page's `after` with the same filters. A new refresh can change later pages.

## Historical swaps for indexers

`GET /v2/metrics?start=1797465600&end=1797552000&offset=0` returns finalized Lean AMM v2 swaps for December 17, 2026 UTC. Use Unix seconds with an inclusive start and exclusive end. Follow `nextOffset` in increments of 500 with the same timestamps until it is null. A complete quiet interval has `total: 0`. HTTP 503 means the end is beyond the last verified bank or the archive is unavailable. Retry later. Invalid arguments return 400.

Each row is one v2 swap identified by its transaction signature and flattened instruction index, including calls from routers. Amounts are raw decimal strings. Count one side of a swap for volume. Use `amountIn` for gross input or `grossOut` for the pre-fee output when only that side is priceable. In units of `feeMint`, the trader pays `fee`, the protocol accrues `protocol` and LPs earn the difference. The LP portion includes any amount compounded back into the pool. Issuer transfer taxes, subsequent protocol withdrawals and Fair Launch settlement fees are separate.

Swap timestamps and interval boundaries use the finalized block production time. Dynamic fees and time-based fee schedules use the execution clock, which still holds the parent block’s timestamp until the current footer runs. The reader resolves that timestamp once per relevant slot, including across skipped slots. A missing clock or any disagreement with the pool’s dynamic state prevents publication of the interval.

The background reader verifies the program deployment, queries successful finalized transactions in execution order, checks coverage against the signature list and replays each pool from creation. It compares real and virtual reserves, liquidity, protocol fee counters and dynamic fee state with one finalized pool scan. A successful refresh appends swaps atomically and establishes the next checkpoint. A failed update keeps prior verified intervals readable. The historical reader refreshes every three minutes independently of the live stream. Requests never trigger RPC calls.

The archive requires Node 22.13 or later with built-in SQLite and a Solana RPC provider supporting `getTransactionsForAddress` including v1 transaction data. Its temporary database is rebuilt from chain at startup. Run `node --test --test-concurrency=1 test/*.mjs` from the server directory for offline coverage, replay and stream checks.

## Live display

The API uses one Solana WebSocket per process on Node 22.4 or later. A successful confirmed program notification triggers a bounded transaction read and the same swap decoder used by finalized history. The process shares those reads across all viewers. A browser receives only its selected pool over an HTTP event stream. Hidden tabs disconnect and resume with a fresh snapshot.

Each JSON `snapshot` replaces the displayed window, including after reconnection. Its `slot` is the last finalized index slot. Trades above it are provisional. A `trade` message adds confirmed rows, identified by signature and instruction index. Each finalized refresh drops provisional rows through its slot and replaces them with the canonical executions. A `status` message reports liveness every 12 seconds and on connection changes. The display falls back to periodic history when streaming fails. The quoted swap amounts and signing flow never read these events.

The process retains up to 8,192 finalized trades across overlapping windows and sends up to 1,024 rows for the selected pool. Volume uses the quote side of each execution, with the current USD conversion when available. Gaps, restarts and clipping can limit coverage. The site marks partial values with ≥ and leaves unknown values blank. These display totals can change before finalization. Historical API queries continue to use only finalized data.

## Accounting and data limits

- The index checks the finalized genesis hash, loader accounts, program data address, release authority, allocation, size, SHA-256 and trailing zeros against the candidate pins. Stale snapshots over three minutes old and failed deployment checks cause HTTP 503.
- Pool identity, mints and vaults are reread together per batch at the returned slot. Each vault must cover `reserve + owed + protocol`. The spendable token balance excludes Token-2022 withheld fees. Excess donations and virtual liquidity never enter TVL. An impaired pool or missing verified valuation returns null TVL. Authority flags describe pool creation. Read the current mints separately.
- Positions have their own scan slot. Pending counters exclude unrecorded accrual since settlement. Refresh the position, pool and wallet's NFT holding together before interpreting claims, lock expiry or ownership.
- History covers a bounded recent sample of at most 256 finalized program signatures, with at most 64 uncached transaction reads per refresh. It starts after the pinned deployment slot. `coverage.indexedFrom` and `coverage.indexedThrough` bound complete time queries. The first and last visible candle can be partial. A null lower bound means no complete interval is known. This is unsuitable for all-time totals.
- For v2 instruction 3, decode the two ordered Token Program TransferChecked calls. `in` is the gross input debit, `vaultIn` the input credit, `vaultOut` the outgoing vault debit and `out` the recipient credit. Token-2022 legs require matching pre/post balances. A routed account with one credit can have checked debits. Its net credit equals the balance change plus those debits. Multiple credits, unknown account effects, missing balances and hooks remain coverage gaps. The recent trades list exposes the unresolved count. Affected chart and volume requests return 503.
- The volume map sums gross input per mint. Input and output transfer fees have separate maps. Historical AMM fees remain null because executed transfers alone do not establish historical volatility, fee growth or the gross output before pool fees. Never substitute the current rate. Price is the executed ratio of whole B tokens to whole A tokens. Trades include the exact numerator and denominator. Candle prices use floating point for display.

## Offline checks

Run `node test/v2watch.mjs` and `node test/v2stream.mjs` in the server folder for subscription, deduplication, finalization and connection lifecycle checks.

From the server folder run `node test/v2index.mjs`. The suite uses the repository's shared public LiteSVM fixture, synthetic RPC envelopes and an in-memory policy module for the enabled case. It does not start a server or contact an upstream. The tests cover deployment mismatch, integer precision, vault deficits and excesses, fee separation, positions, transaction coverage and trade direction.
