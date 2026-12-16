//! Lean AMM v2 venue for Titan Argos. A refresh replaces the entire snapshot.
//! No I/O, state mutation, allocation or floating-point amounts in quote().
mod creation;
mod custody;
mod fees;
mod hooks;
pub use custody::CustodyQuote;
use fees::Fee;
use hooks::Hook;
use state::Extensions;
mod math;
mod state;
pub use creation::parse_pool_creations;

use crate::{
    account_caching::AccountsCache,
    trading_venue::{
        FromAccount, QuoteRequest, QuoteResult, SwapType, TradingVenue,
        error::TradingVenueError as Error, protocol::PoolProtocol, token_info::TokenInfo,
    },
};
use async_trait::async_trait;
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use solana_sysvar::clock::{self, Clock};
use state::{Pool, PoolKeys, Result};

pub const PROGRAM: Pubkey = Pubkey::from_str_const("E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs");

#[derive(Clone)]
struct Snapshot {
    pool: Pool,
    extensions: [Extensions; 2],
    fees: [Fee; 2],
    hooks: [Option<Hook>; 2],
    tokens: [TokenInfo; 2],
    slot: u64,
    seconds: u64,
    bounds: [Option<(u64, u64)>; 2],
}

/// Keep the template's public entry point for the shared test suite.
#[derive(Clone)]
pub struct YourVenue {
    keys: PoolKeys,
    snapshot: Option<Snapshot>,
}

impl FromAccount for YourVenue {
    fn from_account(pubkey: &Pubkey, account: &Account) -> Result<Self> {
        Ok(Self {
            keys: PoolKeys::read(*pubkey, account)?,
            snapshot: None,
        })
    }
}

/// Native opcode, direction byte, little-endian debit and net minimum,
/// followed by hook counts, set by the wallet-specific instruction builder.
pub fn swap_data(zero_for_one: bool, amount: u64, minimum_out: u64) -> [u8; 20] {
    let mut data = [0; 20];
    data[0] = 3;
    data[1] = u8::from(!zero_for_one);
    data[2..10].copy_from_slice(&amount.to_le_bytes());
    data[10..18].copy_from_slice(&minimum_out.to_le_bytes());
    data
}

impl YourVenue {
    fn current(&self) -> Result<&Snapshot> {
        self.snapshot
            .as_ref()
            .ok_or(Error::NotInitialized(self.keys.pool.into()))
    }

    fn direction(&self, q: &QuoteRequest) -> Result<usize> {
        if q.swap_type != SwapType::ExactIn {
            return Err(Error::ExactOutNotSupported);
        }
        self.keys.direction(q.input_mint, q.output_mint)
    }

    /// Mint-level authorities remain a separate listing-policy decision.
    pub fn permanent_delegate(&self, mint: Pubkey) -> Result<Option<Pubkey>> {
        let i = self
            .keys
            .mints
            .iter()
            .position(|m| *m == mint)
            .ok_or(Error::InvalidMint(mint.into()))?;
        Ok(self.current()?.extensions[i].delegate)
    }

    pub fn transfer_hook(&self, mint: Pubkey) -> Result<Option<Pubkey>> {
        let i = self
            .keys
            .mints
            .iter()
            .position(|m| *m == mint)
            .ok_or(Error::InvalidMint(mint.into()))?;
        Ok(self.current()?.extensions[i].hook)
    }

    fn hook_accounts(
        &self,
        side: usize,
        from: Pubkey,
        to: Pubkey,
        authority: Pubkey,
        forbidden: &[Pubkey],
    ) -> Result<Vec<AccountMeta>> {
        match &self.current()?.hooks[side] {
            None => Ok(Vec::new()),
            Some(hook) => hook.resolve(from, to, authority, forbidden),
        }
    }

