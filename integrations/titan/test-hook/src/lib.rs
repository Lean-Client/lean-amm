//! LiteSVM fixture only. Reject a sentinel transfer to test atomic rollback.
use solana_account_info::AccountInfo;
use solana_msg::msg;
use solana_program_entrypoint::{entrypoint, ProgramResult};
use solana_program_error::ProgramError;
use solana_pubkey::Pubkey;
use spl_token_2022_interface::{
    check_program_account,
    extension::{
        transfer_hook::{get_program_id, TransferHookAccount},
        BaseStateWithExtensions, StateWithExtensions,
    },
    state::{Account, Mint},
};
use spl_transfer_hook_interface::{
    get_extra_account_metas_address, instruction::TransferHookInstruction,
};

const FIXTURE_ID: Pubkey = Pubkey::new_from_array([83; 32]);
const EXTRA: Pubkey = Pubkey::new_from_array([42; 32]);
const REJECT_AMOUNT: u64 = 777_777;

entrypoint!(process);

fn check_transferring(info: &AccountInfo, mint: &Pubkey) -> ProgramResult {
    check_program_account(info.owner)?;
    let data = info.try_borrow_data()?;
    let token = StateWithExtensions::<Account>::unpack(&data)?;
    let flag = token.get_extension::<TransferHookAccount>()?;
    if token.base.mint != *mint || !bool::from(flag.transferring) {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(())
}

fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if program_id != &FIXTURE_ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if data.len() != 16 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let TransferHookInstruction::Execute { amount } = TransferHookInstruction::unpack(data)? else {
        return Err(ProgramError::InvalidInstructionData);
    };
    let [source, mint, destination, _authority, list, extra] = accounts else {
        return Err(ProgramError::InvalidArgument);
    };
    if accounts.iter().any(|a| a.is_signer || a.is_writable)
        || extra.key != &EXTRA
        || list.owner != program_id
        || *list.key != get_extra_account_metas_address(mint.key, program_id)
    {
        return Err(ProgramError::InvalidArgument);
    }
    check_program_account(mint.owner)?;
    let mint_data = mint.try_borrow_data()?;
    let state = StateWithExtensions::<Mint>::unpack(&mint_data)?;
    if get_program_id(&state) != Some(*program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    check_transferring(source, mint.key)?;
    check_transferring(destination, mint.key)?;
    if amount == REJECT_AMOUNT {
        return Err(ProgramError::Custom(REJECT_AMOUNT as u32));
    }
    msg!("Lean test hook executed");
    Ok(())
}
