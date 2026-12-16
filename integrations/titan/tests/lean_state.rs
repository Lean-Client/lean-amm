//! Public API checks against four pinned mainnet snapshots. No network access.

use async_trait::async_trait;
use serde_json::Value;
use solana_account::Account;
use solana_client::rpc_response::{UiAccountData, UiAccountEncoding};
use solana_instruction::AccountMeta;
use solana_pubkey::Pubkey;
use titan_integration_template::{
    account_caching::{AccountCacheError, AccountsCache},
    swap_route::{ROUTE_WEIGHT_ALL, Venue, build_swap_leg},
    trading_venue::{FromAccount, QuoteRequest, SwapType, TradingVenue},
    your_venue::{PROGRAM, YourVenue},
};

const SINGLE: &str = include_str!("fixtures/5CANgpGV7RjsK9SfdyLBJWL8SGpHSt4GBd1DW15xFxof.json");
const DYNAMIC: &str = include_str!("fixtures/8fjnvoBMBbhbn2p2mgGiDCFA3XqP9Nc7ESKTEQ6Jb3RX.json");
const FIXTURES: [&str; 4] = [
    SINGLE,
    DYNAMIC,
    include_str!("fixtures/Bb87uJ7Tr9ZnPwzgRLMZasPUQsy4i8aCrZunpEgwAaNH.json"),
    include_str!("fixtures/GY5PWuVtpmdqEXviX8x9zhoFxqMorU61DoGmP5eqg7bT.json"),
];

#[derive(Clone)]
struct Cache {
    keys: Vec<Pubkey>,
    accounts: Vec<Account>,
    stalled: bool,
}

#[async_trait]
impl AccountsCache for Cache {
    async fn get_account(&self, key: &Pubkey) -> Result<Option<Account>, AccountCacheError> {
        Ok(self
            .keys
            .iter()
            .position(|k| k == key)
            .and_then(|i| self.accounts.get(i))
            .cloned())
    }

    async fn get_accounts(
        &self,
        keys: &[Pubkey],
    ) -> Result<Vec<Option<Account>>, AccountCacheError> {
        if self.stalled {
            std::future::pending::<()>().await;
        }
        let mut out = Vec::new();
        for key in keys {
            out.push(self.get_account(key).await?);
        }
        Ok(out)
    }
}

impl Cache {
    fn load(fixture: &str) -> Self {
        let src: Value = serde_json::from_str(fixture).unwrap();
        let rows = src["accounts"].as_array().unwrap();
        let roles = ["pool", "mintA", "mintB", "vaultA", "vaultB", "clock"];
        assert_eq!(rows.len(), roles.len());
        let mut keys = Vec::new();
        let mut accounts = Vec::new();
        for (row, role) in rows.iter().zip(roles) {
            assert_eq!(row["name"], role);
            keys.push(row["address"].as_str().unwrap().parse().unwrap());
            let data = UiAccountData::Binary(
                row["data"].as_str().unwrap().to_owned(),
                UiAccountEncoding::Base64,
            );
            accounts.push(Account {
                owner: row["owner"].as_str().unwrap().parse().unwrap(),
                lamports: row["lamports"].as_u64().unwrap(),
                data: data.decode().unwrap(),
                ..Account::default()
            });
        }
        Self {
            keys,
            accounts,
            stalled: false,
        }
    }

    fn request(&self, dir: usize, amount: u64) -> QuoteRequest {
        QuoteRequest {
            input_mint: self.keys[1 + dir],
            output_mint: self.keys[2 - dir],
            amount,
            swap_type: SwapType::ExactIn,
            toxicity_score: None,
        }
    }

    async fn venue(&self) -> YourVenue {
        let mut venue = YourVenue::from_account(&self.keys[0], &self.accounts[0]).unwrap();
        assert!(!venue.initialized());
        assert!(venue.quote(self.request(0, 1_000_000)).is_err());
        assert_eq!(venue.get_required_pubkeys_for_update().unwrap(), self.keys);
        venue.update_state(self).await.unwrap();
        assert!(venue.initialized());
        venue
    }
}

