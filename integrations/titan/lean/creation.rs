//! Lean AMM v2 CreatePool discovery. The instruction layout is defined in
//! LeanAmmV2/Program.lean (createPool and fundPool).

use solana_pubkey::Pubkey;

use super::PROGRAM;
use crate::trading_venue::{
    protocol::PoolProtocol,
    token_info::{TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID},
    venue_creation::{ParsedInstruction, PoolCreation},
};

/// Pass the flattened instructions of a successful transaction, including
/// inner calls. Fair Launch settlement invokes the same CreatePool by CPI.
/// Discovery identifies candidate pools. Account loading validates the pool
/// state and determines whether its token extensions are routable.
pub fn parse_pool_creations(instructions: &[ParsedInstruction]) -> Vec<PoolCreation> {
    instructions.iter().filter_map(parse_create).collect()
}

fn parse_create(ix: &ParsedInstruction) -> Option<PoolCreation> {
    let d = &ix.data;
    if ix.program_id != PROGRAM || d.len() < 96 || d[0] != 0 {
        return None;
    }

    // Creator, pool, authority, A/B mints, A/B vaults, position, NFT mint
    // and account, A/B funding accounts, SPL Token, token programs A and B.
    // Each transfer may append a separate list of transfer-hook accounts.
    let a = &ix.accounts;
    if a.len() != 15 + usize::from(d[6]) + usize::from(d[7])
        || a[12] != TOKEN_PROGRAM_ID
        || a[13..15]
            .iter()
            .any(|p| *p != TOKEN_PROGRAM_ID && *p != TOKEN_2022_PROGRAM_ID)
    {
        return None;
    }
    // Only the token program slots and hook extras may repeat earlier keys.
    for (i, key) in a[..13].iter().enumerate() {
        if a[..i].contains(key) || (i < 12 && a[13..15].contains(key)) {
            return None;
        }
    }
    if a[1..7]
        .iter()
        .any(|key| *key == Pubkey::default() || *key == PROGRAM || *key == TOKEN_2022_PROGRAM_ID)
    {
        return None;
    }

    // A single-sided launch may send zero on either leg. The program skips
    // that transfer and bounds extras only on transfers it actually invokes.
    let send_a = d[64..72] != [0; 8];
    let send_b = d[72..80] != [0; 8];
    if (!send_a && !send_b) || (send_a && d[6] > 8) || (send_b && d[7] > 8) {
        return None;
    }

    // The pool is an independently allocated account. Its authority is a PDA
    // derived with the supplied bump, which need not be the canonical one.
    let pool = a[1];
    let auth =
        Pubkey::create_program_address(&[b"auth", pool.as_ref(), &d[1..2]], &PROGRAM).ok()?;
    if auth != a[2] {
        return None;
    }
    Some(PoolCreation {
        protocol: PoolProtocol::LeanAmmV2,
        pool,
        mints: vec![a[3], a[4]],
    })
}
