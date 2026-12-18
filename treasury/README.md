# Protocol revenue and reserve worker

[Dashboard](https://leanclient.app/revenue) · [Public JSON](https://leanclient.app/api/revenue)

The dashboard reads the v2 metrics index, settled Fair Launch records, current token prices, AMM vaults and finalized purchases. It displays historical token amounts at current prices. Accrued protocol fees count at execution. A collection moves them to a wallet without increasing revenue. The reader has no transaction endpoint. Test the historical checkpoint against the complete source with `TREASURY_LIVE=1 node --test test/treasuryRevenue.mjs` from the web directory.

## Collection and allocation

The worker runs separately on a timer. Before crediting SOL from a launch it checks the finalized receipt, the program, sale, accepted amount, both recipients and their actual balance changes. The Fair Launch contract already divides the fee between the treasury and the reserve. Only SOL credited to the reserve enters its budget.

Each native AMM collection creates a fresh wrapped SOL account in the same transaction as the protocol claim. Only that temporary account is closed, returning rent and SOL to the reserve. The fee owner is a read-only signer for this close. Its existing SOL and wrapped SOL accounts are never used. Half of gross SOL received, rounded up in lamports, stays earmarked for liquidity in the reserve. That allocation is enforced by this worker and shares a wallet with buyback funds. There is no automatic LP deposit. Approved non-native fees go to the fee owner's canonical token accounts and are excluded from SOL spending.

Only the reserve signs purchases. The worker accepts one direct Jupiter ExactIn path through the specified Meteora DLMM pool. It checks mint programs, accounts, amounts and the individual swap instruction, builds all other instructions locally and simulates the resulting balance changes. Buybacks are limited to 0.10 SOL per trade and 1 SOL per rolling 24 hours. It requires at least 0.02 SOL above the liquidity allocation, at most 50 bps slippage and at most 3% price impact, with a second check against the SOL and LEAN reference prices. The reserve holds the purchased LEAN. There is no sale, burn or outbound LEAN transfer in the worker.

## Recovery

Run a single instance under an exclusive process lock. The operator stores the versioned worker and its journal away from the website. Network fees and account rent are deducted from spendable revenue. A pending journal entry contains a public signature and message digest before broadcast. Each subsequent run reconciles that signature before doing new work. Never reset the journal following a timeout. If the RPC reports no signature beyond expiry or a balance mismatch occurs, check finalized transaction history and wallet deltas before continuing. A fresh initialization requires an empty buyback history.

Build and test with the repository's pinned web dependencies. The worker only accepts explicit preview, initialization or execution modes. Keep the two signer paths, private RPC configuration, journal and operator configuration outside the repository.