#[tokio::test]
async fn both_directions_and_all_recorded_quotes_are_exercised() {
    let mut successes = 0;
    let mut rejections = 0;
    for fixture in FIXTURES {
        let cache = Cache::load(fixture);
        let venue = cache.venue().await;
        // A successful test run with an empty direction loop is meaningless.
        assert_eq!(venue.directions_num(), [(0, 1), (1, 0)]);
        for dir in [0, 1] {
            let (low, high) = venue.bounds(dir, 1 - dir).unwrap();
            assert!(low > 0 && high >= low);
            for amount in [0, low, high] {
                let q = venue.quote(cache.request(dir as usize, amount)).unwrap();
                assert!(q.price.is_finite() && q.price > 0.0);
                assert_eq!(q.expected_output == 0, amount == 0);
            }
        }
        let src: Value = serde_json::from_str(fixture).unwrap();
        for case in src["cases"].as_array().unwrap() {
            let dir = case["direction"].as_u64().unwrap() as usize;
            let amount = case["amountIn"].as_str().unwrap().parse().unwrap();
            let req = cache.request(dir, amount);
            let q = venue.quote(req.clone());
            if case["expected"].is_null() {
                assert!(q.is_err());
                rejections += 1;
                continue;
            }
            let net: u64 = case["expected"]["netOut"]
                .as_str()
                .unwrap()
                .parse()
                .unwrap();
            let q = q.unwrap();
            assert_eq!(q.expected_output, net);
            assert!(!q.not_enough_liquidity);
            let user = Pubkey::new_unique();
            let mut ix = venue.generate_swap_instruction(req.clone(), user).unwrap();
            assert_eq!(ix.program_id, PROGRAM);
            assert_eq!(ix.data.len(), 20);
            assert_eq!(&ix.data[..2], &[3, dir as u8]);
            assert_eq!(&ix.data[2..10], &amount.to_le_bytes());
            assert_eq!(&ix.data[10..18], &net.to_le_bytes());
            assert_eq!(&ix.data[18..], &[0, 0]);
            assert_eq!(ix.accounts.len(), 11);
            assert_eq!(ix.accounts[1].pubkey, cache.keys[0]);
            for (i, side) in [dir, 1 - dir].into_iter().enumerate() {
                assert_eq!(ix.accounts[3 + i].pubkey, cache.keys[1 + side]);
                assert_eq!(ix.accounts[5 + i].pubkey, cache.keys[3 + side]);
                assert_eq!(ix.accounts[9 + i].pubkey, cache.accounts[1 + side].owner);
            }
            let (leg, metas) = build_swap_leg(
                &venue,
                &req,
                user,
                dir as u8,
                (1 - dir) as u8,
                ROUTE_WEIGHT_ALL,
            )
            .unwrap();
            assert_eq!(
                leg.venue,
                Venue::LeanAmmV2 {
                    zero_for_one: dir == 0,
                    minimum_out: net,
                }
            );
            assert_eq!(leg.n_accounts, 12);
            assert!(ix.accounts[0].is_signer);
            ix.accounts[0].is_signer = false;
            ix.accounts.push(AccountMeta::new_readonly(PROGRAM, false));
            assert_eq!(metas, ix.accounts);
            successes += 1;
        }
    }
    assert_eq!((successes, rejections), (17, 7));
}

