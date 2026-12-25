//! Runs from Pipeline's pipeline-tests/tests directory against its own router,
//! client, quoter and checker. All signers are generated in this process.
mod common;
include!("lean/route_test.rs");

use common::{exact_in, set_upgrade_authority, swap_events, Env, LISTING_FEE};
use pipeline_check::{check_market, CheckOptions, Status};
use pipeline_client::{self as client, pda, AccountMeta, FeeSide, Instruction, Pubkey, TradeMode};
use pipeline_quoter::{MarketView, QuoteRequest, Quoter};
use pipeline_strategy_interface as psi;
use solana_keypair::Keypair;
use solana_signer::Signer;

const LEAN: Pubkey = Pubkey::new_from_array([77; 32]); // Local test program only.
const TOKEN: Pubkey = client::TOKEN_PROGRAM_ID;
const SEED: [u64; 2] = [1_000_000_000, 4_000_000_000];

fn ro(key: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(key, false)
}
fn writable(key: Pubkey) -> AccountMeta {
    AccountMeta::new(key, false)
}
fn signer(key: Pubkey) -> AccountMeta {
    AccountMeta::new(key, true)
}
fn word(bytes: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes(bytes[offset..offset + 8].try_into().unwrap())
}

fn setup() -> Env {
    let mut env = Env::new();
    let path =
        std::env::var("LEAN_PIPELINE_SO").expect("set LEAN_PIPELINE_SO to the Lean strategy");
    env.svm
        .add_program_from_file(LEAN, path)
        .expect("load Lean");
    let owner = env.funded_keypair();
    let key = owner.pubkey();
    set_upgrade_authority(&mut env.svm, &LEAN, Some(&key));
    let register = client::register_strategy(
        &key,
        &key,
        &LEAN,
        &env.listing_fee_recipient,
        "https://example.invalid/lean.json",
        LISTING_FEE,
    );
    let before = env.lamports(&env.listing_fee_recipient);
    env.send_paid_by(&owner, &[register], &[])
        .expect("register_strategy");
    assert_eq!(
        env.lamports(&env.listing_fee_recipient) - before,
        LISTING_FEE
    );
    env
}

struct Pool {
    state: Pubkey,
    auth: Pubkey,
    position: Pubkey,
    nft_account: Pubkey,
    mints: [Pubkey; 2],
    vaults: [Pubkey; 2],
    lp: Keypair,
    deposits: [Pubkey; 2],
}

impl Pool {
    /// Fund a regular v2 pool first. All account creation, including the
    /// position NFT, goes through the system, ATA and SPL Token programs.
    fn create(env: &mut Env, mode: u8, programs: [Pubkey; 2]) -> Result<Self, String> {
        Self::create_with_quote(env, mode, programs, None)
    }

