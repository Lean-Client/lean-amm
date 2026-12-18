// Pure account and quote logic shared by the browser and indexer.
// Callers verify the account owner and authority PDA before listing a pool.
export const U64 = (1n << 64n) - 1n, DEN = 1_000_000_000n, SCALE = 10n ** 18n;
const ceil = (a, b) => (a + b - 1n) / b;
const min = (a, b) => a < b ? a : b;

function fields(bytes, magic, size, encode) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== size ||
      [...magic].some((ch, i) => ch.charCodeAt(0) !== bytes[i])) throw Error("Unexpected v2 account");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    u64: i => view.getBigUint64(i, true),
    u128: i => view.getBigUint64(i, true) | (view.getBigUint64(i + 8, true) << 64n),
    u16: i => view.getUint16(i, true),
    u32: i => view.getUint32(i, true),
    key: i => encode(bytes.subarray(i, i + 32)),
  };
}

export function readPool(bytes, encode) {
  const { u64, u128, u16, u32, key } = fields(bytes, "LEANAMM2", 1024, encode);
  const token = (i, who) => ({
    mint: key(16 + 32*i), vault: key(80 + 32*i), decimals: bytes[9+i],
    reserve: u64(176+8*i), virtual: u64(192+8*i), owed: u64(256+8*i), protocol: u64(272+8*i),
    // These authorities were recorded at creation. Refresh mint accounts before signing.
    flags: u32(376+4*i),
    authorities: Object.fromEntries(["permanentDelegate","freeze","transferHook","pause"].map((name,j) => {
      const start = who + j*32;
      return [name, bytes.subarray(start,start+32).some(Boolean) ? key(start) : null];
    })),
  });
  return {
    version: 2, bump: bytes[8], auth: key(144), creator: key(392),
    a: token(0,424), b: token(1,552), liquidity: u64(208), permanent: u64(216), positions: u64(384),
    accA: u128(224), accB: u128(240), compound: u16(328),
    filter: u16(330), decay: u16(332), dynamicReduction: u16(334), maxVolatility: u32(336),
    lastUpdate: u64(344), volatilityRef: u64(360), referenceB: u64(368),
    mode: bytes[11], adjustable: !!bytes[12], byTime: !!bytes[13], schedule: bytes[14],
    dynamic: !!bytes[15], cliff: u64(288), periods: u64(296), frequency: u64(304), reduction: u64(312),
    activation: u64(320), volatility: u64(352), control: BigInt(u32(340)),
  };
}

export function readPosition(bytes, encode) {
  const { u64, u128, key } = fields(bytes, "LEANPOS2", 320, encode);
  return { pool: key(8), nft: key(40), unlocked: u64(72), permanent: u64(80), vesting: u64(88),
    cliff: u64(96), frequency: u64(104), cliffAmount: u64(112), perPeriod: u64(120),
    periods: u64(128), released: u64(136),
    checkpointA: u128(144), checkpointB: u128(160), pendingA: u64(176), pendingB: u64(184) };
}

export function protocolRate(rate) {
  return rate < 5_000_000n ? rate / 2n : 2_500_000n + (rate > 10_000_000n ? (rate-10_000_000n)/10n : 0n);
}

export function feeRate(p, point) {
  if (point < p.activation) throw Error("Pool is not active");
  let base = p.cliff;
  if (p.schedule && p.frequency) {
    let n = min(p.periods, (point-p.activation)/p.frequency);
    if (p.schedule === 1) base -= p.reduction * n;
    else {
      let factor = SCALE, x = (10_000n-p.reduction) * (SCALE/10_000n);
      for (; n > 0n; n >>= 1n) {
        if (n & 1n) factor = factor*x/SCALE;
        x = x*x/SCALE;
      }
      base = base*factor/SCALE;
    }
  }
  const variable = p.dynamic ? ceil(p.volatility**2n*p.control, 100_000_000_000n) : 0n;
  return min(base + variable, 890_000_000n);
}

export function transferFee(amount, config) {
  if (!config) return 0n;
  if (typeof config.bps !== "bigint" || config.bps < 0n || config.bps > 10_000n ||
      typeof config.maximum !== "bigint" || config.maximum < 0n || config.maximum > U64) throw Error("Invalid transfer fee");
  return min(config.maximum, ceil(amount*config.bps,10_000n));
}

