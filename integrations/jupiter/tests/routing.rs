//! Frozen RPC snapshots. Never contact a live chain or use a wallet.
use {
    base64::{Engine, engine::general_purpose::STANDARD},
    jupiter_amm_interface::{
        Amm, AmmContext, ClockRef, FlowType, KeyedAccount, QuoteParams, Swap, SwapMode, SwapParams,
    },
    jupiter_amm_test_kit::{PoolSnapshot, PoolTest, assert_pool_parity},
    lean_amm_v2_jupiter::{EXECUTABLE_SHA256, LeanAmmV2, PROGRAM, swap_data},
    serde_json::Value,
    sha2::{Digest, Sha256},
    solana_account::Account,
    solana_pubkey::Pubkey,
    std::{collections::HashMap, fs, sync::atomic::Ordering},
};

const FIXTURES: [&str; 4] = [
    include_str!("fixtures/5CANgpGV7RjsK9SfdyLBJWL8SGpHSt4GBd1DW15xFxof.json"),
    include_str!("fixtures/8fjnvoBMBbhbn2p2mgGiDCFA3XqP9Nc7ESKTEQ6Jb3RX.json"),
    include_str!("fixtures/Bb87uJ7Tr9ZnPwzgRLMZasPUQsy4i8aCrZunpEgwAaNH.json"),
    include_str!("fixtures/GY5PWuVtpmdqEXviX8x9zhoFxqMorU61DoGmP5eqg7bT.json"),
];