    fn create_with_quote(
        env: &mut Env,
        mode: u8,
        programs: [Pubkey; 2],
        quote: Option<Pubkey>,
    ) -> Result<Self, String> {
        let lp = env.funded_keypair();
        let payer = lp.pubkey();
        let pool = Keypair::new();
        let state = pool.pubkey();
        let position = Keypair::new();
        let (auth, bump) = Pubkey::find_program_address(&[b"auth", state.as_ref()], &LEAN);
        let mints = [
            env.create_mint(&programs[0], 6, None, None),
            quote.unwrap_or_else(|| env.create_mint(&programs[1], 9, None, None)),
        ];
        let vaults = [0, 1].map(|i| env.create_ata(&auth, &mints[i], &programs[i]));
        let deposits = [0, 1].map(|i| env.create_ata(&payer, &mints[i], &programs[i]));
        for i in 0..2 {
            env.mint_to(&mints[i], &programs[i], &deposits[i], SEED[i] * 2);
        }

        let create_account = |address, size, owner| {
            solana_system_interface::instruction::create_account(
                &payer,
                &address,
                env.svm.minimum_balance_for_rent_exemption(size),
                size as u64,
                &owner,
            )
        };
        let nft = Keypair::new();
        let init_nft = [
            create_account(nft.pubkey(), 82, TOKEN),
            spl_token_interface::instruction::initialize_mint2(
                &TOKEN,
                &nft.pubkey(),
                &auth,
                None,
                0,
            )
            .unwrap(),
        ];
        let create_pool = create_account(state, 1024, LEAN);
        let create_position = create_account(position.pubkey(), 320, LEAN);
        env.send_paid_by(&lp, &init_nft, &[&nft])
            .expect("create NFT mint");
        let nft_account = env.create_ata(&payer, &nft.pubkey(), &TOKEN);

        // Native CreatePool, fixed 30 bps, no virtual reserves or extensions.
        let mut data = vec![0; 96];
        data[1] = bump;
        data[3] = mode;
        data[8..16].copy_from_slice(&3_000_000u64.to_le_bytes());
        data[64..72].copy_from_slice(&SEED[0].to_le_bytes());
        data[72..80].copy_from_slice(&SEED[1].to_le_bytes());
        let open = Instruction {
            program_id: LEAN,
            accounts: vec![
                signer(payer),
                signer(state),
                ro(auth),
                ro(mints[0]),
                ro(mints[1]),
                writable(vaults[0]),
                writable(vaults[1]),
                signer(position.pubkey()),
                writable(nft.pubkey()),
                writable(nft_account),
                writable(deposits[0]),
                writable(deposits[1]),
                ro(TOKEN),
                ro(programs[0]),
                ro(programs[1]),
            ],
            data,
        };
        env.send_paid_by(
            &lp,
            &[create_pool, create_position, open],
            &[&pool, &position],
        )
        .map_err(|failure| format!("{:?}\n{}", failure.err, failure.meta.logs.join("\n")))?;
        assert_eq!(env.token_balance(&nft_account), 1);
        assert_eq!(vaults.map(|v| env.token_balance(&v)), SEED);
        assert_eq!(
            word(&env.account_data(&position.pubkey()), 72),
            2_000_000_000
        );
        Ok(Self {
            state,
            auth,
            position: position.pubkey(),
            nft_account,
            mints,
            vaults,
            lp,
            deposits,
        })
    }

    fn market(&self) -> Pubkey {
        pda::market(&LEAN, &self.state)
    }

    fn register(env: &mut Env) -> Self {
        Self::register_with_quote(env, None)
    }

    fn register_with_quote(env: &mut Env, quote: Option<Pubkey>) -> Self {
        let pool = Self::create_with_quote(env, 1, [TOKEN; 2], quote).expect("Lean CreatePool");
        let payer = env.admin.pubkey();
        let register = client::register_existing_market(&payer, &LEAN, &pool.state, vec![]);
        env.send(&[register], &[])
            .expect("register_existing_market");
        let market = pool.market();
        let record = env.market(&market);
        assert_eq!(
            (record.strategy_program, record.market_state),
            (LEAN, pool.state)
        );
        assert_eq!(record.mints(), &pool.mints);
        assert_eq!(&record.vaults[..2], &pool.vaults);
        assert!(!record.supports_exact_out);
        assert_eq!(record.fee_mint(), Some(pool.mints[1]));
        let fees = pool
            .mints
            .map(|m| client::init_fee_account(&payer, &market, &m, &TOKEN));
        env.send(&fees, &[]).expect("init both fee accounts");
        pool
    }

    fn position_action(&self, env: &mut Env, tag: u8, amounts: &[u64]) {
        let mut data = vec![tag];
        data.extend(amounts.iter().flat_map(|n| n.to_le_bytes()));
        data.extend([0, 0]); // No extra token accounts.
        let ix = Instruction {
            program_id: LEAN,
            accounts: vec![
                signer(self.lp.pubkey()),
                writable(self.state),
                ro(self.auth),
                writable(self.position),
                ro(self.nft_account),
                ro(self.mints[0]),
                ro(self.mints[1]),
                writable(self.vaults[0]),
                writable(self.vaults[1]),
                writable(self.deposits[0]),
                writable(self.deposits[1]),
                ro(TOKEN),
                ro(TOKEN),
            ],
            data,
        };
        env.send_paid_by(&self.lp, &[ix], &[]).expect("LP action");
    }
}