// Program.deltaBins uses an exact 128-bit product, then rejects quotients
// that cannot fit UInt64. Zero selects its fixed sentinel before division.
function binsFit(x,y) {
  const lo=min(x,y), hi=x>y?x:y;
  return lo===0n || (hi-lo)*20_000n/lo<=U64;
}

// Use the active epoch's transfer fee configuration from each mint. Hook
// behavior and vault balances still require simulation before wallet approval.
export function quote(p, aToB, amount, { slot, unixTime, feeA, feeB }) {
  const [input,output,fi,fo] = aToB ? [p.a,p.b,feeA,feeB] : [p.b,p.a,feeB,feeA];
  if (typeof aToB !== "boolean" || typeof amount !== "bigint" || amount <= 0n || amount > U64 ||
      !p.liquidity || p.compound > 10_000 || p.mode > 2) return null;
  if (((input.flags & 2) && !fi) || ((output.flags & 2) && !fo)) throw Error("Read the active transfer fees");
  const point = p.byTime ? unixTime : slot;
  if (typeof point !== "bigint") throw Error("Missing chain clock");
  if (point < p.activation) return null;
  const rate = feeRate(p,point), onInput = p.mode !== 0 && !aToB;
  const paid = amount-transferFee(amount,fi);
  const net = paid-(onInput ? ceil(paid*rate,DEN) : 0n);
  const x = input.reserve+input.virtual, y = output.reserve+output.virtual;
  if (net <= 0n || !x || !y || x+net > U64 || y > U64) return null;
  if ((input.balance ?? (input.reserve + input.owed + input.protocol)) + paid > U64) return null;
  const gross = net*y/(x+net);
  if (!gross || gross >= output.reserve) return null;
  const basis = onInput ? paid : gross;
  const total = ceil(basis*rate,DEN), protocol = ceil(basis*protocolRate(rate),DEN);
  const compounded = (total-protocol)*BigInt(p.compound)/10_000n;
  if (onInput && x+net+compounded > U64) return null;
  if (p.dynamic) {
    // swapRate refreshes the reference on wall time even on a slot schedule.
    // swapAfter checks it and the previous reserve against the new effective B.
    if (typeof unixTime!=="bigint") throw Error("Missing chain clock");
    const oldB=p.b.reserve+p.b.virtual;
    const nextB=aToB ? oldB-gross+compounded : oldB+net+(onInput?compounded:0n);
    const elapsed=unixTime>p.lastUpdate ? unixTime-p.lastUpdate : 0n;
    const reference=elapsed>=BigInt(p.filter) ? oldB : p.referenceB;
    if (!binsFit(oldB,nextB) || !binsFit(reference,nextB)) return null;
  }
  const sent = gross-(onInput ? 0n : total);
  const received = sent-transferFee(sent,fo);
  if (received <= 0n) return null;
  return { received, sent, rate, onInput, total, protocol, compounded, lp: total-protocol-compounded,
    inputFee: amount-paid, outputFee: sent-received, feeMint: onInput ? input.mint : output.mint };
}

// These checks mirror LeanAmmV2/Program.lean. Keep all raw token quantities,
// points and rates as BigInts, including values entered in forms.
export function requireU64(x, name) {
  if (typeof x !== "bigint" || x < 0n || x > U64) throw Error("Invalid " + name);
  return x;
}

export function pointOf(pool) {
  return requireU64(pool.byTime ? pool.clock.unixTime : pool.clock.slot, "chain clock");
}

export function quoteSwap(pool, aToB, amount) {
  if (pool.version !== 2 || pool.blocked || pool.impaired || !pool.active) return null;
  return quote(pool, aToB, amount, { ...pool.clock, feeA: pool.infoA.fee, feeB: pool.infoB.fee });
}

