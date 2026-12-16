//! Transfer fees for one native swap. Charge the debit into Lean's vault,
//! price the amount received, then charge the withdrawal to the destination.
//! Any transfers into or out of router custody are separate from this leg.
use super::{math, state::Pool};
use spl_token_2022::extension::transfer_fee::TransferFee;

const BPS: u16 = 10_000;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(super) struct Fee {
    pub bps: u16,
    pub cap: u64,
}

impl Fee {
    fn spl(self) -> Option<TransferFee> {
        (self.bps <= BPS).then(|| TransferFee {
            transfer_fee_basis_points: self.bps.into(),
            maximum_fee: self.cap.into(),
            ..TransferFee::default()
        })
    }

    fn active(self) -> bool {
        self.bps != 0 && self.cap != 0
    }

    pub fn net(&self, amount: u64) -> Option<u64> {
        self.spl()?.calculate_post_fee_amount(amount)
    }

    // The cap changes the continuous marginal rate from (1-bps/BPS) to 1.
    // Compare before ceiling the fee. Use the right derivative at the kink.
    fn slope(self, amount: u64) -> f64 {
        if amount as u128 * self.bps as u128 >= self.cap as u128 * BPS as u128 {
            1.0
        } else {
            (BPS - self.bps) as f64 / BPS as f64
        }
    }

    fn cap_start(self) -> Option<u64> {
        if !self.active() {
            return None;
        }
        u64::try_from((self.cap as u128 * BPS as u128).div_ceil(self.bps as u128)).ok()
    }

    // While the fee scales, one atom of rounding should represent at most
    // one part per million of credit. A fixed fee has no rounding error.
    fn routing_minimum(self) -> Option<u64> {
        if !self.active() {
            return Some(1);
        }
        if self.bps >= BPS {
            // A 100% fee has no positive spot derivative at zero.
            return None;
        }
        let gross = self.spl()?.calculate_pre_fee_amount(1_000_000)?;
        Some(gross.min(self.cap_start().unwrap_or(u64::MAX)))
    }
}

pub(super) fn quote(
    pool: &Pool,
    fees: [Fee; 2],
    dir: usize,
    debit: u64,
    slot: u64,
    seconds: u64,
) -> Option<(u64, f64)> {
    let input = *fees.get(dir)?;
    let output = fees[1 - dir];
    let received = input.net(debit)?;
    if debit != 0 && received == 0 {
        return None;
    }
    let (sent, price) = math::quote(pool, dir, received, slot, seconds)?;
    let credit = output.net(sent)?;
    if debit != 0 && credit == 0 {
        return None;
    }
    let marginal = input.slope(debit) * price * output.slope(sent);
    (marginal > 0.0).then_some((credit, marginal))
}

