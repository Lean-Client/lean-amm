use anchor_lang::{prelude::*, solana_program::instruction::Instruction};

use crate::error::TemplateError;

pub const PROGRAM: Pubkey = pubkey!("E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs");

/// Forward the signed leg floor even when the router infers the actual
/// debit from its token balance. The production router must separately
/// enforce the user's minimum net credit across the entire route.
pub fn swap(
    zero_for_one: bool,
    minimum_out: u64,
    amount_in: u64,
    account_metas: &[AccountMeta],
) -> Result<Vec<Instruction>> {
    require!(
        amount_in > 0 && minimum_out > 0,
        TemplateError::InvalidSwapInput
    );
    // Signer, pool, authority, mints in/out, vaults in/out, user accounts
    // in/out, token programs in/out. The two program keys may coincide.
    require!(account_metas.len() == 11, TemplateError::InvalidSwapInput);
    require!(account_metas[0].is_signer, TemplateError::InvalidSwapInput);
    require!(
        account_metas[1].is_writable && account_metas[5..=8].iter().all(|meta| meta.is_writable),
        TemplateError::InvalidSwapInput
    );

    let mut data = vec![0; 20];
    data[0] = 3; // Swap
    data[1] = u8::from(!zero_for_one); // A -> B = 0, B -> A = 1
    data[2..10].copy_from_slice(&amount_in.to_le_bytes());
    data[10..18].copy_from_slice(&minimum_out.to_le_bytes());
    // Bytes 18 and 19 count extra transfer accounts. Neither side uses any.

    Ok(vec![Instruction {
        program_id: PROGRAM,
        accounts: account_metas.to_vec(),
        data,
    }])
}
