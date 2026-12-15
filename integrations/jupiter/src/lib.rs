//! Solana mainnet Lean AMM v2 adapter. No RPC or I/O in the Amm implementation.
//! Feed the pool, mints, vaults and AmmContext clock from the same bank.
mod math;
mod state;
use jupiter_amm_interface::{
    AccountProvider, Amm, AmmContext, AmmLabel, ClockRef, KeyedAccount, Quote, QuoteParams,
    SingleProgramAmm, Swap, SwapAndAccountMetas, SwapMode, SwapParams, single_program_amm,
};
use solana_instruction::AccountMeta;
use solana_pubkey::{Pubkey, pubkey};
use state::{PoolKeys, Result, Snapshot};
use std::{collections::HashSet, sync::atomic::Ordering};

pub const PROGRAM: Pubkey = pubkey!("E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs");
pub const EXECUTABLE_SHA256: &str =
    "487a7a9b77bdb4a2f12bea1482d107440af0ebce31aad5214338e36756d8e640";

#[derive(Clone)]
pub struct LeanAmmV2 {
    keys: PoolKeys,
    clock: ClockRef,
    state: Option<Snapshot>,
}
single_program_amm!(LeanAmmV2, PROGRAM, "Lean AMM v2");

impl LeanAmmV2 {
    fn current(&self) -> Result<(&Snapshot, u64, u64)> {
        let state = self.state.as_ref().ok_or("missing update")?;
        let seconds = self.clock.unix_timestamp.load(Ordering::Relaxed);
        let slot = self.clock.slot.load(Ordering::Relaxed);
        if seconds <= 0 || slot == 0 {
            return Err("missing mainnet clock".into());
        }
        let point = if state.time { seconds as u64 } else { slot };
        if point < state.curve.activation {
            return Err("pool has not opened".into());
        }
        Ok((state, point, seconds as u64))
    }
}

/// Native ExactIn encoding. Supply a positive, independently approved net floor.
/// The placeholder is a test-kit dispatch tag until Jupiter assigns a variant.
pub fn swap_data(swap: &Swap, amount: u64, min_out: u64) -> Result<[u8; 20]> {
    let Swap::Placeholder { data: Some(data) } = swap else {
        return Err("unexpected swap".into());
    };
    if !matches!(data.as_slice(), [0] | [1]) || amount == 0 || min_out == 0 {
        return Err("invalid swap parameters".into());
    }
    let mut raw = [0; 20];
    raw[0] = 3;
    raw[1] = data[0];
    raw[2..10].copy_from_slice(&amount.to_le_bytes());
    raw[10..18].copy_from_slice(&min_out.to_le_bytes());
    Ok(raw)
}

impl Amm for LeanAmmV2 {
    fn from_keyed_account(account: &KeyedAccount, ctx: &AmmContext) -> Result<Self> {
        Ok(Self {
            keys: PoolKeys::read(account.key, &account.account)?,
            clock: ctx.clock_ref.clone(),
            state: None,
        })
    }
    fn program_id(&self) -> Pubkey {
        Self::PROGRAM_ID
    }
    fn label(&self) -> AmmLabel {
        Self::LABEL
    }
    fn key(&self) -> Pubkey {
        self.keys.pool
    }
    fn get_reserve_mints(&self) -> Vec<Pubkey> {
        self.keys.mints.to_vec()
    }
    fn get_accounts_to_update(&self) -> Vec<Pubkey> {
        let k = self.keys;
        vec![k.pool, k.mints[0], k.mints[1], k.vaults[0], k.vaults[1]]
    }
    fn update(&mut self, provider: impl AccountProvider) -> Result<()> {
        // A missing dependency invalidates the previous quote too.
        self.state = None;
        self.state = Some(Snapshot::load(self.keys, provider)?);
        Ok(())
    }
    fn quote(&self, q: &QuoteParams) -> Result<Quote> {
        if q.swap_mode != SwapMode::ExactIn {
            return Err("ExactIn only".into());
        }
        let dir = self.keys.direction(q.input_mint, q.output_mint)?;
        let (state, point, seconds) = self.current()?;
        let fill = state
            .curve
            .fill(dir, q.amount, point, seconds)
            .ok_or("unfillable input")?;
        Ok(Quote {
            in_amount: q.amount,
            out_amount: fill.amount,
            fee_amount: fill.fee,
            fee_mint: self.keys.mints[fill.fee_side],
            fee_pct: rust_decimal::Decimal::new(fill.rate as i64, 9),
        })
    }
    fn get_swap_and_account_metas(&self, p: &SwapParams) -> Result<SwapAndAccountMetas> {
        if p.swap_mode != SwapMode::ExactIn {
            return Err("ExactIn only".into());
        }
        let k = self.keys;
        let dir = k.direction(p.source_mint, p.destination_mint)?;
        let out = 1 - dir;
        let (state, _, _) = self.current()?;
        let core = [
            p.token_transfer_authority,
            k.pool,
            k.auth,
            k.mints[dir],
            k.mints[out],
            k.vaults[dir],
            k.vaults[out],
            p.source_token_account,
            p.destination_token_account,
        ];
        let programs = state.programs;
        for (i, key) in core.iter().enumerate() {
            if core[..i].contains(key) || programs.contains(key) || key == &PROGRAM {
                return Err("aliased swap accounts".into());
            }
        }
        let mut metas: Vec<_> = core
            .into_iter()
            .enumerate()
            .map(|(i, k)| match i {
                0 => AccountMeta::new(k, true),
                1 | 5..=8 => AccountMeta::new(k, false),
                _ => AccountMeta::new_readonly(k, false),
            })
            .collect();
        metas.push(AccountMeta::new_readonly(programs[dir], false));
        metas.push(AccountMeta::new_readonly(programs[out], false));
        Ok(SwapAndAccountMetas {
            swap: Swap::Placeholder {
                data: Some(vec![dir as u8]),
            },
            account_metas: metas,
        })
    }
    fn get_accounts_len(&self) -> usize {
        11
    }
    fn supports_exact_out(&self) -> bool {
        false
    }
    fn underlying_liquidities(&self) -> Option<HashSet<Pubkey>> {
        Some(HashSet::from([self.keys.pool]))
    }
    fn is_active(&self) -> bool {
        self.current().is_ok()
    }
}