#[test]
fn pipeline_checker() {
    let mut env = setup();
    let pool = Pool::register(&mut env);
    let report = check_market(&env.svm, pool.market(), &CheckOptions::default());
    println!("{}", report.to_text());
    assert_eq!(report.checks.len(), 14, "pinned checker changed");
    assert_eq!(report.summary.pass, 13);
    if let Some(path) = std::env::var_os("LEAN_PIPELINE_REPORT") {
        std::fs::write(path, report.to_json()).expect("save checker evidence");
    }
    for check in &report.checks {
        let expected = if check.id == "exact_out_refund" {
            Status::Skip
        } else {
            Status::Pass
        };
        assert_eq!(check.status, expected, "{}: {}", check.id, check.message);
    }
}

// The independent full-range formula takes Lean's fee in token B. Protocol
// fees (15 bps) are carved out of the 30 bps, with each amount rounded up.
fn model(pool_data: &[u8], input: usize, amount: u64) -> (u64, u64, u64) {
    let reserves = [word(pool_data, 176) as u128, word(pool_data, 184) as u128];
    let curve = |n: u128| n * reserves[1 - input] / (reserves[input] + n);
    let n = amount as u128;
    let b = if input == 0 { curve(n) } else { n };
    let fee = (30 * b).div_ceil(10_000);
    let protocol = (15 * b).div_ceil(10_000);
    let out = if input == 0 { b - fee } else { curve(b - fee) };
    (out as u64, (fee - protocol) as u64, protocol as u64)
}