    /// Native swap with a caller-approved floor. This venue assumes existing ATAs.
    pub fn swap_with_minimum(
        &self,
        request: QuoteRequest,
        user: Pubkey,
        minimum_out: u64,
    ) -> Result<Instruction> {
        let k = self.keys;
        let dir = self.direction(&request)?;
        let out = 1 - dir;
        let tokens = &self.current()?.tokens;
        if minimum_out == 0 || self.quote(request.clone())?.expected_output < minimum_out {
            return Err(Error::NoQuotableValue(k.pool.into()));
        }
        let programs = [
            tokens[dir].get_token_program(),
            tokens[out].get_token_program(),
        ];
        let keys = [
            user,
            k.pool,
            k.auth,
            k.mints[dir],
            k.mints[out],
            k.vaults[dir],
            k.vaults[out],
            tokens[dir].get_associated_token_address(&user),
            tokens[out].get_associated_token_address(&user),
        ];
        for (i, key) in keys.iter().enumerate() {
            if keys[..i].contains(key)
                || programs.contains(key)
                || *key == PROGRAM
                || *key == Pubkey::default()
            {
                return Err(Error::AmmMethodError("invalid swap account".into()));
            }
        }
        let mut accounts = Vec::with_capacity(11);
        for (i, key) in keys.into_iter().enumerate() {
            accounts.push(match i {
                0 => AccountMeta::new(key, true),
                1 | 5..=8 => AccountMeta::new(key, false),
                _ => AccountMeta::new_readonly(key, false),
            });
        }
        accounts.extend(programs.map(|key| AccountMeta::new_readonly(key, false)));
        let mut data = swap_data(dir == 0, request.amount, minimum_out);
        let input = self.hook_accounts(dir, keys[7], keys[5], user, &keys)?;
        let output = self.hook_accounts(out, keys[6], keys[8], k.auth, &keys)?;
        data[18] = input.len() as u8;
        data[19] = output.len() as u8;
        accounts.extend(input);
        accounts.extend(output);
        Ok(Instruction {
            program_id: PROGRAM,
            accounts,
            data: data.to_vec(),
        })
    }
}

#[async_trait]
impl TradingVenue for YourVenue {
    fn initialized(&self) -> bool {
        self.snapshot.is_some()
    }
    fn program_id(&self) -> Pubkey {
        PROGRAM
    }
    fn program_dependencies(&self) -> Vec<Pubkey> {
        // The template VM already supplies both SPL token programs.
        let mut deps = vec![PROGRAM];
        if let Some(state) = &self.snapshot {
            for ext in state.extensions {
                if let Some(program) = ext.hook
                    && !deps.contains(&program)
                {
                    deps.push(program);
                }
            }
        }
        deps
    }
    fn market_id(&self) -> Pubkey {
        self.keys.pool
    }
    fn get_token_info(&self) -> &[TokenInfo] {
        self.snapshot.as_ref().map_or(&[], |s| &s.tokens)
    }
    fn tradable_mints(&self) -> Result<Vec<Pubkey>> {
        Ok(self.keys.mints.to_vec())
    }
    fn protocol(&self) -> PoolProtocol {
        PoolProtocol::LeanAmmV2
    }

    fn get_required_pubkeys_for_update(&self) -> Result<Vec<Pubkey>> {
        let k = self.keys;
        let mut keys = vec![
            k.pool,
            k.mints[0],
            k.mints[1],
            k.vaults[0],
            k.vaults[1],
            clock::ID,
        ];
        if let Some(state) = &self.snapshot {
            for (mint, ext) in k.mints.into_iter().zip(state.extensions) {
                if let Some(program) = ext.hook {
                    keys.extend([program, hooks::list_address(mint, program)]);
                }
            }
        }
        Ok(keys)
    }

