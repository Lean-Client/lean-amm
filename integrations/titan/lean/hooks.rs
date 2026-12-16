//! Resolve the read-only, amount-independent subset of SPL transfer hooks.
//! Parse the Execute TLV on refresh. Resolve keys separately for each token
//! transfer, since its source, destination and authority can all change.
use super::{PROGRAM, state::Result};
use crate::trading_venue::{
    error::TradingVenueError as Error,
    token_info::{TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID},
};
use solana_account::Account;
use solana_instruction::AccountMeta;
use solana_pubkey::Pubkey;
use solana_sdk_ids::{bpf_loader, bpf_loader_upgradeable, compute_budget, sysvar};

const EXECUTE: [u8; 8] = [105, 37, 101, 197, 75, 251, 102, 26];
const MAX_ENTRIES: usize = 6; // Lean accepts eight, including program and list.

fn invalid() -> Error {
    Error::InvalidMint("malformed or unsupported transfer hook".into())
}

fn reserved(key: Pubkey) -> bool {
    [
        Pubkey::default(),
        PROGRAM,
        TOKEN_PROGRAM_ID,
        TOKEN_2022_PROGRAM_ID,
        spl_associated_token_account::ID,
        compute_budget::ID,
        bpf_loader::ID,
        bpf_loader_upgradeable::ID,
        sysvar::clock::ID,
    ]
    .contains(&key)
}

/// A failed derivation returns the reserved system address, rejected in load.
pub(super) fn list_address(mint: Pubkey, program: Pubkey) -> Pubkey {
    Pubkey::try_find_program_address(&[b"extra-account-metas", mint.as_ref()], &program)
        .map(|(key, _)| key)
        .unwrap_or_default()
}

#[derive(Clone)]
enum Seed {
    Literal(Vec<u8>),
    Account(usize),
}

#[derive(Clone)]
enum Entry {
    Static(Pubkey),
    Derived(Vec<Seed>),
}

fn parse_seeds(mut data: &[u8], index: usize) -> Result<Vec<Seed>> {
    let mut seeds = Vec::new();
    while !data.is_empty() && data[0] != 0 {
        // One seed slot is needed for the PDA bump.
        if seeds.len() >= 15 || data.len() < 2 {
            return Err(invalid());
        }
        let kind = data[0];
        let arg = usize::from(data[1]);
        data = &data[2..];
        match kind {
            1 if arg > 0 && arg <= data.len() => {
                seeds.push(Seed::Literal(data[..arg].to_vec()));
                data = &data[arg..];
            }
            // Four transfer keys, validation PDA and earlier entries only.
            3 if arg < 5 + index => seeds.push(Seed::Account(arg)),
            _ => return Err(invalid()),
        }
    }
    if seeds.is_empty() || data.iter().any(|&x| x != 0) {
        return Err(invalid());
    }
    Ok(seeds)
}

#[derive(Clone)]
pub(super) struct Hook {
    mint: Pubkey,
    program: Pubkey,
    list: Pubkey,
    entries: Vec<Entry>,
}

impl Hook {
    /// Caller fetches the executable and list at program and list_address
    /// respectively, from the same bank as the mint.
    pub(super) fn load(
        mint: Pubkey,
        program: Pubkey,
        executable: &Account,
        list: &Account,
    ) -> Result<Self> {
        let address = list_address(mint, program);
        if !executable.executable
            || ![bpf_loader::ID, bpf_loader_upgradeable::ID].contains(&executable.owner)
            || list.executable
            || list.owner != program
            || reserved(program)
            || reserved(address)
            || program == mint
            || [program, mint].contains(&address)
        {
            return Err(invalid());
        }
        // One Execute entry: 8-byte discriminator, TLV byte length, item
        // count, then 35-byte ExtraAccountMeta records. No trailing entries.
        let d = &list.data;
        if d.len() < 16 || d[..8] != EXECUTE {
            return Err(invalid());
        }
        let len = u32::from_le_bytes(d[8..12].try_into().map_err(|_| invalid())?) as usize;
        let count = u32::from_le_bytes(d[12..16].try_into().map_err(|_| invalid())?) as usize;
        if count > MAX_ENTRIES || len != 4 + 35 * count || d.len() != 12 + len {
            return Err(invalid());
        }
        let mut entries = Vec::with_capacity(count);
        for (i, row) in d[16..].chunks_exact(35).enumerate() {
            if row[33] != 0 || row[34] != 0 {
                return Err(invalid()); // signer or writable
            }
            let config = &row[1..33];
            entries.push(match row[0] {
                0 => {
                    let key = Pubkey::new_from_array(config.try_into().map_err(|_| invalid())?);
                    if reserved(key) || [mint, program, address].contains(&key) {
                        return Err(invalid());
                    }
                    Entry::Static(key)
                }
                1 => Entry::Derived(parse_seeds(config, i)?),
                _ => return Err(invalid()), // external program or data-dependent key
            });
        }
        Ok(Self {
            mint,
            program,
            list: address,
            entries,
        })
    }