fn trade(env: &mut Env, pool: &Pool, input: usize, amount: u64) {
    let output = 1 - input;
    let market = pool.market();
    let [mi, mo] = [pool.mints[input], pool.mints[output]];
    let [vi, vo] = [pool.vaults[input], pool.vaults[output]];
    let (trader, src) = env.trader_with(&mi, &TOKEN, amount * 2);
    let dst = env.create_ata(&trader.pubkey(), &mo, &TOKEN);
    let fee = pda::fee_account(&market, &pool.mints[1], &TOKEN);
    let before = env.account_data(&pool.state);
    let (out, lp_fee, protocol) = model(&before, input, amount);
    let router_fee = psi::fees::pipeline_fee(if input == 0 { out } else { amount });
    let kept = if input == 0 { out - router_fee } else { out };
    let spent = if input == 0 {
        amount
    } else {
        amount + router_fee
    };

    let view = MarketView::from_market(market, &env.market(&market), vec![TOKEN; 2]).unwrap();
    let mut quoter = Quoter::new();
    quoter
        .load_program_from_program_data(LEAN, &env.account_data(&pda::program_data(&LEAN)))
        .unwrap();
    let clock: solana_clock::Clock = env.svm.get_sysvar();
    quoter.set_clock(clock.slot, clock.epoch, clock.unix_timestamp);
    for key in [market, pool.state, mi, mo, vi, vo] {
        quoter
            .set_account(key, env.svm.get_account(&key).unwrap())
            .unwrap();
    }
    let request = QuoteRequest {
        input_mint: mi,
        output_mint: mo,
        mode: TradeMode::ExactIn,
        amount,
        trader: None,
        integrator_fee_bps: 0,
        integrator_side: FeeSide::Input,
        extra: vec![],
    };
    let resolved = quoter
        .resolve_accounts(&view, &request, |_, _| {})
        .expect("resolve");
    assert_eq!(resolved, vec![writable(vo), ro(pool.auth)]);
    let raw_request = psi::TradeRequest {
        input_index: input as u8,
        output_index: output as u8,
        mode: TradeMode::ExactIn,
        amount,
        trader: None,
        extra: vec![],
    };
    let (raw, quote_cu) = quoter
        .quote_strategy(&view, &raw_request, &resolved)
        .expect("raw quote");
    assert_eq!((raw.amount_in, raw.amount_out), (amount, out));
    quoter
        .quote_strategy(&view, &raw_request, &[writable(vi), ro(pool.auth)])
        .expect_err("a substituted output vault must not be quoted");
    let exact_out = psi::TradeRequest {
        mode: TradeMode::ExactOut,
        ..raw_request
    };
    quoter
        .quote_strategy(&view, &exact_out, &resolved)
        .expect_err("exact-out unavailable");
    let quote = quoter.quote(&view, &request, &resolved).expect("quote");
    assert_eq!(
        (quote.total_spend, quote.amount_out, quote.pipeline_fee),
        (spent, kept, router_fee)
    );

    // Execute the native swap on a fork of exactly the state the router sees.
    let snapshot = env.svm.clone();
    let direct = Instruction {
        program_id: LEAN,
        accounts: vec![
            signer(trader.pubkey()),
            writable(pool.state),
            ro(pool.auth),
            ro(mi),
            ro(mo),
            writable(vi),
            writable(vo),
            writable(src),
            writable(dst),
            ro(TOKEN),
            ro(TOKEN),
        ],
        data: [
            vec![3, input as u8],
            amount.to_le_bytes().to_vec(),
            out.to_le_bytes().to_vec(),
            vec![0, 0],
        ]
        .concat(),
    };
    let native = env
        .send_paid_by(&trader, &[direct], &[])
        .expect("direct Lean swap");
    assert_eq!(env.token_balance(&dst), out);
    let direct_pool = env.account_data(&pool.state);
    let direct_vaults = pool.vaults.map(|key| env.token_balance(&key));
    env.svm = snapshot;

    let accounts = client::SwapAccounts {
        trader: trader.pubkey(),
        strategy_program: LEAN,
        market_state: pool.state,
        trader_input: src,
        trader_output: dst,
        input_vault: vi,
        input_mint: mi,
        output_mint: mo,
        input_token_program: TOKEN,
        output_token_program: TOKEN,
        integrator_fee_account: None,
        strategy_accounts: resolved,
        input_hook_accounts: vec![],
    };
    let route =
        |min| client::swap_with_fee_side(&accounts, &exact_in(amount, min), view.fee_side(&mo));
    let balances = |env: &Env| [src, dst, vi, vo, fee].map(|key| env.token_balance(&key));
    let initial = balances(env);
    let mut extra = exact_in(amount, kept);
    extra.extra.push(1);
    let mut substituted = accounts.clone();
    substituted.strategy_accounts[0] = writable(pool.deposits[output]);
    for (label, ix) in [
        ("minimum above net quote", route(kept + 1)),
        (
            "nonempty extra",
            client::swap_with_fee_side(&accounts, &extra, view.fee_side(&mo)),
        ),
        (
            "substituted vault",
            client::swap_with_fee_side(&substituted, &exact_in(amount, kept), view.fee_side(&mo)),
        ),
    ] {
        env.send_paid_by(&trader, &[ix], &[]).expect_err(label);
        assert_eq!(balances(env), initial);
        assert_eq!(env.account_data(&pool.state), before);
    }

    // In a deliberately impaired VM fixture B still covers the reserves, but
    // is one unit short of the LP and protocol liabilities taken together.
    // Reject trading against that shortage on either side of the pair.
    let liabilities = word(&before, 264) + word(&before, 280);
    if liabilities > 0 {
        let vault_b = pool.vaults[1];
        let funded = env.svm.get_account(&vault_b).unwrap();
        let mut impaired = funded.clone();
        let short = word(&before, 184) + liabilities - 1;
        impaired.data[64..72].copy_from_slice(&short.to_le_bytes());
        quoter.set_account(vault_b, impaired.clone()).unwrap();
        quoter
            .quote(&view, &request, &accounts.strategy_accounts)
            .expect_err("a shortfall must also prevent a quote");
        let mut frozen = funded.clone();
        frozen.data[108] = 2;
        quoter.set_account(vault_b, frozen).unwrap();
        quoter
            .quote(&view, &request, &accounts.strategy_accounts)
            .expect_err("a frozen vault cannot currently settle");
        quoter.set_account(vault_b, funded.clone()).unwrap();
        assert_eq!(
            quoter
                .quote(&view, &request, &accounts.strategy_accounts)
                .unwrap()
                .amount_out,
            kept
        );
        env.svm.set_account(vault_b, impaired).unwrap();
        let failure = env
            .send_paid_by(&trader, &[route(kept)], &[])
            .expect_err("impaired B");
        let logs = failure.meta.logs.join("\n");
        assert!(
            logs.contains(&format!("Program {LEAN} failed: custom program error: 0x6")),
            "{logs}"
        );
        assert_eq!(env.token_balance(&vault_b), short);
        env.svm.set_account(vault_b, funded).unwrap();
        assert_eq!(balances(env), initial);
        assert_eq!(env.account_data(&pool.state), before);
    }
    let meta = env
        .send_paid_by(&trader, &[route(kept)], &[])
        .expect("routed swap");
    let events = swap_events(&meta);
    assert_eq!(events.len(), 1);
    let event = &events[0];
    assert_eq!((event.market, event.fee_mint), (market, pool.mints[1]));
    assert_eq!(
        (event.net_sent, event.received, event.kept()),
        (amount, out, kept)
    );
    assert_eq!(event.pipeline_fee, router_fee);
    assert_eq!(
        balances(env),
        [
            initial[0] - spent,
            kept,
            initial[2] + amount,
            initial[3] - out,
            initial[4] + router_fee
        ]
    );
    let after = env.account_data(&pool.state);
    assert_eq!(after, direct_pool);
    assert_eq!(
        pool.vaults.map(|key| env.token_balance(&key)),
        direct_vaults
    );
    assert_eq!(word(&after, 264) - word(&before, 264), lp_fee);
    assert_eq!(word(&after, 280) - word(&before, 280), protocol);
    println!("Mint {input} to {output}, strategy quote {} in / {} out, spent {spent}, kept {kept}, Pipeline fee {router_fee}, LP {lp_fee}, protocol {protocol}, quote {quote_cu} CU, native {} CU, routed {} CU",
        raw.amount_in, raw.amount_out, native.compute_units_consumed, meta.compute_units_consumed);
}

