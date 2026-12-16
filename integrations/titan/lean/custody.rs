//! Wallet -> Titan -> Lean -> Titan -> wallet. Resolve each transfer's keys
//! separately and calculate fees at the boundary where the mint charges them.
use super::{Error, PROGRAM, QuoteRequest, Result, TradingVenue, YourVenue};
use crate::swap_route::{ROUTE_WEIGHT_ALL, SwapSpecInputV2, Venue};
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CustodyQuote {
    pub wallet_in: u64,
    pub leg_in: u64,
    pub leg_out: u64,
    pub wallet_out: u64,
}

impl YourVenue {
    /// True if a legacy builder would miss a hook or a possible tax.
    pub fn requires_custody_route(&self) -> Result<bool> {
        Ok(self
            .current()?
            .extensions
            .iter()
            .any(|e| e.has_fee || e.hook.is_some()))
    }

    /// Assemble a full unsigned instruction for the pinned Titan test program.
    /// The signer also pays transaction fees. This path assumes pre-funded
    /// ATAs and wrapped SOL. Never send this template instruction to mainnet.
    pub fn template_instruction(
        &self,
        request: &QuoteRequest,
        user: Pubkey,
    ) -> Result<Instruction> {
        const ROUTER: Pubkey =
            Pubkey::from_str_const("T1TANpTeScyeqVzzgNViGDNrkQ6qHz9KrSBS4aNXvGT");
        let (pda, _) = Pubkey::try_find_program_address(&[b"titan_pda"], &ROUTER)
            .ok_or(Error::AmmMethodError("missing router PDA".into()))?;
        let (spec, leg) = self.custody_route(request, user, pda)?;
        let dir = self.direction(request)?;
        let tokens = &self.current()?.tokens;
        let ro = |key| AccountMeta::new_readonly(key, false);
        let ata = |owner, side: usize| {
            AccountMeta::new(tokens[side].get_associated_token_address(&owner), false)
        };
        let mut accounts = vec![
            AccountMeta::new(user, true),
            AccountMeta::new(user, true),
            ro(pda),
            ata(user, dir),
            ata(user, 1 - dir),
            ro(spl_token::ID),
            ro(spl_token_2022::ID),
            ro(solana_sdk_ids::system_program::ID),
            ro(spl_associated_token_account::ID),
            ro(ROUTER),
            ro(ROUTER),
            ro(ROUTER),
            ata(pda, dir),
            ata(pda, 1 - dir),
            ro(request.input_mint),
            ro(request.output_mint),
        ];
        accounts.extend(leg);
        Ok(Instruction {
            program_id: ROUTER,
            accounts,
            data: crate::swap_route::encode_swap_route_v3_data(request.amount, 2, &[spec]),
        })
    }

    /// Use wallet_out for comparison with another complete user route.
    /// A hook may veto execution. Simulate the resolved route before signing.
    pub fn custody_quote(&self, request: &QuoteRequest) -> Result<CustodyQuote> {
        let dir = self.direction(request)?;
        let s = self.current()?;
        let nonzero = |value: Option<u64>| {
            value
                .filter(|v| *v != 0)
                .ok_or(Error::NoQuotableValue(self.keys.pool.into()))
        };
        let leg_in = nonzero(s.fees[dir].net(request.amount))?;
        let leg_out = self
            .quote(QuoteRequest {
                amount: leg_in,
                ..request.clone()
            })?
            .expected_output;
        let wallet_out = nonzero(s.fees[1 - dir].net(leg_out))?;
        Ok(CustodyQuote {
            wallet_in: request.amount,
            leg_in,
            leg_out,
            wallet_out,
        })
    }

    /// One full-weight leg. The route instruction still takes wallet_in.
    /// Both wallet and custody token accounts must be the existing ATAs.
    pub fn custody_route(
        &self,
        request: &QuoteRequest,
        user: Pubkey,
        titan_pda: Pubkey,
    ) -> Result<(SwapSpecInputV2, Vec<AccountMeta>)> {
        let dir = self.direction(request)?;
        let out = 1 - dir;
        let q = self.custody_quote(request)?;
        let ix = self.swap_with_minimum(
            QuoteRequest {
                amount: q.leg_in,
                ..request.clone()
            },
            titan_pda,
            q.leg_out,
        )?;
        let tokens = &self.current()?.tokens;
        let src = tokens[dir].get_associated_token_address(&user);
        let dst = tokens[out].get_associated_token_address(&user);
        let mut metas = ix.accounts;
        if user == Pubkey::default()
            || user == PROGRAM
            || metas.iter().any(|m| [user, src, dst].contains(&m.pubkey))
        {
            return Err(Error::AmmMethodError("invalid custody accounts".into()));
        }
        let mut forbidden: Vec<_> = metas[..11].iter().map(|m| m.pubkey).collect();
        forbidden.extend([user, src, dst]);
        let inbound = self.hook_accounts(dir, src, metas[7].pubkey, user, &forbidden)?;
        let outbound = self.hook_accounts(out, metas[8].pubkey, dst, titan_pda, &forbidden)?;
        let hook_counts = [
            ix.data[18],
            ix.data[19],
            inbound.len() as u8,
            outbound.len() as u8,
        ];
        // The PDA signs the inner instructions through router seeds.
        metas[0] = AccountMeta::new_readonly(titan_pda, false);
        metas.extend(inbound);
        metas.extend(outbound);
        metas.push(AccountMeta::new_readonly(PROGRAM, false));
        Ok((
            SwapSpecInputV2 {
                venue: Venue::LeanAmmV2Extended {
                    zero_for_one: dir == 0,
                    minimum_out: q.leg_out,
                    wallet_minimum: q.wallet_out,
                    hook_counts,
                },
                from: 0,
                to: 1,
                weight_nanos: ROUTE_WEIGHT_ALL,
                n_accounts: metas.len() as u8,
            },
            metas,
        ))
    }
}