#[tokio::test]
async fn invalid_or_cancelled_refresh_discards_old_quotes() {
    let good = Cache::load(SINGLE);
    let mut venue = good.venue().await;
    let req = good.request(1, 1_000_000);
    let damages: [fn(&mut Cache); 9] = [
        |c| {
            c.accounts.pop();
        }, // missing clock
        |c| c.accounts[5].data[32..40].fill(0), // invalid timestamp
        |c| c.accounts[3].data[32] ^= 1,        // wrong vault authority
        |c| c.accounts[4].data[0] ^= 1,         // wrong vault mint
        |c| c.accounts[4].data[64..72].fill(0), // insolvent
        |c| c.accounts[3].owner = PROGRAM,
        |c| c.accounts[1].data[44] ^= 1,  // mint decimals
        |c| c.accounts[0].data[16] ^= 1,  // changed pool identities
        |c| c.accounts[0].data[144] ^= 1, // malformed pool authority
    ];
    for damage in damages {
        let mut bad = good.clone();
        damage(&mut bad);
        assert!(venue.update_state(&bad).await.is_err());
        assert!(!venue.initialized());
        assert!(venue.directions_num().is_empty());
        assert!(venue.get_token_info().is_empty());
        assert!(venue.bounds(1, 0).is_err());
        assert!(venue.quote(req.clone()).is_err());
        assert!(
            venue
                .generate_swap_instruction(req.clone(), Pubkey::new_unique())
                .is_err()
        );
        venue.update_state(&good).await.unwrap();
        assert!(venue.quote(req.clone()).is_ok());
    }

    // Poll the refresh once, then cancel it while the cache is still pending.
    let mut stalled = good.clone();
    stalled.stalled = true;
    tokio::select! {
        biased;
        _ = venue.update_state(&stalled) => panic!("unexpected refresh completion"),
        _ = std::future::ready(()) => {}
    }
    assert!(!venue.initialized());
    assert!(venue.quote(req).is_err());
}

#[tokio::test]
async fn rejects_invalid_identity_and_unsupported_token_extensions() {
    let good = Cache::load(DYNAMIC);
    let mut pool = good.accounts[0].clone();
    pool.data[144] ^= 1;
    assert!(YourVenue::from_account(&good.keys[0], &pool).is_err());
    assert!(YourVenue::from_account(&good.keys[1], &good.accounts[0]).is_err());
    let venue = good.venue().await;
    assert!(venue.get_token_info()[1].is_token_2022);
    // Fee and hook mints require matching vault extensions. A malformed
    // delegate or an unknown extension also invalidates the refreshed state.
    for (kind, len) in [(1, 108), (12, 31), (14, 64), (4095, 1)] {
        let mut bad = good.clone();
        append_extension(&mut bad.accounts[2], kind, &vec![0; len]);
        let mut refreshed = venue.clone();
        assert!(refreshed.update_state(&bad).await.is_err());
        assert!(!refreshed.initialized());
    }
}

// The DYNAMIC snapshot already has extended Token-2022 mint and vault B
// accounts. Append synthetic records only to the in-memory copies.
fn append_extension(account: &mut Account, kind: u16, body: &[u8]) {
    account.data.extend(kind.to_le_bytes());
    account
        .data
        .extend(u16::try_from(body.len()).unwrap().to_le_bytes());
    account.data.extend_from_slice(body);
}

fn fee_schedule(epoch: u64) -> [u8; 108] {
    // The two optional authorities and mint-wide withheld amount are zero.
    let mut body = [0; 108];
    body[72..80].copy_from_slice(&epoch.to_le_bytes());
    body[80..88].copy_from_slice(&100_000_000u64.to_le_bytes());
    body[88..90].copy_from_slice(&100u16.to_le_bytes());
    body[90..98].copy_from_slice(&(epoch + 1).to_le_bytes());
    body[98..106].copy_from_slice(&1234u64.to_le_bytes());
    body[106..108].copy_from_slice(&250u16.to_le_bytes());
    body
}

