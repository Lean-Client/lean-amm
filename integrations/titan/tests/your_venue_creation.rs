//! Offline CreatePool fixtures. These are decompiled mainnet instructions,
//! including all original accounts and the complete 96-byte payloads.

use solana_pubkey::{Pubkey, pubkey};
use titan_integration_template::{
    trading_venue::{
        protocol::PoolProtocol,
        venue_creation::{ParsedInstruction, PoolCreation},
    },
    your_venue::parse_pool_creations,
};

const AMM: Pubkey = pubkey!("E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs");
const SPL: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const WSOL: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
const POOL_1: Pubkey = pubkey!("5CANgpGV7RjsK9SfdyLBJWL8SGpHSt4GBd1DW15xFxof");
const MINT_1: Pubkey = pubkey!("4FTxS9qjfSmkchgDeXpXPEaum3VbGm7x9fqm2z2TwFfh");
const POOL_2: Pubkey = pubkey!("8fjnvoBMBbhbn2p2mgGiDCFA3XqP9Nc7ESKTEQ6Jb3RX");
const MINT_2: Pubkey = pubkey!("7HaEjhEbuwvtFmXMQCPAFzUDztnGkRkA3GLpapTYf2Ti");

// Finalized slot 481355831, v1, top-level instruction 14 (zero-based).
// https://explorer.solana.com/tx/gGao6o7UPjP21UBvYrUFWhcTHeQ3Y7xk8DkAiiyHGokyQrSViUnWhGNqPZVw4cTezyeppzPm8ygWXYA6pDah6hs
fn single_sided() -> ParsedInstruction {
    let mut data = vec![0; 96];
    data[..4].copy_from_slice(&[0, 254, 2, 1]);
    data[8..16].copy_from_slice(&10_000_000u64.to_le_bytes());
    data[56..64].copy_from_slice(&87_336_891_178u64.to_le_bytes());
    data[64..72].copy_from_slice(&1_000_000_000_000_000u64.to_le_bytes());
    ParsedInstruction {
        program_id: AMM,
        accounts: vec![
            pubkey!("HmEKhXfjSGrcFBDvm4Zrd5pXXjLKn8mfxhLRpyQy9bND"),
            POOL_1,
            pubkey!("HAJWvjoSce9zR7d4ToUUnmGrwG7m1b4T1wvz6KzzcYZc"),
            MINT_1,
            WSOL,
            pubkey!("78eMtUVtrr6bgZXVF8zk86kEz2yiNhoH1jL7nAXKpUhF"),
            pubkey!("2VEfwJ48zRC4yDQfereeVJwA1LfMLMskTEXoZoh7LakQ"),
            pubkey!("6U8XmxQzHBTzXLywdDc7mAKptCQcohwapaNvU1eLDP9v"),
            pubkey!("9ygKWVRNGBJd3jnJWcc8fa5XLZ5hVTjAksesThXDYfxa"),
            pubkey!("Fg7J3qH243pa9fKPs8iF7xjhP2X92oCoRUv2KuNcKhpG"),
            pubkey!("6XZyEHfbtnDz6BTBeMjMEchReUYAPqqvsjQJwjDgP7zb"),
            pubkey!("BXX1bmHfLKuAo19eCLfVSJYr9itLeZ6uic1kVoXdEszG"),
            SPL,
            SPL,
            SPL,
        ],
        data,
    }
}

// Finalized slot 481340393, legacy, top-level instruction 10 (zero-based).
// https://explorer.solana.com/tx/3rD4YisKUQZ1zUwt3Qo4YhBmUYncjjXDrhVDkimZ93wcRkCccXKW8Sb5vCUNiZ81uJw7jL9fPhXaZjFq81gcwWo5
fn token_2022_pair() -> ParsedInstruction {
    let mut data = vec![0; 96];
    data[..6].copy_from_slice(&[0, 253, 2, 0, 0, 1]);
    data[8..16].copy_from_slice(&10_000_000u64.to_le_bytes());
    data[64..72].copy_from_slice(&1_210_000_000u64.to_le_bytes());
    data[72..80].copy_from_slice(&100_000_000_000u64.to_le_bytes());
    data[82..84].copy_from_slice(&30u16.to_le_bytes());
    data[84..86].copy_from_slice(&120u16.to_le_bytes());
    data[86..88].copy_from_slice(&5_000u16.to_le_bytes());
    data[88..92].copy_from_slice(&100_000u32.to_le_bytes());
    data[92..96].copy_from_slice(&10_000u32.to_le_bytes());
    ParsedInstruction {
        program_id: AMM,
        accounts: vec![
            pubkey!("9xaQ3jPuaRC5KaNkov7Lw6Bq1gKjRp4wD67v6pK1MdK1"),
            POOL_2,
            pubkey!("4X7FHoByCaPqUXA7kcVTcmeQN1vYX8RcvDoER3HdyixR"),
            WSOL,
            MINT_2,
            pubkey!("J4PUdWV2qP4pTEocQXDDE5ZBY8a8YC6hwni1Y9t3NPmh"),
            pubkey!("9W9iKVYxa5fArA2AxBYtPayskdkGzRXi5vtQLXniY95X"),
            pubkey!("85sRFFkk4cyz7PeERVSX5RundhMLRkWfnDk3gY9TJxwq"),
            pubkey!("EDWVkwBvh2XFkJ2nntNLPYZF6k82CzrPkzTXHpU6DW6U"),
            pubkey!("34mf7aFJPi1QJsFTXW6Bggtmky42ZVnXMqQDe45zWgfe"),
            pubkey!("2UJdHCKJhnfkw4ufdf8y8KadzyEMA3DuoGGT5wAseuLf"),
            pubkey!("BuHFxf4CHWajvDcxX8Uv4jHyag56wxmkUFGnq8UURC17"),
            SPL,
            SPL,
            TOKEN_2022,
        ],
        data,
    }
}