fn raw(v: &Value) -> u64 {
    v.as_str().unwrap().parse().unwrap()
}
fn key(v: &Value) -> Pubkey {
    v.as_str().unwrap().parse().unwrap()
}
type Records = HashMap<Pubkey, Account>;
fn load(text: &str) -> (Value, Records, KeyedAccount, AmmContext) {
    let f: Value = serde_json::from_str(text).unwrap();
    assert_eq!(key(&f["programId"]), PROGRAM);
    assert_eq!(f["executableSha256"], EXECUTABLE_SHA256);
    let rows = f["accounts"].as_array().unwrap();
    let accounts: Records = rows
        .iter()
        .map(|r| {
            (
                key(&r["address"]),
                Account {
                    lamports: r["lamports"].as_u64().unwrap(),
                    owner: key(&r["owner"]),
                    data: STANDARD.decode(r["data"].as_str().unwrap()).unwrap(),
                    ..Account::default()
                },
            )
        })
        .collect();
    let pool = key(&rows[0]["address"]);
    let keyed = KeyedAccount {
        key: pool,
        account: accounts[&pool].clone(),
        params: None,
    };
    let clock = PoolSnapshot::from_accounts(accounts.clone())
        .clock()
        .unwrap();
    assert_eq!(clock.slot, f["slot"].as_u64().unwrap());
    (
        f,
        accounts,
        keyed,
        AmmContext {
            clock_ref: ClockRef::from(clock),
        },
    )
}
fn provider(rows: &Records) -> HashMap<Pubkey, &Account> {
    rows.iter().map(|(&id, a)| (id, a)).collect()
}
fn params(case: &Value, pair: &[Pubkey]) -> QuoteParams {
    let i = case["direction"].as_u64().unwrap() as usize;
    QuoteParams {
        input_mint: pair[i],
        output_mint: pair[1 - i],
        amount: raw(&case["amountIn"]),
        swap_mode: SwapMode::ExactIn,
        flow_type: FlowType::Binary,
    }
}
#[test]
fn cached_quotes_fees_and_metas() {
    for text in FIXTURES {
        let (f, accounts, market, context) = load(text);
        let mut amm = LeanAmmV2::from_keyed_account(&market, &context).unwrap();
        let pair = amm.get_reserve_mints();
        assert_eq!(pair.len(), 2);
        assert_eq!(amm.get_accounts_to_update().len(), 5);
        assert_eq!(amm.get_accounts_len(), 11);
        assert_eq!(amm.program_id(), PROGRAM);
        assert_eq!(amm.underlying_liquidities().unwrap().len(), 1);
        assert!(!amm.is_active());
        assert!(!amm.supports_exact_out());
        amm.update(provider(&accounts)).unwrap();
        assert!(amm.is_active());
        for case in f["cases"].as_array().unwrap() {
            let mut p = params(case, &pair);
            let result = amm.quote(&p);
            let e = &case["expected"];
            if e.is_null() {
                assert!(result.is_err());
                continue;
            }
            let q = result.unwrap();
            assert_eq!(q.in_amount, p.amount);
            assert_eq!(q.out_amount, raw(&e["netOut"]));
            assert_eq!(q.fee_amount, raw(&e["feeAmount"]));
            assert_eq!(q.fee_mint, key(&e["feeMint"]));
            let (authority, src, dst) = (
                Pubkey::new_unique(),
                Pubkey::new_unique(),
                Pubkey::new_unique(),
            );
            let mut swap = SwapParams {
                swap_mode: SwapMode::ExactIn,
                in_amount: p.amount,
                out_amount: q.out_amount,
                source_mint: p.input_mint,
                destination_mint: p.output_mint,
                source_token_account: src,
                destination_token_account: dst,
                token_transfer_authority: authority,
                user: Pubkey::new_unique(),
                payer: Pubkey::new_unique(),
                quote_mint_to_referrer: None,
                jupiter_program_id: &PROGRAM,
                missing_dynamic_accounts_as_default: false,
            };
            let leg = amm.get_swap_and_account_metas(&swap).unwrap();
            let m = &leg.account_metas;
            assert_eq!(m.len(), 11);
            assert_eq!(
                [
                    m[0].pubkey,
                    m[1].pubkey,
                    m[3].pubkey,
                    m[4].pubkey,
                    m[7].pubkey,
                    m[8].pubkey
                ],
                [authority, market.key, p.input_mint, p.output_mint, src, dst]
            );
            assert_eq!(m[9].pubkey, accounts[&p.input_mint].owner);
            assert_eq!(m[10].pubkey, accounts[&p.output_mint].owner);
            for (i, a) in m.iter().enumerate() {
                assert_eq!(a.is_signer, i == 0);
                assert_eq!(a.is_writable, matches!(i, 0 | 1 | 5..=8));
            }
            let bytes = swap_data(&leg.swap, p.amount, q.out_amount).unwrap();
            assert_eq!(bytes[1], case["direction"].as_u64().unwrap() as u8);
            if let Some(hex) = e["instructionHex"].as_str() {
                assert_eq!(
                    hex,
                    bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
                );
            }
            assert!(swap_data(&leg.swap, p.amount, 0).is_err());
            swap.destination_token_account = src;
            assert!(amm.get_swap_and_account_metas(&swap).is_err());
            swap.destination_token_account = dst;
            swap.swap_mode = SwapMode::ExactOut;
            assert!(amm.get_swap_and_account_metas(&swap).is_err());
            p.swap_mode = SwapMode::ExactOut;
            assert!(amm.quote(&p).is_err());
            p.swap_mode = SwapMode::ExactIn;
            p.output_mint = p.input_mint;
            assert!(amm.quote(&p).is_err());
        }
    }
}

#[test]
fn invalid_updates_clear_the_quote() {
    let (f, accounts, mut market, context) = load(FIXTURES[1]);
    let mut amm = LeanAmmV2::from_keyed_account(&market, &context).unwrap();
    let ids = amm.get_accounts_to_update();
    let p = params(&f["cases"][0], &amm.get_reserve_mints());
    for i in &ids {
        amm.update(provider(&accounts)).unwrap();
        let mut rows = provider(&accounts);
        rows.remove(i);
        assert!(amm.update(rows).is_err());
        assert!(amm.quote(&p).is_err());
    }
    // Alter bump, fee mode, vault mint, authority, balance, state, mint
    // decimals, extension type and length, then try a truncated account.
    for (side, offset) in [
        (0, 8),
        (0, 11),
        (3, 0),
        (3, 32),
        (3, 67),
        (3, 108),
        (1, 44),
        (2, 166),
        (2, 169),
    ] {
        amm.update(provider(&accounts)).unwrap();
        let mut bad = accounts.clone();
        bad.get_mut(&ids[side]).unwrap().data[offset] ^= if offset == 67 { 16 } else { 128 };
        assert!(
            amm.update(provider(&bad)).is_err(),
            "accepted changed field {side} {offset}"
        );
        assert!(!amm.is_active());
    }
    let mut bad = accounts.clone();
    bad.get_mut(&ids[3]).unwrap().data.truncate(64);
    assert!(amm.update(provider(&bad)).is_err());
    market.account.owner = Pubkey::default();
    assert!(LeanAmmV2::from_keyed_account(&market, &context).is_err());
    amm.update(provider(&accounts)).unwrap();
    context.clock_ref.slot.store(0, Ordering::Relaxed);
    assert!(amm.quote(&p).is_err());
}

