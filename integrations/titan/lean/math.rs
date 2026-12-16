//! Lean AMM v2 ExactIn. The integer path mirrors Fees.lean and Program.lean
//! (swapRate, swapStep, swapAfter). Only Titan's marginal price uses floats.
use super::state::Pool;

const DEN: u64 = 1_000_000_000;
const MAX_RATE: u64 = 890_000_000;
const SCALE: u128 = 1_000_000_000_000_000_000;

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Curve {
    pub real: [u64; 2],
    pub virtuals: [u64; 2],
    pub balance: [u64; 2],
    pub mode: u8,
    pub compound: u16,
    pub schedule: u8,
    pub activation: u64,
    pub cliff: u64,
    pub periods: u64,
    pub frequency: u64,
    pub reduction: u64,
    pub dynamic: bool,
    pub volatility: u64,
    pub control: u32,
    pub last_update: u64,
    pub reference_b: u64,
    pub filter: u16,
}

/// Return (net output atoms, marginal output atoms per input atom).
/// The caller supplies the clock from the same bank as the validated pool.
pub(crate) fn quote(
    pool: &Pool,
    dir: usize,
    input: u64,
    slot: u64,
    seconds: u64,
) -> Option<(u64, f64)> {
    pool.curve.quote_at(dir, input, slot, seconds, pool.time)
}

fn fee(amount: u64, rate: u64) -> u64 {
    (amount as u128 * rate as u128).div_ceil(DEN as u128) as u64
}

// The program computes floor(delta * 20_000 / low) in a u64. A zero
// denominator gets a fixed sentinel instead. Compare before dividing.
fn bins_fit(a: u64, b: u64) -> bool {
    let low = a.min(b);
    low == 0 || (a.abs_diff(b) as u128 * 20_000) < ((low as u128) << 64)
}

impl Curve {
    pub(crate) fn valid(&self) -> bool {
        let scheduled = self.periods != 0 && self.frequency != 0 && self.reduction != 0;
        let valid_schedule = match self.schedule {
            0 => true,
            1 => {
                scheduled
                    && self
                        .periods
                        .checked_mul(self.reduction)
                        .is_some_and(|decay| decay <= self.cliff)
            }
            2 => scheduled && self.reduction < 10_000,
            _ => false,
        };
        valid_schedule
            && self.periods <= u16::MAX as u64
            && (500_000..=MAX_RATE).contains(&self.cliff)
            && self.mode <= 2
            && self.compound <= 10_000
            && (self.mode == 2 || self.compound == 0)
            && (!self.dynamic || (self.volatility < 1 << 24 && self.control < 1 << 24))
            && (0..2).all(|i| self.real[i].checked_add(self.virtuals[i]).is_some())
    }

    // writeParams validates the terminal base rate without activation or
    // volatility. Check once when decoding, never once per price probe.
    pub(crate) fn valid_for_pool(&self) -> bool {
        let base = Self {
            dynamic: false,
            activation: 0,
            ..*self
        };
        self.valid() && base.rate(u64::MAX).is_some_and(|v| v >= 500_000)
    }

    fn rate(&self, point: u64) -> Option<u64> {
        let elapsed = point.checked_sub(self.activation)?;
        let base = if self.schedule == 0 {
            self.cliff
        } else {
            let mut n = self.periods.min(elapsed.checked_div(self.frequency)?);
            if self.schedule == 1 {
                self.cliff.checked_sub(n.checked_mul(self.reduction)?)?
            } else {
                // Match powFrac's truncation at each multiply and square.
                let mut factor = SCALE;
                let mut power = (10_000 - self.reduction) as u128 * (SCALE / 10_000);
                while n > 0 {
                    if n & 1 == 1 {
                        factor = factor * power / SCALE;
                    }
                    power = power * power / SCALE;
                    n >>= 1;
                }
                (self.cliff as u128 * factor / SCALE) as u64
            }
        };
        // The program refreshes the reference before this trade, but uses
        // the stored volatility for the rate. Only later trades see the move.
        let variable = if self.dynamic {
            ((self.volatility as u128).pow(2) * self.control as u128).div_ceil(100_000_000_000)
                as u64
        } else {
            0
        };
        Some((base + variable).min(MAX_RATE))
    }

    // Invert the integer fee and constant-product floors, then validate the
    // candidate with the ordinary swap checks. Power-of-two probes alone can
    // miss a whole direction when only a narrow reserve range remains.
    fn minimum_debit(&self, dir: usize, rate: u64, routing: bool) -> Option<u64> {
        let out = 1 - dir;
        let x = self.real[dir] + self.virtuals[dir];
        let y = self.real[out] + self.virtuals[out];
        let on_input = dir == 1 && self.mode != 0;
        let retained = DEN - rate;
        let min_gross = if on_input { 1 } else { DEN.div_ceil(retained) };
        if x == 0 || min_gross >= self.real[out] {
            return None;
        }
        let net = (x as u128 * min_gross as u128).div_ceil((y - min_gross) as u128);
        let debit = if on_input {
            // When one input atom buys multiple output atoms, the ceiling
            // on the input fee can overwhelm a marginal-price comparison.
            // Bound this rounding to <= 1 ppm of effective input for Argos
            // routing. Standalone quotes still use the exact native minimum.
            let floor = if routing && y > x { 1_000_000 } else { 1 };
            (net.max(floor) * DEN as u128).div_ceil(retained as u128)
        } else {
            net
        };
        u64::try_from(debit).ok()
    }