function termsOf(opts, clock) {
  const terms = {
    byTime: true, adjustable: false, dynamic: false, mode: 1, schedule: 0, compound: 0,
    filter: 0, decay: 0, dynamicReduction: 0, maxVolatility: 0, control: 0,
    activation: 0n, periods: 0n, frequency: 0n, reduction: 0n, virtualA: 0n, virtualB: 0n,
    ...opts,
  };
  for (const k of ["byTime", "adjustable", "dynamic"]) {
    if (typeof terms[k] !== "boolean") throw Error("Invalid " + k);
  }
  for (const k of ["sendA", "sendB", "cliff", "periods", "frequency", "reduction", "activation", "virtualA", "virtualB"]) {
    requireU64(terms[k], k);
  }
  for (const [k, limit] of Object.entries({
    mode: 2, schedule: 2, compound: 10000, filter: 65535, decay: 65535,
    dynamicReduction: 9999, maxVolatility: 16777215, control: 16777215,
  })) {
    if (!Number.isInteger(terms[k]) || terms[k] < 0 || terms[k] > limit) throw Error("Invalid " + k);
  }
  const { mode, compound, cliff, periods, frequency, reduction, schedule,
    dynamic, filter, decay, activation, byTime } = terms;
  // Only new pool instructions use these terms. Existing mode-0 pools
  // continue to price, accrue and pay fees in each swap's output token.
  if (mode === 0) throw Error("New pools collect fees in the quote token. Choose mode 1 or 2.");
  if (compound && mode !== 2) throw Error("Select compounding to reinvest fees");
  if (dynamic && filter >= decay) throw Error("The decay period must exceed the filter period");
  if (cliff < 500_000n || cliff > 890_000_000n) throw Error("Pool fees range from 0.05% to 89%");
  if (periods > 65535n || (schedule && (!frequency || !periods || !reduction))) throw Error("Invalid fee schedule");
  if (schedule === 1 && reduction * periods > cliff) throw Error("Linear reduction exceeds the starting fee");
  if (schedule === 2 && reduction >= 10000n) throw Error("Exponential reduction must be below 100%");
  const horizon = frequency * periods;
  if (horizon > U64) throw Error("Fee schedule runs beyond the clock range");
  const last = feeRate({ ...terms, activation: 0n, dynamic: false }, horizon);
  if (last < 500_000n) throw Error("The ending fee must be at least 0.05%");
  const now = pointOf({ byTime, clock });
  if (activation && (activation < now || activation - now > (byTime ? 2678400n : 6696000n))) {
    throw Error("Activation must be within 31 days of the chain clock");
  }
  return terms;
}

function isqrt(n) {
  if (n < 2n) return n;
  let x = n, next = (x + 1n) / 2n;
  while (next < x) { x = next; next = (x + n / x) / 2n; }
  return x;
}

export function previewOpen(pair, opts) {
  if (pair.blocked || pair.positionBlocked) throw Error(pair.blocked || pair.positionBlocked);
  const terms = termsOf(opts, pair.clock);
  const { sendA, sendB, virtualA, virtualB } = terms;
  const reserveA = sendA - transferFee(sendA, pair.infoA.fee);
  const reserveB = sendB - transferFee(sendB, pair.infoB.fee);
  if ((sendA && !reserveA) || (sendB && !reserveB)) throw Error("Transfer fees would consume a full deposit");
  const a = requireU64(reserveA + virtualA, "effective A reserve");
  const b = requireU64(reserveB + virtualB, "effective B reserve");
  if (!a || !b || !(reserveA || reserveB)) throw Error("Fund the pool and give both sides positive effective reserves");
  const liquidity = a*b <= U64 ? isqrt(a*b) : isqrt(a) * isqrt(b);
  if (liquidity < 1000n) throw Error("The initial position must have at least 1,000 liquidity units");
  return { terms, reserveA, reserveB, liquidity };
}

function checkLiquidity(p) {
  if (p.positionBlocked) throw Error(p.positionBlocked);
  if (p.blocked || p.impaired) throw Error(p.blocked || "Pool vaults do not cover the books");
  if (!p.liquidity || !(p.a.reserve || p.b.reserve)) throw Error("The pool has no liquidity");
}