// The kit's encoder receives only tag and input. A floor of one belongs
// solely to this isolated check, which asserts exact net credit separately.
fn encode(tag: &Swap, amount: u64) -> Vec<u8> {
    swap_data(tag, amount, 1).unwrap().to_vec()
}

fn check_native(mut test: PoolTest, accounts: Records) {
    let code = fs::read("tests/fixtures/lean_amm_v2.so").unwrap();
    assert_eq!(format!("{:x}", Sha256::digest(&code)), EXECUTABLE_SHA256);
    test.fixtures_dir = std::env::temp_dir().join(format!(
        "lean-amm-{}-{}",
        std::process::id(),
        Pubkey::new_unique()
    ));
    fs::create_dir(&test.fixtures_dir).unwrap();
    PoolSnapshot::from_accounts(accounts)
        .save_dir(&test.fixtures_dir)
        .unwrap();
    assert_pool_parity::<LeanAmmV2>(&test, encode);
    fs::remove_dir_all(&test.fixtures_dir).unwrap();
}

#[test]
fn official_jupiter_parity() {
    let mut total = 0;
    for text in FIXTURES {
        let (f, accounts, market, context) = load(text);
        let pair = LeanAmmV2::from_keyed_account(&market, &context)
            .unwrap()
            .get_reserve_mints();
        let mut test = PoolTest::new(market.key);
        let mut count = 0;
        for case in f["cases"].as_array().unwrap() {
            if case["expected"].is_null() {
                continue;
            }
            let p = params(case, &pair);
            test = test.add_swap(p.input_mint, p.output_mint, p.amount);
            count += 1;
        }
        check_native(test, accounts);
        total += count;
        println!(
            "{} at slot {} matched {count} ExactIn swaps",
            market.key, f["slot"]
        );
    }
    assert_eq!(total, 17);
}

// Additional states synthesized locally, never represented as live pools.
// Exercise schedules, both sides of the fee and changing B reserves.
#[test]
fn synthetic_parity() {
    for (mode, schedule, by_time) in [(0, 1, false), (1, 2, true), (2, 2, false), (2, 1, true)] {
        let (_, mut accounts, market, ctx) = load(FIXTURES[2]);
        let pair = LeanAmmV2::from_keyed_account(&market, &ctx)
            .unwrap()
            .get_reserve_mints();
        let point = if by_time {
            ctx.clock_ref.unix_timestamp.load(Ordering::Relaxed) as u64
        } else {
            ctx.clock_ref.slot.load(Ordering::Relaxed)
        };
        let d = &mut accounts.get_mut(&market.key).unwrap().data;
        d[11] = mode;
        d[13] = u8::from(by_time);
        d[14] = schedule;
        d[328..330].copy_from_slice(&if mode == 2 { 5000u16 } else { 0u16 }.to_le_bytes());
        let reduction = if schedule == 1 { 1_000_000 } else { 1200 };
        for (idx, v) in [25_000_000u64, 10, 5, reduction, point - 15]
            .iter()
            .enumerate()
        {
            let at = 288 + 8 * idx;
            d[at..at + 8].copy_from_slice(&v.to_le_bytes());
        }
        let test = PoolTest::new(market.key)
            .add_swap(pair[0], pair[1], 1_000_000_000)
            .add_swap(pair[1], pair[0], 10_000_000);
        check_native(test, accounts);
    }
    let (f, mut accounts, market, ctx) = load(FIXTURES[2]);
    let mut amm = LeanAmmV2::from_keyed_account(&market, &ctx).unwrap();
    let pair = amm.get_reserve_mints();
    let d = &mut accounts.get_mut(&market.key).unwrap().data;
    d[184..192].fill(0);
    amm.update(provider(&accounts)).unwrap();
    assert!(amm.quote(&params(&f["cases"][0], &pair)).is_err());
    let test = PoolTest::new(market.key).add_swap(pair[1], pair[0], 10_000_000);
    check_native(test, accounts);
    println!("Matched 9 synthetic swaps across 5 additional pool states");
}
