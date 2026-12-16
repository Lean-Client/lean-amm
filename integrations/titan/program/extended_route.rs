//! Execute Titan -> Lean -> Token-2022 -> hook in LiteSVM. These extensions
//! are synthetic. The original 5CAN pool snapshot has two classic SPL mints.
use std::{collections::HashMap, path::Path};

use async_trait::async_trait;
use litesvm::LiteSVM;
use serde_json::Value;
use solana_account::{Account, ReadableAccount};
use solana_client::rpc_response::{UiAccountData, UiAccountEncoding};
use solana_compute_budget::compute_budget::ComputeBudget;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use solana_sdk::{signature::Keypair, signer::Signer};
use solana_sysvar::clock::Clock;
use solana_transaction::Transaction;
use titan_integration_template::{
    account_caching::{AccountCacheError, AccountsCache},
    swap_route::{encode_swap_route_v3_data, Venue},
    trading_venue::{FromAccount, QuoteRequest, SwapType, TradingVenue},
    your_venue::{YourVenue, PROGRAM},
};
use titan_v3_venue_template::{state::TitanPda, ID as ROUTER};

const SNAPSHOT: &str =
    include_str!("../../../../tests/fixtures/5CANgpGV7RjsK9SfdyLBJWL8SGpHSt4GBd1DW15xFxof.json");
const HOOK: Pubkey = Pubkey::new_from_array([83; 32]);
const EXTRA: Pubkey = Pubkey::new_from_array([42; 32]);
const FEE_CAP: u64 = 3_000_000;
const FEE: u8 = 1;
const CALLBACK: u8 = 2;
const DELEGATE: u8 = 4;
const BOTH: u8 = 8;
const ALL: u8 = FEE | CALLBACK | DELEGATE;

#[derive(Default)]
struct Cache(HashMap<Pubkey, Account>);

#[async_trait]
impl AccountsCache for Cache {
    async fn get_account(&self, key: &Pubkey) -> Result<Option<Account>, AccountCacheError> {
        Ok(self.0.get(key).cloned())
    }
    async fn get_accounts(
        &self,
        keys: &[Pubkey],
    ) -> Result<Vec<Option<Account>>, AccountCacheError> {
        Ok(keys.iter().map(|key| self.0.get(key).cloned()).collect())
    }
}