#[test]
fn native_lp_and_routed_trades_share_the_same_books() {
    let mut env = setup();
    let pool = Pool::register(&mut env);
    let balances = |env: &Env| pool.deposits.map(|key| env.token_balance(&key));
    let liquidity = |env: &Env| word(&env.account_data(&pool.position), 72);
    let original = balances(&env);
    pool.position_action(&mut env, 1, &[100_000_000, 400_000_000, 200_000_000]);
    assert_eq!(liquidity(&env), 2_200_000_000);
    assert_eq!(
        balances(&env),
        [original[0] - 100_000_000, original[1] - 400_000_000]
    );
    pool.position_action(&mut env, 2, &[200_000_000, 100_000_000, 400_000_000]);
    assert_eq!(liquidity(&env), 2_000_000_000);
    assert_eq!(balances(&env), original);

    // Surplus in either vault must never get priced as part of a later trade.
    let donations = [32_123_456, 17];
    for (i, donation) in donations.into_iter().enumerate() {
        env.mint_to(&pool.mints[i], &TOKEN, &pool.vaults[i], donation);
        trade(&mut env, &pool, i, 10_000_003);
    }
    for amount in [997, 37_000_003, 1_000_000] {
        for input in 0..2 {
            trade(&mut env, &pool, input, amount);
        }
    }

    let before = env.account_data(&pool.state);
    pool.position_action(&mut env, 4, &[]);
    let claimed = balances(&env)[1] - original[1];
    assert!(claimed > 0);
    assert_eq!(balances(&env)[0], original[0]);
    let after = env.account_data(&pool.state);
    assert_eq!(word(&before, 264) - word(&after, 264), claimed);
    assert_eq!(word(&after, 280), word(&before, 280));

    // ClaimProtocol may only pay the devnet recipient pinned by this Lean build.
    let protocol_owner = client::pubkey!("GS9oLBwqu8FQg6Jcq3EVHYUfXRspguijXy2m8bpYPHq8");
    let recipient = env.create_ata(&protocol_owner, &pool.mints[1], &TOKEN);
    let claim = |dest| Instruction {
        program_id: LEAN,
        accounts: vec![
            writable(pool.state),
            ro(pool.auth),
            ro(pool.mints[1]),
            writable(pool.vaults[1]),
            writable(dest),
            ro(TOKEN),
        ],
        data: vec![6, 1, 0],
    };
    env.send(&[claim(pool.deposits[1])], &[])
        .expect_err("incorrect fee recipient");
    assert_eq!(env.account_data(&pool.state), after);
    env.send(&[claim(recipient)], &[]).expect("ClaimProtocol");
    assert_eq!(env.token_balance(&recipient), word(&after, 280));
    let after = env.account_data(&pool.state);
    assert_eq!(word(&after, 280), 0);
    for (i, donation) in donations.into_iter().enumerate() {
        let books = [176, 256, 272].map(|offset| word(&after, offset + 8 * i));
        assert_eq!(
            env.token_balance(&pool.vaults[i]),
            books.iter().sum::<u64>() + donation
        );
    }
    // A complete exit returns every reserve unit to the last unlocked LP.
    // Previously donated surplus and any LP rounding dust stay in their vaults.
    let reserves = [word(&after, 176), word(&after, 184)];
    let capital = balances(&env);
    let shares = liquidity(&env);
    pool.position_action(&mut env, 2, &[shares, reserves[0], reserves[1]]);
    assert_eq!(liquidity(&env), 0);
    let empty = env.account_data(&pool.state);
    assert_eq!(word(&empty, 208), 0);
    for i in 0..2 {
        assert_eq!(word(&empty, 176 + 8 * i), 0);
        assert_eq!(balances(&env)[i] - capital[i], reserves[i]);
        assert_eq!(
            env.token_balance(&pool.vaults[i]),
            donations[i] + word(&empty, 256 + 8 * i)
        );
    }
}

