# Titan Exchange routes on Lean

Lean can quote its own pools alongside Jupiter and Titan Exchange. This is separate from [registering Lean AMM v2 as a Titan venue](./README.md). The presence of this code does not imply production access or registration in either direction.

## What a trader sees

On the Swap page or an unpinned token page, enter an exact amount to sell. The comparison uses the expected amount of the receive token in base units, after quoted swap fees and before SOL network fees, priority fees and account rent. A tie goes to the higher minimum received, then to Lean. Opening a specific Lean v2 launch pool keeps that choice pinned.

The card names the selected provider and market. Swap details show the best output from each provider that returned a supported quote. An unavailable price impact stays unknown. A missing quote only removes that source from the comparison. An expired or changed transaction needs a fresh review. The app never signs a different route on the user's behalf.

Lean Core MCP exposes the same ranking through `quote_route`. Set `venue` to `all` or `titan`. Check the `titan` status and `expires_at_unix`. External quotes are read-only and carry no `build_args`. Only eligible Lean routes can be passed to `build_route`. The treasury buyback policy is unchanged.

## Integration boundaries

- The site forwards only the mint pair, amount and slippage to `POST /api/titan`. Both the main domain and the AMM site use the same handler. Titan Exchange receives those terms and a fixed placeholder public key. The browser never receives the Portal credential.
- The [Portal venue list](https://titan-exchange.gitbook.io/titan/developer-doc/developers-portal/reference/info-venues-providers) maps current labels to locally supported program IDs. A warm server keeps labels for one hour. Identical in-flight requests can share a result. Completed quotes are never reused for a new request.
- The [quote request](https://titan-exchange.gitbook.io/titan/developer-doc/developers-portal/reference/quote-swap) selects the Titan on-chain provider, exact input, swap program V3 and a versioned Solana v0 packet. Provider-side wallet simulation is off for the placeholder. If Titan proposes an unsupported bridge mint, the site requests one direct alternative. The site independently simulates the final wallet packet. There is no client fee or separate payer.
- The decoder supports Raydium AMM, CP and CLMM, Orca Whirlpool, Meteora DLMM and DLMM Pro. It accepts up to four checked legs, with at most one intermediate mint from WSOL, USDC or USDT. RFQ, extra signers, platform fees, slot-expiring orders, nonzero token transfer fees and active transfer hooks are excluded. Other venues need explicit account-layout support.
- Lean checks amounts and pool flows against the decoded instruction. It replaces only the payer and derived endpoint accounts, binds the reviewed integer minimum with zero additional tolerance, loads address tables from confirmed chain data and builds its own account setup, budget and SOL wrapping. Simulation checks the payer and both token balances before the wallet sees the packet. Wallet edits must pass the existing signature, program and instruction checks. Permitted changes require another simulation.
- Titan Exchange program ID is `T1TANpTeScyeqVzzgNViGDNrkQ6qHz9KrSBS4aNXvGT`. The [browser and server decoder](../../web/src/titanPacket.js) follows Titan’s [V3 CPI example](https://github.com/Titan-Pathfinder/titan-v3-cpi-example) and [integration template](https://github.com/Titan-Pathfinder/integration-template). Lean AMM proofs do not cover external programs.

## Release checks

From `web/`, run `npm run build`, `npm test`, `npm run test:v2-build` and `npm run test:ui` with the pinned v2 executable and Chromium test driver available. These tests use fixtures. They cover all three providers winning, disabled and failed providers, late responses, wallet edits and a pinned pool. They do not establish Portal interoperability.

Before public activation, confirm the [Titan API terms](https://titan.exchange/terms-and-conditions), attribution, comparison and MCP use, placeholder rebinding, and production quota with Titan. Use a staging process with private environment inputs for the authenticated check.

| Input | Purpose |
| --- | --- |
| `TITAN_API_KEY` | Portal credential, server only |
| `TITAN_ENABLED` | Must equal `true` for that process |
| `TITAN_REVIEW_ADDRESS` | Public address with the selected input token plus SOL for fees and rent |
| `TITAN_REVIEW_PAIR` | Optional, defaults to `SOL-USDC`. Use two different symbols from SOL, USDC and LEAN. Simulation inputs are 0.01 SOL, 0.5 USDC or 1,000 LEAN. |
| `MAINNET_RPC_URL` | Private HTTPS reader for the staging check |

Run `npm run test:titan-portal` from `web/`. It requires a supported quote, a successful unsigned mainnet simulation and a separate check of the resolved transaction by the site relay. It never signs or sends. Inspect the displayed provider, minimum and wallet preview in a staging browser. Confirm both token directions and a token-to-token swap. Stop if the authenticated response differs from the documented layout or a balance check fails.

Only the first two settings belong to the AMM site's runtime. A missing credential or disabled switch skips Titan in MCP, reports `enabled: false` on the quote endpoint and rejects Titan packets at the relay. Keep both releases off production until the authenticated checks pass. To roll back, disable the switch on the AMM deployment. Existing Lean and Jupiter quotes remain available.
