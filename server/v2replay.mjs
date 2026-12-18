// Replay finalized pool operations using the integer arithmetic in LeanAmmV2/Fees.lean
// and LeanAmmV2/Program.lean. All input and output amounts are raw token units.
import { decode as base58Decode, encode as base58Encode, TOKEN as SPL, TOKEN_2022 as EXT } from "./v2state.mjs";
import { V2_PROGRAM as AMM } from "./v2deployment.mjs";

const DEN = 1000000000n,
  MAX = (1n << 64n) - 1n;
const min = (x, y) => (x < y ? x : y);
const ceil = (a, b) => (a + b - 1n) / b;
const u = (d, n) => d.readBigUInt64LE(n);
const key = (d, n) => base58Encode(d.subarray(n, n + 32));
const requireData = (condition) => {
  if (!condition) throw Error("Lean AMM: incomplete or mismatched finalized history");
};
function sqrt(n) {
  let x = n,
    y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

const bins = (x, y) => (!x || !y ? 16777215n : ((x > y ? x - y : y - x) * 20000n) / min(x, y));

export function split(rate, basis) {
  const cut = rate < 5000000n ? rate / 2n : 2500000n + (rate > 10000000n ? (rate - 10000000n) / 10n : 0n);
  return { fee: ceil(basis * rate, DEN), protocol: ceil(basis * cut, DEN) };
}

// LeanAmmV2/Fees.lean and Program.lean. Use execution-time rates and integer rounding.
// Time decay refreshes the reference for the NEXT volatility update.
function rateAt(d, point, volatility) {
  let base = u(d, 288);
  if (d[14]) {
    requireData(point >= u(d, 320) && d[14] <= 2);
    let n = min(u(d, 296), (point - u(d, 320)) / u(d, 304));
    if (d[14] === 1) base -= n * u(d, 312);
    else {
      const scale = 10n ** 18n;
      let f = scale,
        x = (10000n - u(d, 312)) * (scale / 10000n);
      for (; n > 0n; n >>= 1n) {
        if (n & 1n) f = (f * x) / scale;
        x = (x * x) / scale;
      }
      base = (base * f) / scale;
    }
  }
  const dynamic = d[15] ? ceil(volatility ** 2n * BigInt(d.readUInt32LE(340)), 100000000000n) : 0n;
  return min(base + dynamic, 890000000n);
}

// The prior snapshot can only be a verified finalized bank. Its counters
// initialize the next interval without replaying earlier pages a second time.
export function createReplay(d, prior) {
  const mints = [key(d, 16), key(d, 48)],
    proto = [0n, 0n];
  let r = [0n, 0n],
    v = [0n, 0n],
    liq = 0n,
    ref = 0n,
    vol = 0n,
    prev = 0n,
    last = 0n,
    created = false;
  if (prior) {
    requireData(
      prior.subarray(0, 176).equals(d.subarray(0, 176)) && prior.subarray(288, 344).equals(d.subarray(288, 344))
    );
    for (const i of [0, 1]) {
      r[i] = u(prior, 176 + 8 * i);
      v[i] = u(prior, 192 + 8 * i);
      proto[i] = u(prior, 272 + 8 * i);
    }
    liq = u(prior, 208);
    last = u(prior, 344);
    vol = u(prior, 352);
    prev = u(prior, 360);
    ref = u(prior, 368);
    created = true;
  }
  const cap = BigInt(d.readUInt32LE(336));
  function apply(e) {
    const b = e.d,
      tag = b[0],
      time = BigInt(e.clock ?? e.time);
    if (tag === 0) {
      requireData(!created && b.length >= 96);
      created = true;
      r = [...e.credit];
      v = [u(b, 48), u(b, 56)];
      const a = r[0] + v[0],
        q = r[1] + v[1];
      // fundPool permits two empty vaults when both effective reserves
      // (real + virtual) are positive and each fits in a u64.
      requireData(a > 0n && a <= MAX && q > 0n && q <= MAX);
      liq = a * q <= MAX ? sqrt(a * q) : sqrt(a) * sqrt(q);
      requireData(liq >= 1000n); // Program.lean minLiquidity
      ref = q;
      last = time;
      return;
    }
    requireData(created);
    if (tag === 6) {
      requireData(b[1] <= 1);
      proto[b[1]] = 0n;
      return;
    }
    if (tag === 4 || tag === 5 || tag === 8) return;
    if (tag === 7) {
      // adjustSide pulls the requested increase but books only the
      // spendable credit. A decrease debits the full difference.
      r = r.map((old, i) => {
        const target = u(b, 1 + 8 * i);
        requireData(e.sent?.[i] === (target > old ? target - old : 0n));
        return target > old ? old + e.credit[i] : target;
      });
      v = [u(b, 17), u(b, 25)];
      requireData(r.every((x, i) => x + v[i] > 0n && x + v[i] <= MAX));
      ref = r[1] + v[1];
      vol = prev = 0n;
      return;
    }
    if (tag === 1 || tag === 2) {
      // Only addStep needs a nonzero real reserve for share pricing.
      if (tag === 1) requireData(liq > 0n && (r[0] > 0n || r[1] > 0n));
      const share = (i) => (r[i] ? (e.credit[i] * liq) / r[i] : MAX);
      const change = tag === 1 ? min(share(0), share(1)) : -u(b, 1);
      const next = liq + change;
      r = r.map((x, i) => {
        const delta = change > 0n ? ceil(x * change, liq) : (x * change) / liq;
        if (tag === 1) requireData(change > 0n && e.credit[i] - delta === e.refund?.[i]);
        return x + delta;
      });
      v = v.map((x) => (x * next) / liq);
      ref = (ref * next) / liq;
      liq = next;
      return;
    }
    requireData(tag === 3 && b[1] <= 1 && d[11] <= 2);
    const i = b[1],
      j = 1 - i,
      inputFee = d[11] !== 0 && i === 1;
    const old = r[1] + v[1],
      elapsed = time > last ? time - last : 0n;
    if (d[15] && elapsed >= BigInt(d.readUInt16LE(330))) {
      ref = old;
      prev = elapsed < BigInt(d.readUInt16LE(332)) ? (vol * BigInt(d.readUInt16LE(334))) / 10000n : 0n;
    }
    const rate = rateAt(d, d[13] ? time : BigInt(e.slot), vol);
    const paid = e.credit[i],
      net = paid - (inputFee ? ceil(paid * rate, DEN) : 0n);
    const gross = (net * (r[j] + v[j])) / (r[i] + v[i] + net);
    const { fee, protocol } = split(rate, inputFee ? paid : gross);
    const side = inputFee ? i : j,
      compound = ((fee - protocol) * BigInt(d.readUInt16LE(328))) / 10000n;
    requireData(net > 0n && gross - (inputFee ? 0n : fee) === e.out && gross < r[j]);
    r[i] += net;
    r[j] -= gross;
    r[side] += compound;
    proto[side] += protocol;
    if (d[15]) {
      const y = r[1] + v[1];
      vol = min(cap, prev + min(cap, bins(y, ref)) * 10000n);
      if (bins(y, old) > 0n) last = time;
    }

    return {
      time: e.time,
      slot: e.slot,
      instruction: e.instruction,
      mintIn: mints[i],
      mintOut: mints[j],
      amountIn: u(b, 2),
      grossOut: gross,
      feeMint: mints[side],
      fee,
      protocol,
    };
  }
  function verify() {
    requireData(
      created &&
        liq === u(d, 208) &&
        [0, 1].every(
          (i) => r[i] === u(d, 176 + 8 * i) && v[i] === u(d, 192 + 8 * i) && proto[i] === u(d, 272 + 8 * i)
        )
    );
    if (d[15]) requireData(vol === u(d, 352) && ref === u(d, 368) && prev === u(d, 360) && last === u(d, 344));
  }
  return { apply, verify };
}

export function eventsOf(tx, pool, account) {
  const m = tx.transaction.message,
    meta = tx.meta,
    lookup = meta.loadedAddresses;
  const ids = [...m.accountKeys, ...(lookup?.writable || []), ...(lookup?.readonly || [])];
  const group = new Map(meta.innerInstructions.map((g) => [g.index, g.instructions]));
  const all = [];
  m.instructions.forEach((root, index) => {
    for (const ix of [root, ...(group.get(index) || [])]) {
      all.push({
        program: ids[ix.programIdIndex],
        keys: ix.accounts.map((k) => ids[k]),
        indices: ix.accounts,
        depth: ix === root ? 1 : ix.stackHeight,
        raw: ix.data,
      });
    }
  });
  const events = [];
  const vaults = [key(account, 80), key(account, 112)];
  const mints = [key(account, 16), key(account, 48)];
  for (const [idx, ix] of all.entries()) {
    if (ix.program !== AMM) continue;
    const d = Buffer.from(base58Decode(ix.raw)),
      tag = d[0];
    if (ix.keys[tag === 6 ? 0 : 1] !== pool) continue;
    if (tag === 3) {
      const i = d[1],
        j = 1 - i;
      requireData(
        i <= 1 &&
          ix.keys[3] === mints[i] &&
          ix.keys[4] === mints[j] &&
          ix.keys[5] === vaults[i] &&
          ix.keys[6] === vaults[j]
      );
    }
    const e = { time: tx.blockTime, slot: tx.slot, instruction: idx, d, credit: [0n, 0n], out: 0n };
    events.push(e);
    if (![0, 1, 3, 7].includes(tag)) continue;
    requireData(ix.depth >= 1);
    const incoming = [0n, 0n],
      refunds = [0n, 0n];
    e.sent = incoming;
    e.refund = refunds;
    let end = idx + 1;
    while (end < all.length && all[end].depth > ix.depth) end++;
    const children = all.slice(idx + 1, end);
    // AddLiquidity may return excess directly to the original depositor.
    // Match only the same instruction's direct payout, never another CPI.
    const returned = new Set();
    if (tag === 1)
      for (const a of children) {
        if (a.depth !== ix.depth + 1 || ![SPL, EXT].includes(a.program)) continue;
        const i = vaults.indexOf(a.keys[0]);
        if (i < 0) continue;
        const data = Buffer.from(base58Decode(a.raw));
        requireData(
          data[0] === 12 &&
            a.keys[1] === mints[i] &&
            a.keys[2] === ix.keys[9 + i] &&
            a.keys[0] === ix.keys[7 + i] &&
            a.program === ix.keys[11 + i] &&
            !refunds[i]
        );
        refunds[i] = u(data, 1);
        returned.add(a);
      }
    for (const child of children) {
      if (child.depth !== ix.depth + 1 || ![SPL, EXT].includes(child.program)) continue;
      const data = Buffer.from(base58Decode(child.raw));
      if (data[0] !== 12) continue;
      const [src, mint, dst] = child.keys,
        i = vaults.indexOf(dst);
      if (i >= 0) {
        const gross = u(data, 1);
        requireData(mint === mints[i] && !incoming[i]);
        incoming[i] = gross;
        if (child.program === SPL || !(account.readUInt32LE(376 + 4 * i) & 2)) e.credit[i] = gross;
        else {
          // A transfer-tax mint must use measured historical credits. Reject
          // ambiguous deltas. A refund debits its gross amount from the
          // vault even if the recipient pays a second transfer tax.
          requireData(
            !all.some(
              (a) =>
                a !== child &&
                !returned.has(a) &&
                [SPL, EXT].includes(a.program) &&
                a.keys.includes(dst) &&
                [3, 12, 26].includes(base58Decode(a.raw)[0])
            )
          );
          const balance = (rows) =>
            rows.find((x) => x.accountIndex === child.indices[2] && x.mint === mint)?.uiTokenAmount?.amount;
          const pre = balance(meta.preTokenBalances),
            post = balance(meta.postTokenBalances);
          requireData(post != null && (pre != null || tag === 0));
          e.credit[i] = BigInt(post) - BigInt(pre ?? 0) + refunds[i];
          requireData(e.credit[i] >= 0n && e.credit[i] <= gross);
        }
      }
      if (tag === 3 && vaults.includes(src)) {
        requireData(src === vaults[1 - d[1]] && mint === mints[1 - d[1]] && !e.out);
        e.out = u(data, 1);
      }
    }
    if (tag === 3) requireData(incoming[d[1]] === u(d, 2) && e.out > 0n);
    else if (tag !== 7)
      requireData(incoming[0] === u(d, tag === 0 ? 64 : 1) && incoming[1] === u(d, tag === 0 ? 72 : 9));
  }
  return events;
}