#[test]
fn registration_requires_an_eligible_lean_pool() {
    let mut env = setup();
    for (mode, programs) in [
        (0, [TOKEN; 2]),
        (1, [client::TOKEN_2022_PROGRAM_ID, TOKEN]),
        (1, [TOKEN, client::TOKEN_2022_PROGRAM_ID]),
    ] {
        let error = Pool::create(&mut env, mode, programs)
            .err()
            .expect("unsupported pool must fail at creation");
        assert!(error.contains(&format!("Program {LEAN} failed")), "{error}");
    }
    let pool = Pool::create(&mut env, 1, [TOKEN; 2]).expect("Lean CreatePool");
    let ix = client::register_existing_market(&env.admin.pubkey(), &LEAN, &pool.position, vec![]);
    env.send(&[ix], &[])
        .expect_err("cannot register a position as a pool");
    assert!(env
        .svm
        .get_account(&pda::market(&LEAN, &pool.position))
        .is_none());
}

#[test]
fn only_the_router_market_may_sign_pipeline_swap() {
    let mut env = setup();
    let pool = Pool::register(&mut env);
    let amount = 123_456;
    let (trader, src) = env.trader_with(&pool.mints[0], &TOKEN, amount);
    let dst = env.create_ata(&trader.pubkey(), &pool.mints[1], &TOKEN);
    // Ensure the vault already has enough excess to cover the claimed input.
    env.mint_to(&pool.mints[0], &TOKEN, &pool.vaults[0], amount);
    let request = psi::SwapRequest {
        trade: psi::TradeRequest {
            mode: TradeMode::ExactIn,
            input_index: 0,
            output_index: 1,
            amount,
            trader: Some(trader.pubkey().to_bytes()),
            extra: vec![],
        },
        amount_sent: amount,
        min_amount_out: 1,
    };
    let before = env.account_data(&pool.state);
    let vaults = pool.vaults.map(|key| env.token_balance(&key));
    let unrelated = env.funded_keypair();
    for (market, signers) in [
        (ro(pool.market()), vec![]),
        (
            AccountMeta::new_readonly(unrelated.pubkey(), true),
            vec![&unrelated],
        ),
    ] {
        let ix = Instruction {
            program_id: LEAN,
            accounts: vec![
                market,
                writable(pool.state),
                ro(trader.pubkey()),
                writable(src),
                writable(dst),
                writable(pool.vaults[0]),
                ro(pool.mints[0]),
                ro(pool.mints[1]),
                ro(TOKEN),
                ro(TOKEN),
                writable(pool.vaults[1]),
                ro(pool.auth),
            ],
            data: psi::instruction_data(psi::discriminator::SWAP, &request),
        };
        let failure = env
            .send(&[ix], &signers)
            .expect_err("missing router signature");
        assert!(failure
            .meta
            .logs
            .iter()
            .any(|log| log.contains(&format!("Program {LEAN} failed"))));
        assert_eq!(env.account_data(&pool.state), before);
        assert_eq!(pool.vaults.map(|key| env.token_balance(&key)), vaults);
        assert_eq!(env.token_balance(&dst), 0);
    }
}