#[tokio::test]
async fn delegate_is_visible_and_disabled_hook_needs_no_extra_accounts() {
    let mut cache = Cache::load(DYNAMIC);
    let mut venue = cache.venue().await;
    let user = Pubkey::new_unique();
    let request = cache.request(1, 10_000_000);
    let original = venue
        .generate_swap_instruction(request.clone(), user)
        .unwrap();
    let delegate = Pubkey::new_unique();
    let mut disabled = [0; 64];
    // The authority exists, but the transfer-hook program is unset.
    disabled[..32].copy_from_slice(Pubkey::new_unique().as_ref());
    append_extension(&mut cache.accounts[2], 12, delegate.as_ref());
    append_extension(&mut cache.accounts[2], 14, &disabled);
    append_extension(&mut cache.accounts[4], 15, &[0]);
    venue.update_state(&cache).await.unwrap();
    assert_eq!(
        venue.permanent_delegate(cache.keys[2]).unwrap(),
        Some(delegate)
    );
    assert_eq!(venue.permanent_delegate(cache.keys[1]).unwrap(), None);
    assert!(venue.permanent_delegate(Pubkey::new_unique()).is_err());
    assert_eq!(venue.get_required_pubkeys_for_update().unwrap(), cache.keys);
    assert_eq!(
        venue.generate_swap_instruction(request, user).unwrap(),
        original
    );

    // A vault claiming an in-progress transfer cannot provide a clean snapshot.
    *cache.accounts[4].data.last_mut().unwrap() = 1;
    assert!(venue.update_state(&cache).await.is_err());
    assert!(venue.permanent_delegate(cache.keys[2]).is_err());
}

#[tokio::test]
async fn epoch_refresh_charges_each_actual_transfer_once_in_both_directions() {
    let mut cache = Cache::load(DYNAMIC);
    let ordinary = cache.venue().await;
    let epoch = u64::from_le_bytes(cache.accounts[5].data[16..24].try_into().unwrap());
    append_extension(&mut cache.accounts[2], 1, &fee_schedule(epoch));
    append_extension(&mut cache.accounts[4], 2, &47u64.to_le_bytes());
    let mut venue = ordinary.clone();
    for (now, bps, cap) in [(epoch, 100u16, 100_000_000u64), (epoch + 1, 250, 1234)] {
        cache.accounts[5].data[16..24].copy_from_slice(&now.to_le_bytes());
        venue.update_state(&cache).await.unwrap();
        let info = venue.get_token_info();
        assert_eq!(info[0].transfer_fee, None);
        assert_eq!(info[1].transfer_fee, Some(bps));
        assert_eq!(info[1].maximum_fee, Some(cap));
        let net = |gross: u64| gross - (gross * u64::from(bps)).div_ceil(10_000).min(cap);

        // A -> B: the vault sends B to the destination. A custody route
        // also transfers the resulting balance from the router to the user.
        let buy = cache.request(0, 1_000_000);
        let gross = ordinary.quote(buy.clone()).unwrap().expected_output;
        assert_eq!(
            venue.quote(buy.clone()).unwrap().expected_output,
            net(gross)
        );
        let route = venue.custody_quote(&buy).unwrap();
        assert_eq!(route.leg_in, buy.amount);
        assert_eq!(route.wallet_out, net(net(gross)));

        // B -> A: first charge the wallet-to-router transfer if applicable,
        // then quote the amount actually credited to the AMM vault.
        let sell = cache.request(1, 10_000_001);
        let curve = |n| ordinary.quote(cache.request(1, n)).unwrap().expected_output;
        assert_eq!(
            venue.quote(sell.clone()).unwrap().expected_output,
            curve(net(sell.amount))
        );
        let route = venue.custody_quote(&sell).unwrap();
        assert_eq!(route.leg_in, net(sell.amount));
        assert_eq!(route.wallet_out, curve(net(net(sell.amount))));
    }
}