fn word(data: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

fn tlv(data: &mut Vec<u8>, kind: u16, bytes: &[u8]) {
    data.extend(kind.to_le_bytes());
    data.extend((bytes.len() as u16).to_le_bytes());
    data.extend(bytes);
}

fn load_snapshot(vm: &mut LiteSVM, flags: u8) -> (Cache, [Pubkey; 6]) {
    let mut cache = Cache::default();
    let json: Value = serde_json::from_str(SNAPSHOT).unwrap();
    let mut keys = std::array::from_fn(|i| {
        let row = &json["accounts"][i];
        let key = row["address"].as_str().unwrap().parse().unwrap();
        let data = UiAccountData::Binary(
            row["data"].as_str().unwrap().into(),
            UiAccountEncoding::Base64,
        );
        cache.0.insert(
            key,
            Account {
                lamports: row["lamports"].as_u64().unwrap(),
                owner: row["owner"].as_str().unwrap().parse().unwrap(),
                data: data.decode().unwrap(),
                ..Account::default()
            },
        );
        key
    });
    let [pool, a, native, va, vb, clock] = keys;
    if flags & BOTH != 0 {
        // Substitute a second non-native mint with the same decimals. Both
        // mints use the same hook program but different descriptor PDAs.
        let b = Pubkey::new_from_array([91; 32]);
        let mut second = cache.0.remove(&native).unwrap();
        second.data[36..44].copy_from_slice(&1_000_000_000_000u64.to_le_bytes());
        cache.0.insert(b, second);
        cache.0.get_mut(&pool).unwrap().data[48..80].copy_from_slice(b.as_ref());
        let vault = cache.0.get_mut(&vb).unwrap();
        vault.data[..32].copy_from_slice(b.as_ref());
        vault.data[109..121].fill(0);
        keys[2] = b;
    }
    for (a, va) in [(a, va), (keys[2], vb)] {
        if a == native {
            continue;
        }
        let mut mint = cache.0.remove(&a).unwrap();
        let mut vault = cache.0.remove(&va).unwrap();
        for acc in [&mut mint, &mut vault] {
            acc.owner = spl_token_2022::ID;
            acc.lamports = 10_000_000;
        }
        mint.data.resize(165, 0);
        mint.data.push(1);
        vault.data.push(2);
        if flags & FEE != 0 {
            let mut config = [0; 108];
            for start in [72, 90] {
                config[start + 8..start + 16].copy_from_slice(&FEE_CAP.to_le_bytes());
                config[start + 16..start + 18].copy_from_slice(&250u16.to_le_bytes());
            }
            tlv(&mut mint.data, 1, &config);
            tlv(&mut vault.data, 2, &[0; 8]);
        }
        tlv(&mut vault.data, 7, &[]); // ImmutableOwner
        if flags & DELEGATE != 0 {
            tlv(&mut mint.data, 12, &[37; 32]);
        }
        if flags & CALLBACK != 0 {
            let mut hook = [0; 64];
            hook[32..].copy_from_slice(HOOK.as_ref());
            tlv(&mut mint.data, 14, &hook);
            tlv(&mut vault.data, 15, &[0]);
            let (list, _) =
                Pubkey::find_program_address(&[b"extra-account-metas", a.as_ref()], &HOOK);
            let mut data = vec![105, 37, 101, 197, 75, 251, 102, 26];
            data.extend(39u32.to_le_bytes());
            data.extend(1u32.to_le_bytes());
            data.push(0); // literal key
            data.extend(EXTRA.to_bytes());
            data.extend([0, 0]); // read-only, non-signer
            cache.0.insert(
                list,
                Account {
                    data,
                    ..Account::new(5_000_000, 0, &HOOK)
                },
            );
            cache.0.insert(EXTRA, Account::new(5_000_000, 1, &HOOK));
            cache.0.insert(HOOK, vm.get_account(&HOOK).unwrap());
        }
        cache.0.insert(a, mint);
        cache.0.insert(va, vault);
    }
    vm.set_sysvar::<Clock>(&cache.0[&clock].deserialize_data().unwrap());
    for (key, acct) in &cache.0 {
        if !acct.executable && *key != clock {
            vm.set_account(*key, acct.clone()).unwrap();
        }
    }
    (cache, keys)
}

fn initialize(vm: &mut LiteSVM, payer: &Keypair) -> Pubkey {
    let pda = Pubkey::find_program_address(&[TitanPda::SEED], &ROUTER).0;
    let system = solana_sdk_ids::system_program::ID;
    vm.set_account(payer.pubkey(), Account::new(10_000_000_000, 0, &system))
        .unwrap();
    let init = Instruction {
        program_id: ROUTER,
        accounts: vec![
            AccountMeta::new(payer.pubkey(), true),
            AccountMeta::new(pda, false),
            AccountMeta::new_readonly(system, false),
        ],
        data: solana_program::hash::hash(b"global:initialize").to_bytes()[..8].to_vec(),
    };
    vm.send_transaction(Transaction::new_signed_with_payer(
        &[init],
        Some(&payer.pubkey()),
        &[payer],
        vm.latest_blockhash(),
    ))
    .unwrap();
    pda
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Case {
    Success,
    RejectHook,
    HigherLegFloor,
    HigherWalletFloor,
    BadOuterCount,
    BadWeight,
    WritableExtra,
    SignerExtra,
}

async fn run(flags: u8, input: usize, case: Case) {
    let work = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut vm = LiteSVM::new().with_compute_budget(ComputeBudget {
        compute_unit_limit: 1_400_000,
        ..ComputeBudget::new_with_defaults(true)
    });
    for (program, path) in [
        (
            ROUTER,
            work.join("target/deploy/titan_v3_venue_template.so"),
        ),
        (HOOK, work.join("target/deploy/lean_test_hook.so")),
        (PROGRAM, work.join(format!("program-dumps/{PROGRAM}.so"))),
    ] {
        vm.add_program_from_file(program, path).unwrap();
    }
    let (cache, [pool, a, b, va, vb, _]) = load_snapshot(&mut vm, flags);
    let mut venue = YourVenue::from_account(&pool, &cache.0[&pool]).unwrap();
    venue.update_state(&cache).await.unwrap();
    if flags & CALLBACK != 0 {
        assert_eq!(venue.transfer_hook(a).unwrap(), Some(HOOK));
        let list = Pubkey::find_program_address(&[b"extra-account-metas", a.as_ref()], &HOOK).0;
        assert!(venue
            .get_required_pubkeys_for_update()
            .unwrap()
            .contains(&list));
        let mut missing = Cache(cache.0.clone());
        missing.0.remove(&list);
        let mut stale = venue.clone();
        assert!(stale.update_state(&missing).await.is_err());
        assert!(!stale.initialized());
    }
    let payer = Keypair::new();
    let user = payer.pubkey();
    let pda = initialize(&mut vm, &payer);
    let output = 1 - input;
    let amount = if case == Case::RejectHook {
        777_777
    } else {
        5_000_007
    };
    let mints = [a, b];
    let vaults = [va, vb];
    let mut atas = |owner: Pubkey, initial: u64| -> [Pubkey; 2] {
        std::array::from_fn(|i| {
            // Clone the actual vault layouts, including WSOL's native reserve.
            let mut account = cache.0[&vaults[i]].clone();
            account.data[32..64].copy_from_slice(owner.as_ref());
            account.data[64..72].copy_from_slice(&initial.to_le_bytes());
            if i == 1 && flags & BOTH == 0 {
                assert_eq!(mints[i], spl_token::native_mint::ID);
                account.lamports = word(&account.data, 113) + initial;
            }
            let key = venue.get_token_info()[i].get_associated_token_address(&owner);
            vm.set_account(key, account).unwrap();
            key
        })
    };
    let user_ata = atas(user, 10_000_000);
    let pda_ata = atas(pda, 73); // pre-existing balance must be preserved
    let request = QuoteRequest {
        input_mint: mints[input],
        output_mint: mints[output],
        amount,
        swap_type: SwapType::ExactIn,
        toxicity_score: None,
    };
    let q = venue.custody_quote(&request).unwrap();
    assert_eq!(
        venue.requires_custody_route().unwrap(),
        flags & (FEE | CALLBACK) != 0
    );
    if case == Case::Success {
        // The native path uses two transfers with the actual wallet as
        // authority. Simulate it against the same bank without committing it.
        let expected = venue.quote(request.clone()).unwrap().expected_output;
        let direct = venue
            .generate_swap_instruction(request.clone(), user)
            .unwrap();
        let direct_tx = Transaction::new_signed_with_payer(
            &[direct],
            Some(&user),
            &[&payer],
            vm.latest_blockhash(),
        );
        let result = vm.simulate_transaction(direct_tx).unwrap();
        let credited = &result
            .post_accounts
            .iter()
            .find(|(pk, _)| *pk == user_ata[output])
            .unwrap()
            .1;
        assert_eq!(word(credited.data(), 64) - 10_000_000, expected);
    }
    // Independently price the 5CAN fixture. It charges 1% on B. Token A
    // crosses two Token-2022 transfers, each with its own ceiling and cap.
    let tax = |v: u64| {
        if flags & FEE != 0 {
            v.div_ceil(40).min(FEE_CAP)
        } else {
            0
        }
    };
    let after_tax = |v| v - tax(v);
    let amm = |v: u64| v - v.div_ceil(100);
    let zero_for_one = input == 0;
    let both = flags & BOTH != 0;
    let leg_in = if zero_for_one || both {
        after_tax(amount)
    } else {
        amount
    };
    let received = if zero_for_one || both {
        after_tax(leg_in)
    } else {
        leg_in
    };
    let net = if zero_for_one {
        received
    } else {
        amm(received)
    };
    let effective = [998_980_852_275_183u128, 89_100_001 + 87_336_891_178];
    let gross = (effective[output] * net as u128 / (effective[input] + net as u128)) as u64;
    let paid = if zero_for_one { amm(gross) } else { gross };
    let leg_out = if zero_for_one && !both {
        paid
    } else {
        after_tax(paid)
    };
    let wallet_out = if zero_for_one && !both {
        leg_out
    } else {
        after_tax(leg_out)
    };
    assert_eq!(
        (q.wallet_in, q.leg_in, q.leg_out, q.wallet_out),
        (amount, leg_in, leg_out, wallet_out)
    );
    if flags & (FEE | CALLBACK) != 0 {
        // The normal venue API has no wallet endpoint or outer hook keys.
        assert!(titan_integration_template::swap_route::build_swap_leg(
            &venue,
            &request,
            pda,
            0,
            1,
            1_000_000_000
        )
        .is_err());
    }
    let (mut spec, mut leg) = venue.custody_route(&request, user, pda).unwrap();
    let n = if flags & CALLBACK != 0 { 3 } else { 0 };
    let hook_counts = if both {
        [n; 4]
    } else if zero_for_one {
        [n, 0, n, 0]
    } else {
        [0, n, 0, n]
    };
    assert_eq!(
        spec.venue,
        Venue::LeanAmmV2Extended {
            zero_for_one,
            minimum_out: leg_out,
            wallet_minimum: wallet_out,
            hook_counts,
        }
    );
    assert_eq!(spec.n_accounts, 12 + hook_counts.iter().sum::<u8>());
    assert_eq!(leg.len(), usize::from(spec.n_accounts));
    if let Venue::LeanAmmV2Extended {
        minimum_out,
        wallet_minimum,
        ..
    } = &mut spec.venue
    {
        if case == Case::HigherLegFloor {
            *minimum_out += 1;
        }
        if case == Case::HigherWalletFloor {
            *wallet_minimum += 1;
        }
    }
    if case == Case::BadOuterCount {
        if let Venue::LeanAmmV2Extended { hook_counts, .. } = &mut spec.venue {
            hook_counts[2] = 9;
        }
    }
    if case == Case::BadWeight {
        spec.weight_nanos -= 1;
    }
    if matches!(case, Case::SignerExtra | Case::WritableExtra) {
        let extra = leg.iter_mut().find(|m| m.pubkey == EXTRA).unwrap();
        extra.is_signer = case == Case::SignerExtra;
        extra.is_writable = case == Case::WritableExtra;
    }
    let writable = |k| AccountMeta::new(k, false);
    let ro = |k| AccountMeta::new_readonly(k, false);
    let mut accounts = vec![
        AccountMeta::new(user, true),
        AccountMeta::new(user, true),
        ro(pda),
        writable(user_ata[input]),
        writable(user_ata[output]),
        ro(spl_token::ID),
        ro(spl_token_2022::ID),
        ro(solana_sdk_ids::system_program::ID),
        ro(spl_associated_token_account::ID),
        ro(ROUTER),
        ro(ROUTER),
        ro(ROUTER),
        writable(pda_ata[input]),
        writable(pda_ata[output]),
        ro(mints[input]),
        ro(mints[output]),
    ];
    accounts.extend(leg);
    let ix = Instruction {
        program_id: ROUTER,
        accounts,
        data: encode_swap_route_v3_data(amount, 2, &[spec]),
    };
    if case == Case::Success {
        assert_eq!(ix, venue.template_instruction(&request, user).unwrap());
    }
    let tx = if case == Case::SignerExtra {
        // The static fixture key has no signing secret. Exercise the program
        // account-privilege checks directly in this one negative case.
        vm = vm.with_sigverify(false);
        let mut tx = Transaction::new_with_payer(&[ix], Some(&user));
        tx.message.recent_blockhash = vm.latest_blockhash();
        tx
    } else {
        Transaction::new_signed_with_payer(&[ix], Some(&user), &[&payer], vm.latest_blockhash())
    };
    let tracked = [
        pool,
        va,
        vb,
        user_ata[0],
        user_ata[1],
        pda_ata[0],
        pda_ata[1],
    ];
    let before = tracked.map(|key| vm.get_account(&key).unwrap());
    let result = vm.send_transaction(tx);
    if case != Case::Success {
        let err = result.unwrap_err();
        let logs = err.meta.logs.join("\n");
        assert!(logs.contains(&format!("Program {ROUTER} invoke")), "{logs}");
        if case == Case::RejectHook {
            assert!(
                logs.contains(&format!(
                    "Program {HOOK} failed: custom program error: 0xbde31"
                )),
                "{logs}"
            );
        }
        if case == Case::HigherWalletFloor {
            assert_eq!(logs.matches("Lean test hook executed").count(), 2, "{logs}");
        }
        assert_eq!(before, tracked.map(|key| vm.get_account(&key).unwrap()));
        return;
    }
    let meta = result.unwrap();
    assert_eq!(
        meta.logs
            .join("\n")
            .matches("Lean test hook executed")
            .count(),
        if both {
            4
        } else if n > 0 {
            2
        } else {
            0
        }
    );
    let amount_at = |key| word(&vm.get_account(&key).unwrap().data, 64);
    assert_eq!(10_000_000 - amount_at(user_ata[input]), amount);
    assert_eq!(amount_at(user_ata[output]) - 10_000_000, wallet_out);
    for key in pda_ata {
        assert_eq!(amount_at(key), 73);
    }
    let initial = |i| word(&cache.0[&vaults[i]].data, 64);
    assert_eq!(amount_at(vaults[input]) - initial(input), received);
    assert_eq!(initial(output) - amount_at(vaults[output]), paid);
    if flags & FEE != 0 {
        // TransferFeeAmount is first in each synthetic token account's TLV.
        let withheld = |key| word(&vm.get_account(&key).unwrap().data, 170);
        assert_eq!(
            withheld(pda_ata[0]),
            tax(if zero_for_one { amount } else { paid })
        );
        let second = if zero_for_one { va } else { user_ata[0] };
        assert_eq!(
            withheld(second),
            tax(if zero_for_one { leg_in } else { leg_out })
        );
    }
}

#[tokio::test]
async fn token_2022_custody_in_both_directions() {
    for flags in [FEE, DELEGATE, CALLBACK, ALL, ALL | BOTH] {
        for input in [0, 1] {
            run(flags, input, Case::Success).await;
        }
    }
}

#[tokio::test]
async fn hook_rejection_and_leg_and_wallet_floors_roll_back() {
    run(CALLBACK, 0, Case::RejectHook).await;
    run(ALL, 1, Case::HigherLegFloor).await;
    run(ALL, 1, Case::HigherWalletFloor).await;
}

#[tokio::test]
async fn reject_privilege_escalation_on_hook_accounts() {
    run(CALLBACK, 0, Case::WritableExtra).await;
    run(CALLBACK, 0, Case::SignerExtra).await;
    run(ALL, 0, Case::BadOuterCount).await;
    run(ALL, 0, Case::BadWeight).await;
}
