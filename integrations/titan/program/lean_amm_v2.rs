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
    Ok(vec![with_hooks(
        zero_for_one,
        minimum_out,
        amount_in,
        account_metas,
        [0, 0],
    )?])
}

pub(super) fn with_hooks(
    zero_for_one: bool,
    minimum_out: u64,
    amount_in: u64,
    account_metas: &[AccountMeta],
    counts: [u8; 2],
) -> Result<Instruction> {
    require!(
        amount_in > 0 && minimum_out > 0,
        TemplateError::InvalidSwapInput
    );
    // Signer, pool, authority, mints in/out, vaults in/out, user accounts
    // in/out, token programs in/out. The two program keys may coincide.
    require!(
        counts.iter().all(|n| matches!(*n, 0 | 2..=8))
            && account_metas.len() == 11 + usize::from(counts[0]) + usize::from(counts[1])
            && account_metas[11..]
                .iter()
                .all(|m| !m.is_signer && !m.is_writable),
        TemplateError::InvalidSwapInput
    );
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
    data[18..20].copy_from_slice(&counts);

    Ok(Instruction {
        program_id: PROGRAM,
        accounts: account_metas.to_vec(),
        data,
    })
}
