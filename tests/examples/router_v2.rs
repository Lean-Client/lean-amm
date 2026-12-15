// Replay the finalized mainnet pool in an isolated VM, with disposable local
// traders. The caller supplies the reviewed executable. No wallet or RPC.
use {
    base64::{engine::general_purpose::STANDARD, Engine},
    litesvm::LiteSVM,
    serde_json::Value,
    sha2::{Digest, Sha256},
    solana_account::Account,
    solana_address::{address, Address},
    solana_clock::Clock,
    solana_instruction::{account_meta::AccountMeta, Instruction},
    solana_keypair::Keypair,
    solana_message::Message,
    solana_signer::Signer,
    solana_transaction::Transaction,
};

const PROGRAM: Address = address!("E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs");
const TOKEN: Address = address!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const NATIVE: Address = address!("So11111111111111111111111111111111111111112");
const HASH: &str = "487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640";
fn key(v: &Value) -> Address {
    v.as_str().unwrap().parse().unwrap()
}
fn raw(v: &Value) -> u64 {
    v.as_str().unwrap().parse().unwrap()
}
fn data(row: &Value) -> Vec<u8> {
    STANDARD.decode(row["data"].as_str().unwrap()).unwrap()
}
fn amount(b: &[u8], i: usize) -> u64 {
    u64::from_le_bytes(b[i..i + 8].try_into().unwrap())
}

fn account(vm: &mut LiteSVM, mint: Address, user: Address, qty: u64) -> Address {
    let mut data = vec![0; 165];
    let rent = vm.minimum_balance_for_rent_exemption(data.len());
    data[..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(user.as_ref());
    data[64..72].copy_from_slice(&qty.to_le_bytes());
    data[108] = 1;
    if mint == NATIVE {
        data[109] = 1;
        data[113..121].copy_from_slice(&rent.to_le_bytes());
    }
    let addr = Address::new_unique();
    vm.set_account(
        addr,
        Account {
            data,
            owner: TOKEN,
            lamports: rent + if mint == NATIVE { qty } else { 0 },
            ..Account::default()
        },
    )
    .unwrap();
    addr
}

fn replay(mut vm: LiteSVM, rows: &[Value], case: &Value, floor: u64, accepted: bool) {
    let user = Keypair::new();
    let trader = user.pubkey();
    vm.airdrop(&trader, 1_000_000_000).unwrap();
    let pool = key(&rows[0]["address"]);
    let header = data(&rows[0]);
    let auth = Address::try_from(&header[144..176]).unwrap();
    let a = case["direction"].as_u64().unwrap() as usize;
    let b = 1 - a;
    let mint = |i: usize| key(&rows[1 + i]["address"]);
    let vault = |i: usize| key(&rows[3 + i]["address"]);
    let qty = raw(&case["amountIn"]);
    let src = account(&mut vm, mint(a), trader, qty);
    let dst = account(&mut vm, mint(b), trader, 0);
    let ro = |k| AccountMeta::new_readonly(k, false);
    let w = |k| AccountMeta::new(k, false);
    let mut payload = vec![3, a as u8];
    payload.extend(qty.to_le_bytes());
    payload.extend(floor.to_le_bytes());
    payload.extend([0, 0]);
    if accepted {
        let hex: String = payload.iter().map(|n| format!("{n:02x}")).collect();
        assert_eq!(hex, case["expected"]["instructionHex"].as_str().unwrap());
    }
    let ix = Instruction {
        program_id: PROGRAM,
        data: payload,
        accounts: vec![
            AccountMeta::new(trader, true),
            w(pool),
            ro(auth),
            ro(mint(a)),
            ro(mint(b)),
            w(vault(a)),
            w(vault(b)),
            w(src),
            w(dst),
            ro(TOKEN),
            ro(TOKEN),
        ],
    };
    let tx = Transaction::new(
        &[&user],
        Message::new(&[ix], Some(&trader)),
        vm.latest_blockhash(),
    );
    let balances = |svm: &LiteSVM| {
        [src, dst, vault(a), vault(b)].map(|k| amount(&svm.get_account(&k).unwrap().data, 64))
    };
    let before = balances(&vm);
    let result = vm.send_transaction(tx);
    let after = balances(&vm);
    if accepted {
        let meta = result.expect("native swap failed");
        assert_eq!(before[0] - after[0], qty);
        assert_eq!(after[1] - before[1], raw(&case["expected"]["netOut"]));
        assert_eq!(after[2] - before[2], qty);
        assert_eq!(before[3] - after[3], floor);
        // This snapshot takes the entire AMM fee in B and compounds zero.
        let state = vm.get_account(&pool).unwrap().data;
        let protocol = raw(&case["expected"]["protocolAmount"]);
        assert_eq!(amount(&state, 280) - amount(&header, 280), protocol);
        assert_eq!(
            amount(&state, 264) - amount(&header, 264),
            raw(&case["expected"]["feeAmount"]) - protocol
        );
        println!(
            "dir {a}, {qty} -> {floor}, {} CU",
            meta.compute_units_consumed
        );
    } else {
        let err = result.expect_err("expected slippage rejection");
        assert!(
            format!("{:?}", err.err).contains("Custom(7)"),
            "{:?}",
            err.err
        );
        assert_eq!(before, after);
        assert_eq!(vm.get_account(&pool).unwrap().data, header);
    }
}

fn main() {
    let path = std::env::args_os()
        .nth(1)
        .expect("supply the pinned AMM v2 .so path");
    let code = std::fs::read(path).unwrap();
    assert_eq!(format!("{:x}", Sha256::digest(&code)), HASH);
    let fixture: Value = serde_json::from_str(include_str!("../fixtures/router-v2.json")).unwrap();
    assert_eq!(key(&fixture["programId"]), PROGRAM);
    assert_eq!(fixture["executableSha256"], HASH);
    let rows = fixture["accounts"].as_array().unwrap();
    let mut vm = LiteSVM::new();
    vm.add_program(PROGRAM, &code).unwrap();
    for row in &rows[..5] {
        vm.set_account(
            key(&row["address"]),
            Account {
                owner: key(&row["owner"]),
                data: data(row),
                lamports: row["lamports"].as_u64().unwrap(),
                ..Account::default()
            },
        )
        .unwrap();
    }
    let c = data(&rows[5]);
    vm.set_sysvar(&Clock {
        slot: amount(&c, 0),
        epoch_start_timestamp: amount(&c, 8) as i64,
        epoch: amount(&c, 16),
        leader_schedule_epoch: amount(&c, 24),
        unix_timestamp: amount(&c, 32) as i64,
    });
    for case in fixture["cases"].as_array().unwrap() {
        if case["expected"].is_null() {
            replay(vm.clone(), rows, case, 1, false);
        } else {
            let out = raw(&case["expected"]["netOut"]);
            replay(vm.clone(), rows, case, out, true);
            replay(vm.clone(), rows, case, out + 1, false);
        }
    }
    println!("Native swaps, fee accounting and rejected swaps matched the fixture");
}