#[tokio::test]
async fn rejects_invalid_fee_schedules_and_inconsistent_vault_records() {
    let good = Cache::load(DYNAMIC);
    let mut venue = good.venue().await;
    let supply = u64::from_le_bytes(good.accounts[2].data[36..44].try_into().unwrap());
    let balance = u64::from_le_bytes(good.accounts[4].data[64..72].try_into().unwrap());
    let invalid = |field: usize, bytes: &[u8]| {
        let mut body = fee_schedule(1000);
        body[field..field + bytes.len()].copy_from_slice(bytes);
        body
    };
    for (schedule, withheld) in [
        (invalid(88, &10_001u16.to_le_bytes()), 0),
        (invalid(106, &10_001u16.to_le_bytes()), 0),
        (invalid(90, &999u64.to_le_bytes()), 0),
        (fee_schedule(1000), supply - balance + 1),
        (fee_schedule(1000), u64::MAX),
    ] {
        let mut bad = good.clone();
        append_extension(&mut bad.accounts[2], 1, &schedule);
        append_extension(&mut bad.accounts[4], 2, &withheld.to_le_bytes());
        assert!(venue.update_state(&bad).await.is_err());
        assert!(!venue.initialized());
        assert!(venue.custody_quote(&bad.request(1, 10_000_001)).is_err());
    }
    for (kind, size) in [(2, 8), (15, 1)] {
        let mut bad = good.clone();
        append_extension(&mut bad.accounts[4], kind, &vec![0; size]);
        assert!(venue.update_state(&bad).await.is_err());
    }
}

#[tokio::test]
async fn activation_uses_the_selected_clock_and_virtual_reserves_cannot_pay() {
    for (by_time, offset) in [(0, 0), (1, 32)] {
        let mut cache = Cache::load(SINGLE);
        let now = u64::from_le_bytes(
            cache.accounts[5].data[offset..offset + 8]
                .try_into()
                .unwrap(),
        );
        cache.accounts[0].data[13] = by_time;
        cache.accounts[0].data[320..328].copy_from_slice(&(now + 1).to_le_bytes());
        let mut venue = cache.venue().await;
        assert!(venue.directions_num().is_empty());
        assert!(venue.quote(cache.request(1, 1_000_000)).is_err());
        cache.accounts[5].data[offset..offset + 8].copy_from_slice(&(now + 1).to_le_bytes());
        venue.update_state(&cache).await.unwrap();
        assert_eq!(venue.directions_num(), [(0, 1), (1, 0)]);
        cache.accounts[0].data[184..192].fill(0); // no real B reserve
        venue.update_state(&cache).await.unwrap();
        assert_eq!(venue.directions_num(), [(1, 0)]);
        assert!(venue.quote(cache.request(0, 1_000_000)).is_err());
        assert!(venue.quote(cache.request(1, 1_000_000)).is_ok());
    }
}

#[tokio::test]
async fn rejects_bad_requests_and_enforces_the_callers_floor() {
    let cache = Cache::load(SINGLE);
    let venue = cache.venue().await;
    let req = cache.request(0, 1_000_000);
    let user = Pubkey::new_unique();
    let quote = venue.quote(req.clone()).unwrap().expected_output;
    let swap = |min| venue.swap_with_minimum(req.clone(), user, min);
    assert!(swap(0).is_err());
    assert!(swap(quote + 1).is_err());
    assert_eq!(
        &swap(quote - 1).unwrap().data[10..18],
        &(quote - 1).to_le_bytes()
    );
    assert!(venue.bounds(0, 0).is_err());
    assert!(venue.bounds(2, 0).is_err());
    assert!(
        venue
            .generate_swap_instruction(req.clone(), cache.keys[0])
            .is_err()
    );
    for bad in [
        QuoteRequest {
            input_mint: req.output_mint,
            ..req.clone()
        },
        QuoteRequest {
            output_mint: Pubkey::new_unique(),
            ..req.clone()
        },
        QuoteRequest {
            swap_type: SwapType::ExactOut,
            ..req
        },
    ] {
        assert!(venue.quote(bad.clone()).is_err());
        assert!(venue.generate_swap_instruction(bad, user).is_err());
    }
}
