//! Pure arithmetic in raw token units. See LeanAmmV2/Fees.lean and
//! Program.swapRate, swapStep and swapAfter in the deployed source archive.
const DEN: u64 = 1_000_000_000;
const SCALE: u128 = 1_000_000_000_000_000_000;
const CAP: u64 = 890_000_000;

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

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Fill {
    pub amount: u64,
    pub fee: u64,
    pub rate: u64,
    pub fee_side: usize,
}

fn fee(basis: u64, rate: u64) -> u64 {
    ((basis as u128 * rate as u128).div_ceil(DEN as u128)) as u64
}

fn bins_fit(a: u64, b: u64) -> bool {
    let low = a.min(b);
    low == 0 || a.abs_diff(b) as u128 * 20_000 / low as u128 <= u64::MAX as u128
}

impl Curve {
    pub fn valid(&self) -> bool {
        let periods_ok = self.periods > 0 && self.frequency > 0 && self.reduction > 0;
        let schedule_ok = match self.schedule {
            0 => true,
            1 => {
                periods_ok
                    && self
                        .reduction
                        .checked_mul(self.periods)
                        .is_some_and(|x| x <= self.cliff)
            }
            2 => periods_ok && self.reduction < 10_000,
            _ => false,
        };
        schedule_ok
            && self.periods <= 65535
            && (500_000..=CAP).contains(&self.cliff)
            && self.mode <= 2
            && self.compound <= 10_000
            && (self.mode == 2 || self.compound == 0)
            && (!self.dynamic || (self.volatility < (1 << 24) && self.control < (1 << 24)))
            && (0..2).all(|i| self.real[i].checked_add(self.virtuals[i]).is_some())
    }

    // Caller has validated the curve at update time. Time can advance while
    // quotes share a snapshot. The stored volatility sets this trade's rate.
    fn rate(&self, point: u64) -> Option<u64> {
        let elapsed = point.checked_sub(self.activation)?;
        let mut base = self.cliff;
        if self.schedule != 0 {
            let mut n = self.periods.min(elapsed.checked_div(self.frequency)?);
            if self.schedule == 1 {
                base = base.checked_sub(n.checked_mul(self.reduction)?)?;
            } else {
                let mut x = (10_000 - self.reduction) as u128 * (SCALE / 10_000);
                let mut factor = SCALE;
                while n > 0 {
                    if n & 1 != 0 {
                        factor = factor * x / SCALE;
                    }
                    x = x * x / SCALE;
                    n >>= 1;
                }
                base = (base as u128 * factor / SCALE) as u64;
            }
        }
        let variable = if self.dynamic {
            ((self.volatility as u128).pow(2) * self.control as u128).div_ceil(100_000_000_000)
                as u64
        } else {
            0
        };
        Some((base + variable).min(CAP))
    }

    pub fn fill(&self, dir: usize, input: u64, point: u64, seconds: u64) -> Option<Fill> {
        if dir > 1 || input == 0 {
            return None;
        }
        let out = 1 - dir;
        let rate = self.rate(point)?;
        let on_input = dir == 1 && self.mode != 0;
        let net = if on_input {
            input.checked_sub(fee(input, rate))?
        } else {
            input
        };
        self.balance[dir].checked_add(input)?;
        let x = self.real[dir].checked_add(self.virtuals[dir])?;
        let y = self.real[out].checked_add(self.virtuals[out])?;
        if net == 0 || x == 0 || y == 0 {
            return None;
        }
        let gross = (net as u128 * y as u128 / x.checked_add(net)? as u128) as u64;
        if gross == 0 || gross >= self.real[out] {
            return None;
        }
        let basis = if on_input { input } else { gross };
        let total = fee(basis, rate);
        let proto_rate = if rate < 5_000_000 {
            rate / 2
        } else {
            2_500_000 + rate.saturating_sub(10_000_000) / 10
        };
        let lp = total.checked_sub(fee(basis, proto_rate))?;
        let comp = (lp as u128 * self.compound as u128 / 10_000) as u64;
        let new_in = x
            .checked_add(net)?
            .checked_add(if on_input { comp } else { 0 })?;
        let amount = if on_input {
            gross
        } else {
            gross.checked_sub(total)?
        };
        if amount == 0 {
            return None;
        }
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
        Some(Fill {
            amount,
            fee: total,
            rate,
            fee_side: if on_input { dir } else { out },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Curve {
        Curve {
            real: [943_541_840_472_176, 5_174_829_672],
            virtuals: [0, 86_482_952_088],
            balance: [943_541_840_472_176, 5_208_852_680],
            cliff: 500_000,
            mode: 1,
            ..Curve::default()
        }
    }
    #[test]
    fn net_credits_and_rounding() {
        let c = sample();
        assert!(c.valid());
        assert_eq!(
            c.fill(0, 1_000_000_000, 1, 1),
            Some(Fill {
                amount: 97093,
                fee: 49,
                fee_side: 1,
                rate: 500000
            })
        );
        assert_eq!(
            c.fill(1, 10_000_000, 1, 1),
            Some(Fill {
                amount: 102879125346,
                fee: 5000,
                fee_side: 1,
                rate: 500000
            })
        );
        assert_eq!(c.fill(1, 1, 1, 1), None);
        assert_eq!(c.fill(0, u64::MAX, 1, 1), None);
        let mut c = c;
        c.real[1] = 0;
        assert!(c.fill(0, 1_000_000_000, 1, 1).is_none());
        assert!(c.fill(1, 1_000_000_000, 1, 1).is_some());
    }
    #[test]
    fn schedule_boundaries() {
        let mut c = Curve {
            activation: 100,
            cliff: 10_000_000,
            periods: 3,
            frequency: 10,
            schedule: 1,
            reduction: 1_000_000,
            ..sample()
        };
        assert!(c.valid());
        assert_eq!(c.rate(99), None);
        assert_eq!(c.rate(109), Some(10_000_000));
        assert_eq!(c.rate(110), Some(9_000_000));
        assert_eq!(c.rate(150), Some(7_000_000));
        c.schedule = 2;
        c.reduction = 1000;
        assert!(c.valid());
        assert_eq!(c.rate(130), Some(7_290_000));
        c.dynamic = true;
        c.volatility = 100_000;
        c.control = 10_000;
        assert_eq!(c.rate(130), Some(7_291_000));
        c.control = 16_777_215;
        c.volatility = 16_777_215;
        assert_eq!(c.rate(130), Some(CAP));
        c.reduction = 10_000;
        assert!(!c.valid());
    }
    #[test]
    fn rejects_depletion_and_invalid_state() {
        let mut c = Curve {
            real: [1234, 1],
            virtuals: [0, 85_000],
            balance: [1234, 1],
            ..sample()
        };
        assert_eq!(c.fill(0, 150, 1, 1), None);
        c.virtuals[1] = u64::MAX;
        assert!(!c.valid());
        assert!(!bins_fit(u64::MAX, 1));
        assert!(bins_fit(u64::MAX, 0));
        c = sample();
        c.balance[1] = u64::MAX;
        assert_eq!(c.fill(1, 100_000, 1, 1), None);
        c = sample();
        c.mode = 2;
        c.compound = 10001;
        assert!(!c.valid());
    }
}