/// Each cap creates an upward jump in marginal price. Split at both caps
/// and advertise only the interval with the largest net output range.
/// Direct quotes still use the exact transfer amounts on either side.
pub(super) fn bounds(
    pool: &Pool,
    fees: [Fee; 2],
    dir: usize,
    slot: u64,
    seconds: u64,
    withheld: u64,
) -> Option<(u64, u64)> {
    let input = *fees.get(dir)?;
    let output = fees[1 - dir];
    let (minimum, maximum) = pool.curve.routing_bounds(dir, slot, seconds, pool.time)?;
    let transfer = input.spl()?;
    output.spl()?;
    let gross_limit = (u64::MAX - pool.curve.balance[dir]).checked_sub(withheld)?;
    if !input.active() && !output.active() {
        let high = maximum.min(gross_limit);
        return (minimum < high).then_some((minimum, high));
    }

    // Inverse SPL transfers give the first debit for a target vault credit.
    // The last usable debit is just below the first one above the maximum.
    let mut lower = transfer
        .calculate_pre_fee_amount(minimum)?
        .max(input.routing_minimum()?);
    let upper = maximum
        .checked_add(1)
        .and_then(|v| transfer.calculate_pre_fee_amount(v))
        .map_or(u64::MAX, |invalid| invalid - 1)
        .min(gross_limit);
    if lower >= upper {
        return None;
    }
    let sent = |q| math::quote(pool, dir, input.net(q)?, slot, seconds).map(|fill| fill.0);
    let first_at_least = |mut lo: u64, target: u64| -> Option<u64> {
        if sent(lo)? >= target {
            return Some(lo);
        }
        let mut hi = upper;
        if sent(hi)? < target {
            return None;
        }
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if sent(mid)? >= target {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }
        Some(lo)
    };
    lower = first_at_least(lower, output.routing_minimum()?)?;
    let mut cuts = [
        input.cap_start(),
        output.cap_start().and_then(|v| first_at_least(lower, v)),
    ];
    cuts.sort_unstable();
    let mut best = None;
    let mut liquidity = 0;
    let mut consider = |lo, hi| -> Option<()> {
        if lo < hi {
            let span = output.net(sent(hi)?)?.checked_sub(output.net(sent(lo)?)?)?;
            if span > liquidity {
                best = Some((lo, hi));
                liquidity = span;
            }
        }
        Some(())
    };
    for cut in cuts.into_iter().flatten() {
        if lower < cut && cut <= upper {
            consider(lower, cut - 1)?;
            lower = cut;
        }
    }
    consider(lower, upper)?;
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::your_venue::math::Curve;

    const A: Fee = Fee {
        bps: 100,
        cap: 1_000_000,
    };
    const B: Fee = Fee {
        bps: 200,
        cap: 10_000_000,
    };

    fn pool() -> Pool {
        Pool {
            curve: Curve {
                real: [1_000_000_000; 2],
                balance: [1_000_000_000; 2],
                cliff: 10_000_000,
                ..Curve::default()
            },
            time: false,
        }
    }

    #[test]
    fn zero_and_disabled_transfers_match_the_native_curve() {
        let p = pool();
        let disabled = [Fee { bps: BPS, cap: 0 }, Fee { bps: 0, cap: 5 }];
        for dir in [0, 1] {
            assert_eq!(
                bounds(&p, disabled, dir, 1, 1, 0),
                p.curve.routing_bounds(dir, 1, 1, false)
            );
            for q in [0, 1, 100, 1_000_000, u64::MAX] {
                assert_eq!(
                    quote(&p, disabled, dir, q, 1, 1),
                    math::quote(&p, dir, q, 1, 1)
                );
            }
        }
        assert!(quote(&p, disabled, 2, 0, 1, 1).is_none());
        assert!(bounds(&p, disabled, 2, 1, 1, 0).is_none());
    }

    #[test]
    fn reserved_fees_cannot_leave_a_single_debit_as_a_route() {
        let p = pool();
        let fees = [Fee::default(); 2];
        let (min, _) = bounds(&p, fees, 0, 1, 1, 0).unwrap();
        let withheld = u64::MAX - p.curve.balance[0] - min;
        assert!(bounds(&p, fees, 0, 1, 1, withheld).is_none());
        assert_eq!(
            bounds(&p, fees, 0, 1, 1, withheld - 1),
            Some((min, min + 1))
        );
    }

    #[test]
    fn every_transfer_rounds_separately_and_caps_at_its_own_mint() {
        let p = pool();
        let fill = |dir, q| quote(&p, [A, B], dir, q, 1, 1);
        assert_eq!(A.net(1), Some(0));
        assert_eq!(A.net(101), Some(99));
        assert_eq!(A.net(u64::MAX), Some(u64::MAX - A.cap));
        assert!(fill(0, 1).is_none()); // no net input
        assert!(fill(0, 4).is_none()); // output transfer consumes the last atom
        assert_eq!(fill(0, 0).unwrap().0, 0);
        assert!((fill(0, 0).unwrap().1 - 0.960498).abs() < 1e-12);
        // 1,234,567 -> 1,222,221 received -> 1,220,728 curve output
        // -> 1,208,520 after pool fee -> 1,184,349 destination atoms.
        assert_eq!(fill(0, 1_234_567).unwrap().0, 1_184_349);
        assert_eq!(fill(1, 1_234_567).unwrap().0, 1_184_363);
        assert_eq!(fill(0, 1_000_000_000).unwrap().0, 484_857_327);
        assert_eq!(fill(1, 1_000_000_000).unwrap().0, 491_512_562);
    }

    #[test]
    fn routing_avoids_both_upward_price_jumps() {
        let p = pool();
        let no_fee = Fee::default();
        let late = Fee {
            bps: 100,
            cap: 100_000_000,
        };
        let early = Fee { bps: 100, cap: 3 };
        // Late cap favors the interval before saturation. A tiny fixed cap
        // allows small debits without the proportional rounding floor.
        assert_eq!(
            bounds(&p, [late, no_fee], 0, 1, 1, 0),
            Some((1_010_102, 9_999_999_999))
        );
        assert_eq!(bounds(&p, [early, no_fee], 0, 1, 1, 0).unwrap().0, 300);
        // Input reaches its cap first in A->B, output first in B->A.
        for (dir, lower) in [(0, 1_021_408_168), (1, 500_000_000)] {
            let (lo, hi) = bounds(&p, [A, B], dir, 1, 1, 0).unwrap();
            assert_eq!(lo, lower);
            let fill = |q| quote(&p, [A, B], dir, q, 1, 1).unwrap();
            assert!(fill(lo - 1).1 < fill(lo).1);
            let mut previous = fill(lo);
            let mut q = lo;
            while q < hi {
                q = q.saturating_mul(2).min(hi);
                let current = fill(q);
                assert!(current.0 >= previous.0 && current.1 <= previous.1 && current.1 > 0.0);
                previous = current;
            }
        }
    }

    #[test]
    fn invalid_and_zero_spot_fees_are_excluded() {
        let p = pool();
        let invalid = Fee {
            bps: 10_001,
            cap: 2,
        };
        let full = Fee {
            bps: 10_000,
            cap: 2,
        };
        for fee in [invalid, full] {
            for dir in [0, 1] {
                assert!(quote(&p, [fee, A], dir, 0, 1, 1).is_none());
                assert!(bounds(&p, [fee, A], dir, 1, 1, 0).is_none());
            }
        }
        assert!(invalid.net(10).is_none());
        assert_eq!(full.net(10), Some(8));
        assert!(quote(&p, [full, A], 0, 100, 1, 1).is_some());
    }
}