fn expected(pool: Pubkey, a: Pubkey, b: Pubkey) -> PoolCreation {
    PoolCreation {
        protocol: PoolProtocol::LeanAmmV2,
        pool,
        mints: vec![a, b],
    }
}

#[test]
fn parses_mainnet_creations_in_instruction_order() {
    let mut swap = single_sided();
    swap.data = vec![3; 20];
    assert_eq!(
        parse_pool_creations(&[single_sided(), swap, token_2022_pair()]),
        vec![
            expected(POOL_1, MINT_1, WSOL),
            expected(POOL_2, WSOL, MINT_2)
        ]
    );
}

#[test]
fn recognizes_flattened_cpi_with_hook_accounts() {
    // Synthetic Fair Launch shape using the extended-quote program and its
    // signer seeds. The AMM receives two extra accounts for the quote hook.
    let fair_launch = pubkey!("3c9LT6hB32ddjXBZTsYM5rRKK2A3s7YCTCz8VtDYYtKU");
    let sale = Pubkey::new_unique();
    let quote = Pubkey::new_unique();
    let mut inner = token_2022_pair();
    inner.accounts[0] = Pubkey::find_program_address(&[b"auth", sale.as_ref()], &fair_launch).0;
    inner.accounts[3] = MINT_1;
    inner.accounts[4] = quote;
    inner.data[7] = 2;
    inner
        .accounts
        .extend([Pubkey::new_unique(), Pubkey::new_unique()]);
    let mut outer = inner.clone();
    outer.program_id = fair_launch;
    assert_eq!(
        parse_pool_creations(&[outer, inner]),
        vec![expected(POOL_2, MINT_1, quote)]
    );
}

#[test]
fn accepts_a_valid_noncanonical_bump_and_trailing_data() {
    let mut ix = single_sided();
    let (bump, auth) = (0..ix.data[1])
        .find_map(|b| {
            Pubkey::create_program_address(&[b"auth", POOL_1.as_ref(), &[b]], &AMM)
                .ok()
                .map(|p| (b, p))
        })
        .unwrap();
    ix.data[1] = bump;
    ix.accounts[2] = auth;
    ix.data.push(0);
    assert_eq!(
        parse_pool_creations(&[ix]),
        vec![expected(POOL_1, MINT_1, WSOL)]
    );
}

#[test]
fn ignores_malformed_and_unrelated_instructions() {
    let invalid = |modify: fn(&mut ParsedInstruction)| {
        let mut ix = single_sided();
        modify(&mut ix);
        assert!(parse_pool_creations(&[ix]).is_empty());
    };
    invalid(|ix| ix.program_id = SPL);
    invalid(|ix| ix.data.clear());
    invalid(|ix| ix.data.truncate(95));
    invalid(|ix| ix.data[0] = 8);
    invalid(|ix| ix.data[1] ^= 1);
    invalid(|ix| ix.data[6] = 1);
    invalid(|ix| ix.data[64..80].fill(0));
    invalid(|ix| ix.accounts.truncate(14));
    invalid(|ix| ix.accounts.push(SPL));
    invalid(|ix| ix.accounts[2] = Pubkey::new_unique());
    invalid(|ix| ix.accounts[3] = WSOL);
    invalid(|ix| ix.accounts[12] = TOKEN_2022);
    invalid(|ix| ix.accounts[14] = Pubkey::new_unique());
    invalid(|ix| {
        ix.data[6] = 9;
        ix.accounts.extend([SPL; 9]);
    });
}