// Add measures each arrival, rounds each cost up and refunds the excess.
// Transfer fees can apply twice, once to each leg.
export function quoteAdd(pool, sendA, sendB) {
  checkLiquidity(pool);
  const { a, b, liquidity: liq } = pool;
  const arrival = (side, send, info) => {
    const n = requireU64(send, "deposit") - transferFee(send, info.fee);
    if (send && !n) throw Error("Transfer fees would consume a full deposit");
    if (send && !side.reserve) throw Error("Leave the empty side of this pool at zero");
    requireU64(side.balance + n, "vault balance after deposit");
    const shares = side.reserve ? requireU64(n*liq/side.reserve, "deposit shares") : U64;
    return { n, shares };
  };
  const x = arrival(a, sendA, pool.infoA), y = arrival(b, sendB, pool.infoB);
  const liquidity = min(x.shares, y.shares);
  if (!liquidity) throw Error("Deposit too small for one liquidity unit");
  const next = requireU64(liq + liquidity, "liquidity after deposit");
  const cost = (side, input) => {
    const pay = ceil(liquidity * side.reserve, liq);
    requireU64(side.reserve + pay + side.virtual * next / liq, "effective reserve after deposit");
    return { pay, refund: input.n - pay };
  };
  requireU64(pool.referenceB * next / liq, "price reference");
  const left = cost(a, x), right = cost(b, y);
  return { liquidity, payA: left.pay, payB: right.pay,
    refundA: left.refund - transferFee(left.refund, pool.infoA.fee),
    refundB: right.refund - transferFee(right.refund, pool.infoB.fee) };
}

// Minima in the instruction are gross. Find the smallest permitted debit
// that also meets the net tolerance under the current fee schedule. SPL
// fees are capped and round up, so the inverse has plateaus.
export function withdrawalFloor(gross, config, slipBps) {
  requireU64(gross,"withdrawal");
  if (!Number.isInteger(slipBps) || slipBps<0 || slipBps>10000) throw Error("Invalid slippage");
  const floor=n=>n ? (n*BigInt(10000-slipBps)/10000n || 1n) : 0n;
  let lo=floor(gross), hi=gross;
  const net=n=>n-transferFee(n,config);
  const target=floor(net(gross));
  if (net(lo) >= target) return lo;
  while (lo<hi) {
    const mid=(lo+hi)/2n;
    if (net(mid)<target) lo=mid+1n;
    else hi=mid;
  }
  return lo;
}

// The program checks withdrawal minima against gross amounts before transfer.
export function quoteRemove(pool, liquidity) {
  checkLiquidity(pool);
  if (!requireU64(liquidity, "withdrawal") || liquidity > pool.liquidity) throw Error("Invalid withdrawal");
  const grossA = liquidity * pool.a.reserve / pool.liquidity;
  const grossB = liquidity * pool.b.reserve / pool.liquidity;
  const netA = grossA - transferFee(grossA, pool.infoA.fee);
  const netB = grossB - transferFee(grossB, pool.infoB.fee);
  if (!(netA || netB)) throw Error("This withdrawal would return no tokens");
  return { grossA, grossB, netA, netB };
}

// A withdrawal or a new lock first refreshes vesting. Adjust only consults
// the stored lock fields. Fees accrue on all shares, including locked ones.
export function positionState(pool, pos) {
  const now = pointOf(pool);
  const periods = now < pos.cliff ? 0n : pos.frequency ? min(pos.periods, (now - pos.cliff) / pos.frequency) : pos.periods;
  const vested = now < pos.cliff ? 0n : pos.cliffAmount + pos.perPeriod * periods;
  const newly = vested > pos.released ? min(vested - pos.released, pos.vesting) : 0n;
  const shares = requireU64(pos.unlocked + pos.permanent + pos.vesting, "position liquidity");
  if (shares > pool.liquidity) throw Error("Position exceeds the pool liquidity");
  const claim = (acc, checkpoint, pending) => {
    const delta = BigInt.asUintN(128, acc - checkpoint);
    return min(U64, pending + ((shares * delta) >> 64n));
  };
  const claimA = claim(pool.accA, pos.checkpointA, pos.pendingA);
  const claimB = claim(pool.accB, pos.checkpointB, pos.pendingB);
  return { ...pos, available: pos.unlocked + newly, locked: pos.vesting - newly, claimA, claimB,
    netClaimA: claimA - transferFee(claimA, pool.infoA.fee),
    netClaimB: claimB - transferFee(claimB, pool.infoB.fee),
    canAdjust: pool.adjustable && pool.liquidity > 0n && !pool.blocked && !pool.positionBlocked && !pool.permanent &&
      !pos.permanent && !pos.vesting && pos.unlocked === pool.liquidity };
}