    pub(crate) fn routing_bounds(
        &self,
        dir: usize,
        slot: u64,
        seconds: u64,
        time: bool,
    ) -> Option<(u64, u64)> {
        if dir > 1 || !self.valid() {
            return None;
        }
        let rate = self.rate(if time { seconds } else { slot })?;
        let lower = self.minimum_debit(dir, rate, true)?;
        let fits = |input| self.quote_at(dir, input, slot, seconds, time).is_some();
        if !fits(lower) {
            return None;
        }
        let mut lo = lower;
        let mut hi = u64::MAX - self.balance[dir];
        while hi > lo {
            let mid = lo + (hi - lo).div_ceil(2);
            if fits(mid) {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        Some((lower, lo))
    }

    fn quote_at(
        &self,
        dir: usize,
        input: u64,
        slot: u64,
        seconds: u64,
        by_time: bool,
    ) -> Option<(u64, f64)> {
        if dir > 1 || slot == 0 || seconds == 0 || !self.valid() {
            return None;
        }
        let out = 1 - dir;
        let x = self.real[dir] + self.virtuals[dir];
        let y = self.real[out] + self.virtuals[out];
        if x == 0 || self.real[out] <= 1 {
            return None;
        }
        let rate = self.rate(if by_time { seconds } else { slot })?;
        let on_input = dir == 1 && self.mode != 0;
        let retained = DEN - rate;
        let debit = if input == 0 {
            self.minimum_debit(dir, rate, false)?
        } else {
            input
        };
        self.balance[dir].checked_add(debit)?;
        let net = if on_input {
            debit - fee(debit, rate)
        } else {
            debit
        };
        let denom = x.checked_add(net)?;
        let gross = (net as u128 * y as u128 / denom as u128) as u64;
        if gross == 0 || gross >= self.real[out] {
            return None;
        }
        let credit = if on_input {
            gross
        } else {
            gross - fee(gross, rate)
        };
        if credit == 0 {
            return None;
        }

        // Auto-compounding posts part of the LP fee back to B. The protocol
        // share is carved out of the total fee with its own ceiling.
        let comp = if self.compound == 0 {
            0
        } else {
            let protocol = if rate < 5_000_000 {
                rate / 2
            } else {
                2_500_000 + rate.saturating_sub(10_000_000) / 10
            };
            let basis = if on_input { debit } else { gross };
            let lp = fee(basis, rate) - fee(basis, protocol);
            (lp as u128 * self.compound as u128 / 10_000) as u64
        };
        let new_in = denom.checked_add(if on_input { comp } else { 0 })?;
        if self.dynamic {
            let (old, new) = if dir == 0 {
                (y, y - gross + comp)
            } else {
                (x, new_in)
            };
            let reference = if seconds.saturating_sub(self.last_update) >= self.filter as u64 {
                old
            } else {
                self.reference_b
            };
            if !bins_fit(old, new) || !bins_fit(reference, new) {
                return None;
            }
        }

        // At fixed state the continuous net output is k*y*q/(x+s*q),
        // where s=k for an input fee, 1 for an output fee. Differentiate
        // before integer rounding. Compounding affects only the next trade.
        let k = retained as f64 / DEN as f64;
        let s = if on_input { k } else { 1.0 };
        let d = x as f64 + s * input as f64;
        let price = k * x as f64 * y as f64 / (d * d);
        Some((if input == 0 { 0 } else { credit }, price))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn symmetric() -> Curve {
        Curve {
            real: [1_000_000; 2],
            balance: [1_000_000; 2],
            cliff: 10_000_000,
            ..Curve::default()
        }
    }

    #[test]
    fn fixture_net_amounts_and_dust() {
        let pool = Curve {
            real: [943_541_840_472_176, 5_174_829_672],
            virtuals: [0, 86_482_952_088],
            balance: [943_541_840_472_176, 5_208_852_680],
            cliff: 500_000,
            mode: 1,
            ..Curve::default()
        };
        let amount = |dir, q| pool.quote_at(dir, q, 1, 1, false).map(|(out, _)| out);
        assert_eq!(amount(0, 1_000_000_000), Some(97_093));
        assert_eq!(amount(1, 10_000_000), Some(102_879_125_346));
        assert_eq!(amount(1, 1), None);
        assert_eq!(amount(0, u64::MAX), None);
        assert_eq!(amount(2, 0), None);
    }

    #[test]
    fn marginal_prices_bracket_realized_rates_in_both_directions() {
        for mode in 0..=2 {
            let pool = Curve {
                mode,
                compound: if mode == 2 { 10_000 } else { 0 },
                ..symmetric()
            };
            for dir in 0..=1 {
                let quote = |q| pool.quote_at(dir, q, 1, 1, false).unwrap();
                let (mut prev_out, mut prev_price) = quote(0);
                assert_eq!(prev_out, 0);
                assert!((prev_price - 0.99).abs() < 1e-14);
                for q in (100_000..=2_000_000).step_by(100_000) {
                    let (out, price) = quote(q);
                    let avg = (out - prev_out) as f64 / 100_000.0;
                    assert!(price > 0.0 && price < avg && avg < prev_price);
                    (prev_out, prev_price) = (out, price);
                }
                let on_input = mode != 0 && dir == 1;
                assert_eq!(quote(100_000).0, if on_input { 90_081 } else { 89_999 });
            }
        }
    }

    #[test]
    fn clock_selection_activation_and_dynamic_rate() {
        let mut pool = Curve {
            schedule: 1,
            activation: 100,
            reduction: 1_000_000,
            periods: 3,
            frequency: 10,
            ..symmetric()
        };
        assert!(pool.quote_at(0, 0, 99, 110, false).is_none());
        assert!(pool.quote_at(0, 0, 110, 99, true).is_none());
        assert!(pool.quote_at(0, 0, 0, 110, true).is_none());
        assert!(pool.quote_at(0, 0, 110, 0, false).is_none());
        assert!((pool.quote_at(0, 0, 99, 110, true).unwrap().1 - 0.991).abs() < 1e-14);
        assert_eq!(pool.rate(109), Some(10_000_000));
        assert_eq!(pool.rate(110), Some(9_000_000));
        assert_eq!(pool.rate(190), Some(7_000_000));
        pool.schedule = 2;
        pool.reduction = 1_000;
        pool.dynamic = true;
        pool.volatility = 100_000;
        pool.control = 10_000;
        assert_eq!(pool.rate(130), Some(7_291_000));
        pool.volatility = (1 << 24) - 1;
        pool.control = (1 << 24) - 1;
        assert_eq!(pool.rate(130), Some(MAX_RATE));
        assert!((pool.quote_at(1, 0, 130, 1, false).unwrap().1 - 0.11).abs() < 1e-14);
        pool.reduction = 10_000;
        assert!(!pool.valid());
    }

    #[test]
    fn virtual_reserves_do_not_fund_withdrawals() {
        let mut pool = Curve {
            real: [1_000, 0],
            balance: [1_000, 0],
            virtuals: [0, 1_000],
            ..symmetric()
        };
        for q in [0, 10] {
            assert!(pool.quote_at(0, q, 1, 1, false).is_none());
            assert!(pool.quote_at(1, q, 1, 1, false).is_some());
        }
        pool.real[1] = 10;
        pool.balance[1] = 10;
        assert_eq!(pool.quote_at(0, 9, 1, 1, false).unwrap().0, 8);
        assert!(pool.quote_at(0, 10, 1, 1, false).is_none());
        // At 89% the smallest gross output yielding one atom is ten.
        pool.cliff = MAX_RATE;
        assert!(pool.quote_at(0, 0, 1, 1, false).is_none());
    }

    #[test]
    fn directions_with_narrow_liquidity_and_input_fee_rounding() {
        let narrow = Curve {
            real: [2_500_000, 3],
            balance: [2_500_000, 3],
            virtuals: [0, 999_997],
            cliff: 500_000,
            ..symmetric()
        };
        assert_eq!(narrow.routing_bounds(0, 1, 1, false), Some((6, 7)));
        let amplified = Curve {
            real: [1_000_000_000_000, 100_000_000],
            balance: [1_000_000_000_000, 100_000_000],
            mode: 1,
            ..symmetric()
        };
        assert_eq!(amplified.quote_at(1, 2, 1, 1, false).unwrap().0, 9999);
        let (lower, upper) = amplified.routing_bounds(1, 1, 1, false).unwrap();
        assert_eq!(lower, 1_010_102);
        assert!(amplified.quote_at(1, upper, 1, 1, false).is_some());
        assert!(amplified.quote_at(1, upper + 1, 1, 1, false).is_none());
        let invalid = Curve {
            schedule: 1,
            periods: 1,
            frequency: 1,
            reduction: 9_500_001,
            ..symmetric()
        };
        assert!(!invalid.valid_for_pool());
    }

    #[test]
    fn post_trade_overflows_reject_the_quote() {
        let mut pool = Curve {
            real: [u64::MAX, 1_000],
            balance: [u64::MAX, 1_000],
            virtuals: [0, u64::MAX - 100_100],
            mode: 2,
            ..symmetric()
        };
        assert!(pool.quote_at(1, 100_000, 1, 1, false).is_some());
        // Net input fits, but compounding the LP share overflows effective B.
        pool.compound = 10_000;
        assert!(pool.quote_at(1, 100_000, 1, 1, false).is_none());
        let pool = Curve {
            dynamic: true,
            real: [1_000; 2],
            reference_b: u64::MAX,
            last_update: 100,
            filter: 10,
            ..symmetric()
        };
        assert!(pool.quote_at(0, 100, 1, 109, false).is_none());
        assert!(pool.quote_at(0, 100, 1, 110, false).is_some());
    }
}
