//! Validated, fixed-size pool state. This adapter permits only ordinary
//! transfers, including Token-2022 mints with passive metadata.
use crate::{PROGRAM, math::Curve};
use jupiter_amm_interface::{AccountProvider, AmmError};
use solana_account::ReadableAccount;
use solana_pubkey::{Pubkey, pubkey};

pub const SPL: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const EXT: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const WSOL: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
pub(crate) type Result<T> = std::result::Result<T, AmmError>;
fn ensure(ok: bool, msg: &str) -> Result<()> {
    if ok { Ok(()) } else { Err(msg.into()) }
}

// Only called after the corresponding fixed header has been length checked.
fn bytes<const N: usize>(d: &[u8], i: usize) -> [u8; N] {
    d[i..i + N].try_into().unwrap()
}
fn u16le(d: &[u8], i: usize) -> u16 {
    u16::from_le_bytes(bytes(d, i))
}
fn u32le(d: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(bytes(d, i))
}
fn u64le(d: &[u8], i: usize) -> u64 {
    u64::from_le_bytes(bytes(d, i))
}
fn key(d: &[u8], i: usize) -> Pubkey {
    Pubkey::new_from_array(bytes(d, i))
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct PoolKeys {
    pub pool: Pubkey,
    pub auth: Pubkey,
    pub mints: [Pubkey; 2],
    pub vaults: [Pubkey; 2],
    pub decimals: [u8; 2],
}
impl PoolKeys {
    pub fn read(pool: Pubkey, a: &impl ReadableAccount) -> Result<Self> {
        let d = a.data();
        ensure(
            a.owner() == &PROGRAM && !a.executable() && d.len() == 1024 && &d[..8] == b"LEANAMM2",
            "invalid pool header",
        )?;
        let auth = Pubkey::create_program_address(&[b"auth", pool.as_ref(), &[d[8]]], &PROGRAM)
            .map_err(|_| AmmError::from("invalid authority bump"))?;
        ensure(auth == key(d, 144), "authority mismatch")?;
        let mints = [key(d, 16), key(d, 48)];
        let vaults = [key(d, 80), key(d, 112)];
        let ids = [pool, auth, mints[0], mints[1], vaults[0], vaults[1]];
        for (i, k) in ids.iter().enumerate() {
            ensure(
                !ids[..i].contains(k) && ![PROGRAM, SPL, EXT, Pubkey::default()].contains(k),
                "aliased or reserved address",
            )?;
        }
        Ok(Self {
            pool,
            auth,
            mints,
            vaults,
            decimals: [d[9], d[10]],
        })
    }
    pub fn direction(&self, input: Pubkey, output: Pubkey) -> Result<usize> {
        if self.mints == [input, output] {
            Ok(0)
        } else if self.mints == [output, input] {
            Ok(1)
        } else {
            Err("mint pair mismatch".into())
        }
    }
}

fn token_layout(d: &[u8], program: Pubkey, mint: bool) -> Result<()> {
    ensure(program == SPL || program == EXT, "unknown token program")?;
    let base = if mint { 82 } else { 165 };
    if d.len() == base {
        return Ok(());
    }
    ensure(
        program == EXT
            && d.len() >= 166
            && d[165] == if mint { 1 } else { 2 }
            && d[base..165].iter().all(|b| *b == 0),
        "invalid token account type",
    )?;
    let mut rest = &d[166..];
    let mut seen = 0u32;
    while !rest.is_empty() {
        if rest[0] == 0 && rest.iter().all(|&x| x == 0) {
            break;
        }
        ensure(rest.len() >= 4, "short extension header")?;
        let kind = u16le(rest, 0);
        let len = u16le(rest, 2) as usize;
        ensure(len <= rest.len() - 4, "truncated extension")?;
        // MetadataPointer, TokenMetadata and ImmutableOwner only. Reject
        // transfer fees, hooks, permanent delegates and unknown extensions.
        match (mint, kind, len) {
            (true, 18, 64) | (true, 19, 80..) | (false, 7, 0) => {}
            _ => return Err("unsupported token extension".into()),
        }
        ensure(seen & (1u32 << kind) == 0, "repeated token extension")?;
        seen |= 1u32 << kind;
        rest = &rest[4 + len..];
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub(crate) struct Snapshot {
    pub curve: Curve,
    pub time: bool,
    pub programs: [Pubkey; 2],
}
impl Snapshot {
    pub fn load(keys: PoolKeys, accounts: impl AccountProvider) -> Result<Self> {
        let account = accounts.try_get(&keys.pool)?;
        ensure(
            PoolKeys::read(keys.pool, &account)? == keys,
            "changed pool identities",
        )?;
        let d = account.data();
        let mut curve = Curve {
            real: [u64le(d, 176), u64le(d, 184)],
            virtuals: [u64le(d, 192), u64le(d, 200)],
            balance: [0; 2],
            mode: d[11],
            compound: u16le(d, 328),
            schedule: d[14],
            activation: u64le(d, 320),
            cliff: u64le(d, 288),
            periods: u64le(d, 296),
            frequency: u64le(d, 304),
            reduction: u64le(d, 312),
            dynamic: d[15] == 1,
            volatility: u64le(d, 352),
            control: u32le(d, 340),
            last_update: u64le(d, 344),
            reference_b: u64le(d, 368),
            filter: u16le(d, 330),
        };
        let liq = u64le(d, 208);
        ensure(
            liq != 0 && u64le(d, 216) <= liq,
            "empty or invalid liquidity",
        )?;
        ensure(
            d[12] <= 1 && d[13] <= 1 && d[15] <= 1 && curve.valid(),
            "invalid pool parameters",
        )?;
        if curve.dynamic {
            let limit = u32le(d, 336);
            ensure(
                curve.filter < u16le(d, 332)
                    && u16le(d, 334) < 10000
                    && limit < (1 << 24)
                    && curve.volatility <= limit as u64,
                "invalid dynamic parameters",
            )?;
        }
        let mut programs = [SPL; 2];
        for (i, program) in programs.iter_mut().enumerate() {
            let mint = accounts.try_get(&keys.mints[i])?;
            *program = *mint.owner();
            let m = mint.data();
            token_layout(m, *program, true)?;
            ensure(
                !mint.executable()
                    && m[45] == 1
                    && m[44] == keys.decimals[i]
                    && u32le(m, 0) <= 1
                    && u32le(m, 46) <= 1,
                "invalid mint",
            )?;
            if keys.mints[i] == WSOL {
                ensure(*program == SPL && m[44] == 9, "invalid wrapped SOL")?;
            }
            let vault = accounts.try_get(&keys.vaults[i])?;
            let v = vault.data();
            token_layout(v, *program, false)?;
            ensure(
                !vault.executable()
                    && vault.owner() == program
                    && key(v, 0) == keys.mints[i]
                    && key(v, 32) == keys.auth
                    && v[108] == 1
                    && u32le(v, 72) == 0
                    && u32le(v, 129) == 0,
                "invalid vault",
            )?;
            let balance = u64le(v, 64);
            let required = curve.real[i] as u128
                + u64le(d, 256 + 8 * i) as u128
                + u64le(d, 272 + 8 * i) as u128;
            ensure(balance as u128 >= required, "vault shortfall")?;
            curve.balance[i] = balance;
        }
        Ok(Self {
            curve,
            time: d[13] == 1,
            programs,
        })
    }
}