    async fn update_state(&mut self, cache: &dyn AccountsCache) -> Result<()> {
        // Clear before awaiting. A failed or cancelled refresh must invalidate old quotes.
        self.snapshot = None;
        let required = self.get_required_pubkeys_for_update()?;
        let accounts = cache.get_accounts(&required).await?;
        let [
            Some(account),
            Some(ma),
            Some(mb),
            Some(va),
            Some(vb),
            Some(clock),
        ] = accounts.as_slice()
        else {
            return Err(Error::MissingState(self.keys.pool.into()));
        };
        let (pool, extensions) = Pool::load(self.keys, account, [ma, mb], [va, vb])?;
        if clock.executable || clock.owner != solana_sdk_ids::sysvar::ID || clock.data.len() != 40 {
            return Err(Error::DeserializationFailed(clock::ID.into()));
        }
        let bank: Clock = bincode::deserialize(&clock.data)
            .map_err(|_| Error::DeserializationFailed(clock::ID.into()))?;
        if bank.slot == 0 || bank.unix_timestamp <= 0 {
            return Err(Error::MissingState(clock::ID.into()));
        }
        let tokens = [
            TokenInfo::new(&self.keys.mints[0], ma, bank.epoch)?,
            TokenInfo::new(&self.keys.mints[1], mb, bank.epoch)?,
        ];
        let mut hook_state = [None, None];
        for (i, ext) in extensions.iter().enumerate() {
            if tokens[i].transfer_fee.is_some() != ext.has_fee
                || tokens[i].maximum_fee.is_some() != ext.has_fee
            {
                return Err(Error::InvalidMint(self.keys.mints[i].into()));
            }
            if let Some(program) = ext.hook {
                let mint = self.keys.mints[i];
                let list = hooks::list_address(mint, program);
                let extra = cache.get_accounts(&[program, list]).await?;
                let [Some(executable), Some(descriptors)] = extra.as_slice() else {
                    return Err(Error::MissingState(list.into()));
                };
                hook_state[i] = Some(Hook::load(mint, program, executable, descriptors)?);
            }
        }
        let fees = tokens.map(|token| Fee {
            bps: token.transfer_fee.unwrap_or_default(),
            cap: token.maximum_fee.unwrap_or_default(),
        });
        let seconds = bank.unix_timestamp as u64;
        let bounds = std::array::from_fn(|i| {
            fees::bounds(&pool, fees, i, bank.slot, seconds, extensions[i].withheld)
        });
        self.snapshot = Some(Snapshot {
            pool,
            extensions,
            fees,
            hooks: hook_state,
            tokens,
            slot: bank.slot,
            seconds,
            bounds,
        });
        Ok(())
    }

    fn directions_num(&self) -> Vec<(u8, u8)> {
        let Some(s) = &self.snapshot else {
            return vec![];
        };
        // A launch may have real liquidity on only one side. Virtual reserves
        // set a price but cannot pay a withdrawal from an empty vault.
        (0u8..2)
            .filter(|&d| s.bounds[d as usize].is_some())
            .map(|d| (d, 1 - d))
            .collect()
    }

    fn bounds(&self, input: u8, output: u8) -> Result<(u64, u64)> {
        if !matches!((input, output), (0, 1) | (1, 0)) {
            return Err(Error::InvalidMint("invalid direction".into()));
        }
        self.current()?.bounds[input as usize].ok_or(Error::NoQuotableValue(self.keys.pool.into()))
    }

    fn quote(&self, request: QuoteRequest) -> Result<QuoteResult> {
        let dir = self.direction(&request)?;
        let s = self.current()?;
        if request.amount > u64::MAX - s.pool.curve.balance[dir] - s.extensions[dir].withheld {
            return Err(Error::NoQuotableValue(self.keys.pool.into()));
        }
        let (expected_output, price) =
            fees::quote(&s.pool, s.fees, dir, request.amount, s.slot, s.seconds)
                .ok_or(Error::NoQuotableValue(self.keys.pool.into()))?;
        Ok(QuoteResult {
            input_mint: request.input_mint,
            output_mint: request.output_mint,
            amount: request.amount,
            expected_output,
            not_enough_liquidity: false,
            price,
        })
    }

    fn generate_swap_instruction(
        &self,
        request: QuoteRequest,
        user: Pubkey,
    ) -> Result<Instruction> {
        // The template has no user-slippage field. Its native simulation
        // requires the quoted amount. The CPI builder takes only these metas.
        let floor = self.quote(request.clone())?.expected_output;
        self.swap_with_minimum(request, user, floor)
    }
}