    /// Return TransferChecked extras in SPL off-chain order. The Execute
    /// instruction itself puts the validation PDA at index 4 for seed lookup.
    pub(super) fn resolve(
        &self,
        source: Pubkey,
        destination: Pubkey,
        authority: Pubkey,
        forbidden: &[Pubkey],
    ) -> Result<Vec<AccountMeta>> {
        let mut keys = vec![source, self.mint, destination, authority, self.list];
        if forbidden.contains(&self.program)
            || forbidden.contains(&self.list)
            || keys[..4]
                .iter()
                .any(|key| *key == self.program || *key == self.list)
        {
            return Err(invalid());
        }
        let mut metas = Vec::with_capacity(self.entries.len() + 2);
        for entry in &self.entries {
            let key = match entry {
                Entry::Static(key) => *key,
                Entry::Derived(seeds) => {
                    let parts: Vec<&[u8]> = seeds
                        .iter()
                        .map(|seed| match seed {
                            Seed::Literal(bytes) => bytes.as_slice(),
                            // parse_seeds checks this against the preceding keys.
                            Seed::Account(i) => keys[*i].as_ref(),
                        })
                        .collect();
                    Pubkey::try_find_program_address(&parts, &self.program)
                        .ok_or_else(invalid)?
                        .0
                }
            };
            if key == self.program
                || reserved(key)
                || keys.contains(&key)
                || forbidden.contains(&key)
            {
                return Err(invalid());
            }
            keys.push(key);
            metas.push(AccountMeta::new_readonly(key, false));
        }
        metas.push(AccountMeta::new_readonly(self.program, false));
        metas.push(AccountMeta::new_readonly(self.list, false));
        Ok(metas)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use spl_token_2022::offchain::create_transfer_checked_instruction_with_extra_metas;

    const MINT: Pubkey = Pubkey::new_from_array([41; 32]);
    const HOOK: Pubkey = Pubkey::new_from_array([42; 32]);

    fn executable() -> Account {
        Account {
            owner: bpf_loader_upgradeable::ID,
            executable: true,
            ..Account::default()
        }
    }

    fn list(entries: &[[u8; 35]]) -> Account {
        let n = entries.len() as u32;
        let mut data = EXECUTE.to_vec();
        data.extend((4 + 35 * n).to_le_bytes());
        data.extend(n.to_le_bytes());
        for row in entries {
            data.extend(row);
        }
        Account {
            owner: HOOK,
            data,
            ..Account::default()
        }
    }

    fn derived(seeds: &[u8]) -> [u8; 35] {
        let mut row = [0; 35];
        row[0] = 1;
        row[1..1 + seeds.len()].copy_from_slice(seeds);
        row
    }

    fn fixed(key: Pubkey) -> [u8; 35] {
        let mut row = [0; 35];
        row[1..33].copy_from_slice(key.as_ref());
        row
    }

    fn load(list: &Account) -> Result<Hook> {
        Hook::load(MINT, HOOK, &executable(), list)
    }

    #[tokio::test]
    async fn matches_spl_resolution_for_different_transfer_endpoints() {
        let address = list_address(MINT, HOOK);
        let list = list(&[
            fixed(Pubkey::new_unique()),
            derived(&[1, 2, b'i', b'd', 3, 0, 3, 1, 3, 2, 3, 3, 3, 4, 3, 5]),
            derived(&[3, 6]),
        ]);
        let hook = load(&list).unwrap();
        // Initialized mint with a single TransferHook extension.
        let mut mint = vec![0; 234];
        mint[44] = 6;
        mint[45] = 1;
        mint[165..170].copy_from_slice(&[1, 14, 0, 64, 0]);
        mint[202..234].copy_from_slice(HOOK.as_ref());
        let source = Pubkey::new_unique();
        let destination = Pubkey::new_unique();
        let mut previous = None;
        for (from, to) in [(source, destination), (destination, source)] {
            let authority = Pubkey::new_unique();
            let extras = hook.resolve(from, to, authority, &[]).unwrap();
            let ix = create_transfer_checked_instruction_with_extra_metas(
                &TOKEN_2022_PROGRAM_ID,
                &from,
                &MINT,
                &to,
                &authority,
                &[],
                123,
                6,
                |key| {
                    std::future::ready(Ok(if key == MINT {
                        Some(mint.clone())
                    } else if key == address {
                        Some(list.data.clone())
                    } else {
                        None
                    }))
                },
            )
            .await
            .unwrap();
            assert_eq!(&ix.accounts[4..], extras.as_slice());
            assert_eq!(extras.len(), 5);
            assert!(extras.iter().all(|m| !m.is_writable && !m.is_signer));
            assert_ne!(previous.replace(extras[1].pubkey), Some(extras[1].pubkey));
            assert!(
                hook.resolve(from, to, authority, &[extras[1].pubkey])
                    .is_err()
            );
        }
    }

    #[test]
    fn zero_through_six_descriptors_fit_the_native_limit() {
        let src = Pubkey::new_unique();
        let dst = Pubkey::new_unique();
        let auth = Pubkey::new_unique();
        let mut entries = vec![];
        for count in 0..=6 {
            let hook = load(&list(&entries)).unwrap();
            let metas = hook.resolve(src, dst, auth, &[]).unwrap();
            assert_eq!(metas.len(), count + 2);
            assert_eq!(metas[count].pubkey, HOOK);
            assert_eq!(metas[count + 1].pubkey, list_address(MINT, HOOK));
            entries.push(fixed(Pubkey::new_unique()));
        }
        assert!(load(&list(&entries)).is_err());
    }

    #[test]
    fn rejects_untrusted_programs_and_malformed_lists() {
        let good = list(&[fixed(Pubkey::new_unique())]);
        let mut program = executable();
        program.executable = false;
        assert!(Hook::load(MINT, HOOK, &program, &good).is_err());
        program.executable = true;
        program.owner = Pubkey::default();
        assert!(Hook::load(MINT, HOOK, &program, &good).is_err());
        for length in 0..good.data.len() {
            let mut bad = good.clone();
            bad.data.truncate(length);
            assert!(load(&bad).is_err());
        }
        for pos in [0, 8, 12, 16, 49, 50] {
            let mut bad = good.clone();
            bad.data[pos] = 255;
            assert!(load(&bad).is_err());
        }
        let mut bad = good.clone();
        bad.data.push(0);
        assert!(load(&bad).is_err());
        bad = good.clone();
        bad.executable = true;
        assert!(load(&bad).is_err());
        bad = good;
        bad.owner = Pubkey::new_unique();
        assert!(load(&bad).is_err());
    }

    #[test]
    fn rejects_unstable_seeds_and_privilege_or_account_aliases() {
        let src = Pubkey::new_unique();
        let dst = Pubkey::new_unique();
        let auth = Pubkey::new_unique();
        for row in [
            derived(&[]),
            derived(&[1, 31]),
            derived(&[1, 0]),
            derived(&[3, 0, 0, 3, 1]),
            derived(&[3, 0].repeat(16)),
            derived(&[2, 8, 8]),
            derived(&[4, 0, 0, 8]),
            derived(&[3, 5]),
            fixed(HOOK),
            fixed(MINT),
            fixed(list_address(MINT, HOOK)),
            fixed(PROGRAM),
        ] {
            assert!(load(&list(&[row])).is_err());
        }
        for pos in [33, 34] {
            let mut row = fixed(Pubkey::new_unique());
            row[pos] = 1;
            assert!(load(&list(&[row])).is_err());
        }
        for key in [src, dst, auth] {
            let hook = load(&list(&[fixed(key)])).unwrap();
            assert!(hook.resolve(src, dst, auth, &[]).is_err());
        }
        let key = Pubkey::new_unique();
        let hook = load(&list(&[fixed(key)])).unwrap();
        for forbidden in [key, HOOK, list_address(MINT, HOOK)] {
            assert!(hook.resolve(src, dst, auth, &[forbidden]).is_err());
        }
        let duplicate = load(&list(&[fixed(key), fixed(key)])).unwrap();
        assert!(duplicate.resolve(src, dst, auth, &[]).is_err());
    }
}
