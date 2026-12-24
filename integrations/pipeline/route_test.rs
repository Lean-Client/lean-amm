// Two registered Lean pools can trade through their common wrapped-SOL mint
// in one Pipeline route. All amounts below are raw token units.
#[test]
fn two_hop_route_through_wrapped_sol() {
    const WSOL: Pubkey = client::wallet::NATIVE_MINT;
    let mut env = setup();
    let first = Pool::register_with_quote(&mut env, Some(WSOL));
    let second = Pool::register_with_quote(&mut env, Some(WSOL));
    let a = first.mints[0];
    let c = second.mints[0];
    let amount = 10_000_003;
    let (trader, src) = env.trader_with(&a, &TOKEN, amount);
    let owner = trader.pubkey();
    let dst = env.create_ata(&owner, &c, &TOKEN);
    let mid = env.create_ata(&owner, &WSOL, &TOKEN);
    let held = 777;
    // Env::mint_to wraps SOL with a system transfer and SyncNative for this mint.
    env.mint_to(&WSOL, &TOKEN, &mid, held);
    let hop = |pool: &Pool, input: usize, from, to| {
        let output = 1 - input;
        client::RouteHopSpec {
            fee_side: FeeSide::of(&env.market(&pool.market()), &pool.mints[output]),
            accounts: client::SwapAccounts {
                trader: owner,
                strategy_program: LEAN,
                market_state: pool.state,
                trader_input: from,
                trader_output: to,
                input_vault: pool.vaults[input],
                input_mint: pool.mints[input],
                output_mint: pool.mints[output],
                input_token_program: TOKEN,
                output_token_program: TOKEN,
                integrator_fee_account: None,
                strategy_accounts: vec![writable(pool.vaults[output]), ro(pool.auth)],
                input_hook_accounts: vec![],
            },
            extra: vec![],
        }
    };
    let hops = [hop(&first, 0, src, mid), hop(&second, 1, mid, dst)];
    assert_eq!(hops[0].fee_side, FeeSide::Output);
    assert_eq!(hops[1].fee_side, FeeSide::Input);
    let route = |min| client::route(&owner, None, &hops, amount, min, 0);

    let (gross, lp1, protocol1) = model(&env.account_data(&first.state), 0, amount);
    // Each hop owes 25 bps in wrapped SOL. The second hop has to fit both
    // its input and the fee on top into the first hop's net output.
    let fee1 = gross.div_ceil(400);
    let budget = gross - fee1;
    let next = budget * 400 / 401;
    let fee2 = next.div_ceil(400);
    let dust = budget - next - fee2;
    assert!(dust <= 1);
    let (out, lp2, protocol2) = model(&env.account_data(&second.state), 1, next);
    let fees = [&first, &second].map(|pool| pda::fee_account(&pool.market(), &WSOL, &TOKEN));

    // A failing final minimum must revert both hops, including all token
    // accounts, wrapped lamports, pool books and the two fee transfers.
    let snapshot = |env: &Env| {
        [
            src,
            mid,
            dst,
            first.state,
            second.state,
            first.vaults[0],
            first.vaults[1],
            second.vaults[0],
            second.vaults[1],
            fees[0],
            fees[1],
        ]
        .map(|key| env.svm.get_account(&key).unwrap())
    };
    let before = snapshot(&env);
    common::assert_fails_with(
        env.send_paid_by(&trader, &[route(out + 1)], &[]),
        "InsufficientOutput",
    );
    assert_eq!(snapshot(&env), before);

    let tx = solana_transaction::Transaction::new_signed_with_payer(
        &[route(out)],
        Some(&owner),
        &[&trader],
        env.svm.latest_blockhash(),
    );
    let packet_bytes = bincode::serialize(&tx).unwrap().len();
    assert!(packet_bytes <= common::MAX_TRANSACTION_SIZE);
    let meta = env.svm.send_transaction(tx).expect("A -> WSOL -> C");
    assert_eq!(meta.return_data.program_id, client::PROGRAM_ID);
    let result: client::RouteResult = borsh::from_slice(&meta.return_data.data).unwrap();
    assert_eq!((result.net_sent, result.amount_out), (amount, out));
    assert_eq!((result.integrator_fee, result.input_pipeline_fee), (0, 0));
    let events = swap_events(&meta);
    assert_eq!(events.len(), 2);
    for (i, (pool, sent, received, fee, lp, protocol)) in [
        (&first, amount, gross, fee1, lp1, protocol1),
        (&second, next, out, fee2, lp2, protocol2),
    ]
    .into_iter()
    .enumerate()
    {
        let event = &events[i];
        assert_eq!((event.market, event.fee_mint), (pool.market(), WSOL));
        assert_eq!(
            (event.net_sent, event.received, event.pipeline_fee),
            (sent, received, fee)
        );
        assert_eq!(env.token_balance(&fees[i]), fee);
        let data = env.account_data(&pool.state);
        assert_eq!((word(&data, 264), word(&data, 280)), (lp, protocol));
        assert_eq!(env.token_balance(&pool.vaults[i]), SEED[i] + sent);
        assert_eq!(
            env.token_balance(&pool.vaults[1 - i]),
            SEED[1 - i] - received
        );
    }
    assert_eq!(
        [src, mid, dst].map(|key| env.token_balance(&key)),
        [0, held + dust, out]
    );
    println!("A -> WSOL -> C, {amount} in, {gross} WSOL before router fees {fee1} and {fee2}, {next} WSOL into second pool, {out} C out, {packet_bytes} bytes, {} CU", meta.compute_units_consumed);
}
