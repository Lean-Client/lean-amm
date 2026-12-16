//! Single-hop Lean settlement for mints requiring transfer-aware custody.
//! All four token accounts are pre-created. Withheld fees can prevent closing
//! an otherwise empty Token-2022 ATA at the end of a route.
use super::lean_amm_v2;
use crate::{
    error::TemplateError,
    instructions::SwapRouteV3,
    state::{SwapSpecInputV2, TitanPda, Venue},
};
use anchor_lang::{
    prelude::*,
    solana_program::{instruction::Instruction, program::invoke_signed},
};
use anchor_spl::{token, token_2022};

fn quantity(account: &AccountInfo, mint: &AccountInfo, owner: &Pubkey) -> Result<u64> {
    let d = account.try_borrow_data()?;
    require!(
        account.owner == mint.owner
            && d.len() >= 165
            && d[..32] == mint.key.to_bytes()
            && d[32..64] == owner.to_bytes()
            && d[108] == 1,
        TemplateError::InvalidAccountData
    );
    Ok(u64::from_le_bytes(
        d[64..72]
            .try_into()
            .map_err(|_| TemplateError::InvalidAccountData)?,
    ))
}

/// Anchor's transfer_checked wrapper does not forward arbitrary hook accounts.
/// Both token programs share the same TransferChecked wire layout.
fn transfer<'info>(
    accounts: [&AccountInfo<'info>; 4],
    amount: u64,
    extras: &[AccountInfo<'info>],
    seeds: &[&[&[u8]]],
) -> Result<()> {
    let [from, mint, to, authority] = accounts;
    let decimals = *mint
        .try_borrow_data()?
        .get(44)
        .ok_or(TemplateError::InvalidAccountData)?;
    require!(
        amount > 0 && (extras.is_empty() || mint.owner == &token_2022::ID),
        TemplateError::InvalidSwapInput
    );
    let mut metas = vec![
        AccountMeta::new(*from.key, false),
        AccountMeta::new_readonly(*mint.key, false),
        AccountMeta::new(*to.key, false),
        AccountMeta::new_readonly(*authority.key, true),
    ];
    let mut infos = vec![from.clone(), mint.clone(), to.clone(), authority.clone()];
    for a in extras {
        metas.push(AccountMeta::new_readonly(*a.key, false));
        infos.push(a.clone());
    }
    let mut data = vec![12];
    data.extend_from_slice(&amount.to_le_bytes());
    data.push(decimals);
    let ix = Instruction {
        program_id: *mint.owner,
        accounts: metas,
        data,
    };
    invoke_signed(&ix, &infos, seeds)?;
    Ok(())
}

pub fn execute<'info>(
    vault: &SwapRouteV3<'info>,
    remaining: &[AccountInfo<'info>],
    amount: u64,
    spec: &SwapSpecInputV2,
) -> Result<()> {
    let Venue::LeanAmmV2Extended {
        zero_for_one,
        minimum_out,
        wallet_minimum,
        hook_counts,
    } = spec.venue
    else {
        return err!(TemplateError::InvalidSwapInput);
    };
    let [a, b, c, d] = hook_counts.map(usize::from);
    require!(
        spec.from == 0
            && spec.to == 1
            && spec.weight_nanos == 1_000_000_000
            && wallet_minimum > 0
            && minimum_out >= wallet_minimum
            && hook_counts.iter().all(|n| matches!(*n, 0 | 2..=8))
            && usize::from(spec.n_accounts) == 12 + a + b + c + d
            && remaining.len() == 4 + usize::from(spec.n_accounts),
        TemplateError::InvalidSwapInput
    );
    // The counts above fully delimit the four transfer lists and program id.
    let (input, output, mi, mo) = (&remaining[0], &remaining[1], &remaining[2], &remaining[3]);
    let leg = &remaining[4..];
    let router = vault.titan_pda.key();
    let user = vault.user.key();
    require!(
        mi.key != mo.key
            && [token::ID, token_2022::ID].contains(mi.owner)
            && [token::ID, token_2022::ID].contains(mo.owner)
            && leg[0].key == &router
            && leg[3].key == mi.key
            && leg[4].key == mo.key
            && leg[7].key == input.key
            && leg[8].key == output.key
            && leg[9].key == mi.owner
            && leg[10].key == mo.owner
            && leg[leg.len() - 1].key == &lean_amm_v2::PROGRAM,
        TemplateError::InvalidSwapInput
    );
    for extra in &leg[11..leg.len() - 1] {
        // A transaction-wide privilege promotion must also fail on chain.
        require!(
            !extra.is_writable
                && !extra.is_signer
                && extra.key != &router
                && !leg[..11].iter().any(|k| k.key == extra.key),
            TemplateError::InvalidSwapInput
        );
    }
    let input_before = quantity(input, mi, &router)?;
    let output_before = quantity(output, mo, &router)?;
    let wallet_before = quantity(&vault.output_token_account, mo, &user)?;
    let debit_before = quantity(&vault.input_token_account, mi, &user)?;
    let inner = 11 + a + b;
    transfer(
        [&vault.input_token_account, mi, input, &vault.user],
        amount,
        &leg[inner..inner + c],
        &[],
    )?;
    let actual = quantity(input, mi, &router)?
        .checked_sub(input_before)
        .ok_or(TemplateError::InvalidAccountData)?;
    let seeds: &[&[&[u8]]] = &[&[TitanPda::SEED, &[vault.titan_pda.bump]]];
    let metas: Vec<_> = leg[..inner]
        .iter()
        .enumerate()
        .map(|(i, info)| AccountMeta {
            pubkey: *info.key,
            is_signer: i == 0,
            is_writable: matches!(i, 1 | 5..=8),
        })
        .collect();
    let ix = lean_amm_v2::with_hooks(
        zero_for_one,
        minimum_out,
        actual,
        &metas,
        [a as u8, b as u8],
    )?;
    invoke_signed(&ix, leg, seeds)?;

    let credit = quantity(output, mo, &router)?
        .checked_sub(output_before)
        .ok_or(TemplateError::InvalidAccountData)?;
    require!(credit >= minimum_out, TemplateError::InvalidSwapInput);
    transfer(
        [
            output,
            mo,
            &vault.output_token_account,
            &vault.titan_pda.to_account_info(),
        ],
        credit,
        &leg[inner + c..inner + c + d],
        seeds,
    )?;
    require!(
        quantity(input, mi, &router)? == input_before
            && quantity(output, mo, &router)? == output_before
            && debit_before.checked_sub(quantity(&vault.input_token_account, mi, &user)?)
                == Some(amount)
            && quantity(&vault.output_token_account, mo, &user)?
                .checked_sub(wallet_before)
                .is_some_and(|net| net >= wallet_minimum),
        TemplateError::ReservedBalanceViolation
    );
    Ok(())
}
