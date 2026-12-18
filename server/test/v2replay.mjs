// Offline replay checks. Each expected bank snapshot is supplied independently of replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createReplay, eventsOf, split } from "../v2replay.mjs";
import { encode, decode, TOKEN, TOKEN_2022 } from "../v2state.mjs";
import { V2_PROGRAM } from "../v2deployment.mjs";

const key = (i) => encode(Buffer.alloc(32, i));
const [user, pool, auth, position, nft, a, b, va, vb, ua, ub] = Array.from({ length: 11 }, (_, i) => key(i + 1));
const keys = [user, pool, auth, position, nft, a, b, va, vb, ua, ub, TOKEN_2022, TOKEN, V2_PROGRAM, key(15)];
const invalid = /incomplete or mismatched finalized history/;
function put(bytes, fields) {
  for (const [at, value] of Object.entries(fields)) {
    if (typeof value === "string") bytes.set(decode(value), Number(at));
    else bytes.writeBigUInt64LE(BigInt(value), Number(at));
  }
  return bytes;
}
function bank(x, y, liquidity, extra = {}) {
  const d = Buffer.alloc(1024);
  d.write("LEANAMM2");
  d[9] = d[10] = 6;
  return put(d, { 16:a, 48:b, 80:va, 112:vb, 144:auth, 176:x, 184:y, 208:liquidity, 288:10_000_000, ...extra });
}
function instruction(tag, length, fields = {}) {
  const d = put(Buffer.alloc(length), fields);
  d[0] = tag;
  return d;
}
const create = (x, y, vx = 0, vy = 0) => ({
  time:100, slot:500, instruction:0, d:instruction(0, 96, { 48:vx, 56:vy, 64:x, 72:y }), credit:[BigInt(x), BigInt(y)],
});
function run(current, events, prior) {
  const replay = createReplay(current, prior);
  const trades = events.map(e => replay.apply(e)).filter(t => t !== undefined);
  replay.verify();
  return trades;
}
function transfer(programIdIndex, source, mint, destination, amount) {
  const d = instruction(12, 10, { 1:amount });
  d[9] = 6;
  return { programIdIndex, accounts:[source, mint, destination, source === 7 || source === 8 ? 2 : 0],
    data:encode(d), stackHeight:2 };
}
function tx(d, children, { time=101, slot=501, before, after, routed=false } = {}) {
  const balances = amount => amount == null ? [] : [{ mint:a, accountIndex:7, uiTokenAmount:{ amount:String(amount) } }];
  const forward = d[1] === 0;
  const accounts = d[0] !== 3 ? Array.from({ length:13 }, (_, i) => i) : forward
    ? [0,1,2,5,6,7,8,9,10,11,12] : [0,1,2,6,5,8,7,10,9,12,11];
  const root = { programIdIndex:13, accounts, data:encode(d) };
  const router = { programIdIndex:14, accounts:[], data:encode(Buffer.of(1)) };
  return { blockTime:time, slot, transaction:{ message:{
    accountKeys:keys.slice(0, 7), instructions:[routed ? router : root],
  } }, meta:{
    loadedAddresses:{ writable:keys.slice(7, 11), readonly:keys.slice(11) },
    preTokenBalances:balances(before), postTokenBalances:balances(after),
    innerInstructions:[{ index:0, instructions:routed
      ? [{ ...root, stackHeight:2 }, ...children.map(c => ({ ...c, stackHeight:c.stackHeight+1 }))] : children }],
  } };
}
function swap(amount, out, reverse = false, opts = {}) {
  const d = instruction(3, 20, { 2:amount, 10:1 });
  d[1] = Number(reverse);
  return tx(d, reverse
    ? [transfer(12,10,6,8,amount), transfer(11,7,5,9,out)]
    : [transfer(11,9,5,7,amount), transfer(12,8,6,10,out)], opts);
}

test("fee tiers, protocol cut plateaus and upward rounding", () => {
  for (const [rate, fee, protocol] of [[500_000,500,250], [5_000_000,5000,2500], [10_000_000,10000,2500], [50_000_000,50000,6500]]) {
    assert.deepEqual(split(BigInt(rate), 1_000_000n), { fee:BigInt(fee), protocol:BigInt(protocol) });
  }
  assert.deepEqual(split(10_000_000n, 1n), { fee:1n, protocol:1n });
});

test("routed swaps resolve loaded addresses and check both mint and vault pairs", () => {
  const state = bank(101000, 99010, 100000, { 280:3 });
  const trace = swap(1000, 980, false, { routed:true });
  const events = eventsOf(trace, pool, state);
  assert.deepEqual(run(state, [create(100000,100000), ...events]), [{
    time:101, slot:501, instruction:1, mintIn:a, mintOut:b, amountIn:1000n, grossOut:990n, feeMint:b, fee:10n, protocol:3n,
  }]);
  assert.deepEqual(eventsOf(trace, key(40), state), []);
  for (const index of [3,4,5,6]) {
    const changed = structuredClone(trace);
    changed.meta.innerInstructions[0].instructions[0].accounts[index] = 0;
    assert.throws(() => eventsOf(changed, pool, state), invalid);
  }
  for (const change of [
    xs => xs.pop(), xs => xs.splice(1,1), xs => xs.push(xs[1]), xs => xs[1].accounts[1] = 6,
    xs => xs[2].accounts[0] = 7, xs => xs[2].accounts[1] = 5, xs => xs[1].stackHeight++,
  ]) {
    const changed = structuredClone(trace);
    change(changed.meta.innerInstructions[0].instructions);
    assert.throws(() => eventsOf(changed, pool, state), invalid);
  }
  assert.throws(() => run(state, [create(100000,100000), { ...events[0], out:981n }]), invalid);
  assert.throws(() => run(state, events), invalid);
  assert.throws(() => run(state, [create(100000,100000)]), invalid);
});

test("checkpoint replay equals full replay with input and output fees, compounding, volatility decay and collection", () => {
  function snapshot(x, y, protocol, last, vol, prev, ref) {
    const d = bank(x, y, 100000, { 280:protocol, 344:last, 352:vol, 360:prev, 368:ref });
    d[11] = 1; d[15] = 1;
    d.writeUInt16LE(5000,328);
    d.writeUInt16LE(3,330);
    d.writeUInt16LE(30,332);
    d.writeUInt16LE(5000,334);
    d.writeUInt32LE(3_000_000,336);
    d.writeUInt32LE(100_000,340);
    return d;
  }
  const s0 = snapshot(100000,100000,0,100,0,0,100000);
  const s1 = snapshot(101000,99013,3,101,1990000,0,100000);
  const s2 = snapshot(100005,100004,6,105,2995000,995000,99013);
  const s3 = snapshot(102505,97584,15,155,3000000,0,100004);
  const s4 = put(Buffer.from(s3), { 280:0 });
  const e0 = create(100000,100000);
  const [e1] = eventsOf(swap(1000,980), pool, s1);
  const [e2] = eventsOf(swap(1000,995,true,{ time:105, slot:505, routed:true }), pool, s2);
  const [e3] = eventsOf(swap(2500,2392,false,{ time:155, slot:555 }), pool, s3);
  const collection = tx(Buffer.of(6,1), [], { time:156, slot:556 });
  collection.transaction.message.instructions[0].accounts = [1,2];
  const [e4] = eventsOf(collection, pool, s4);
  const full = run(s4, [e0,e1,e2,e3,e4]);
  const incremental = [run(s0,[e0]), run(s1,[e1],s0), run(s2,[e2],s1), run(s3,[e3],s2), run(s4,[e4],s3)].flat();
  assert.deepEqual(incremental, full);
  assert.deepEqual(full.map(t => [t.mintIn,t.mintOut,t.grossOut,t.feeMint,t.fee,t.protocol]), [
    [a,b,990n,b,10n,3n], [b,a,995n,b,14n,3n], [a,b,2439n,b,47n,9n],
  ]);
  assert.deepEqual(run(s4, [], s4), []);
  assert.throws(() => run(s1,[e0,e1],s0), invalid);
  assert.throws(() => run(s4,[e3,e4],s1), invalid);
  assert.throws(() => run(s4,[],s3), invalid);
  for (const offset of [16,80,176,184,192,200,208,272,280,288,328,340,344,352,360,368]) {
    const bad = Buffer.from(s2);
    bad[offset] ^= 1;
    assert.throws(() => run(bad,[e2],s1), invalid, "mismatch at byte " + offset);
  }
});

test("slot-based linear and time-based exponential fee schedules use execution points", () => {
  for (const [schedule, byTime, reduction, expected] of [[1,0,2_000_000,6], [2,1,5000,3]]) {
    const s = bank(101000,99010,100000,{ 280:schedule === 1 ? 3 : 2, 296:2, 304:5, 312:reduction, 320:byTime ? 100 : 500 });
    s[13] = byTime; s[14] = schedule;
    const trade = swap(1000,990-expected,false,{ time:112, slot:512 });
    const [e] = eventsOf(trade,pool,s);
    const [result] = run(s,[create(100000,100000),e]);
    assert.equal(result.fee,BigInt(expected));
    assert.throws(() => run(s,[create(100000,100000),{ ...e, [byTime ? "time" : "slot"]:99 }]),invalid);
  }
});

test("Token-2022 credits measure net deposits, gross swap volume and direct refunds only", () => {
  const taxed = (x,y,liq,extra) => {
    const d = bank(x,y,liq,extra);
    d.writeUInt32LE(2,376);
    return d;
  };
  const initial = create(10000,10000);
  const s0 = taxed(10000,10000,10000);
  const adjust = instruction(7,35,{ 1:20000, 9:9000 });
  const [adjusted] = eventsOf(tx(adjust,[transfer(11,9,5,7,10000),transfer(12,8,6,10,1000)],
    { before:10000, after:19900 }),pool,s0);
  assert.deepEqual(run(taxed(19900,9000,10000),[initial,adjusted]),[]);
  assert.throws(() => run(taxed(20000,9000,10000),[initial,adjusted]),invalid);
  const deposit = instruction(1,27,{ 1:202, 9:100 });
  const moves = [transfer(11,9,5,7,202),transfer(12,10,6,8,100),transfer(11,7,5,9,100)];
  const added = children => eventsOf(tx(deposit,children,{ before:10000, after:10100 }),pool,s0)[0];
  const e = added(moves);
  assert.deepEqual(e.credit,[200n,100n]);
  assert.deepEqual(e.refund,[100n,0n]);
  const s1 = taxed(10100,10100,10100);
  assert.deepEqual(run(s1,[e],s0),[]);
  assert.deepEqual(run(s0,[{ d:instruction(2,9,{ 1:100 }),time:102 }],s1),[]);
  assert.throws(() => added([...moves,transfer(11,7,5,0,15)]),invalid);
  assert.throws(() => added([...moves,{ ...moves[2], stackHeight:3 }]),invalid);
  assert.throws(() => run(s1,[{ ...e,refund:[99n,0n] }],s0),invalid);
  const trade = (before,after) => eventsOf(swap(1010,980,false,{ before,after }),pool,s0)[0];
  const [t] = run(taxed(101000,99010,100000,{ 280:3 }),[create(100000,100000),trade(100000,101000)]);
  assert.deepEqual([t.amountIn,t.grossOut,t.fee],[1010n,990n,10n]);
  for (const [before,after] of [[null,101000],[100000,null],[100000,101011],[100000,99999]]) {
    assert.throws(() => trade(before,after),invalid);
  }
});

test("virtual-only pools, zero credited input at creation, drainage and later funding", () => {
  const virtual = bank(0,0,10000,{ 192:10000,200:10000 });
  virtual.writeUInt32LE(2,376);
  const [withheld] = eventsOf(tx(create(1,10000,10000).d,[transfer(11,9,5,7,1),transfer(12,10,6,8,10000)],
    { after:0 }),pool,virtual);
  assert.deepEqual(run(bank(0,10000,10000,{ 192:10000 }),[withheld]),[]);
  const [empty] = eventsOf(tx(create(0,0,10000,10000).d,[]),pool,virtual);
  const [drain] = eventsOf(tx(instruction(7,35,{ 17:10000,25:10000 }),
    [transfer(11,7,5,9,10000), transfer(12,8,6,10,10000)]),pool,virtual);
  assert.deepEqual(run(virtual,[empty]),[]);
  assert.deepEqual(run(virtual,[create(10000,10000),drain]),[]);
  assert.throws(() => run(virtual,[create(0,0,1,1)]),invalid);
  assert.throws(() => run(virtual,[create(1,0,(1n<<64n)-1n,10000)]),invalid);
  assert.throws(() => run(virtual,[{ ...drain, d:instruction(7,35,{ 17:10000 }) }],virtual),invalid);
  assert.throws(() => run(virtual,[{ d:instruction(1,27), time:103, credit:[0n,0n] }],virtual),invalid);
  const [fund] = eventsOf(tx(instruction(7,35,{ 1:100000,9:100000 }),
    [transfer(11,9,5,7,100000),transfer(12,10,6,8,100000)],{ before:0, after:100000 }),pool,virtual);
  const [event] = eventsOf(swap(1000,980,false,{ before:100000,after:101000 }),pool,virtual);
  const after = bank(101000,99010,10000,{ 280:3 });
  after.writeUInt32LE(2,376);
  const trades = run(after,[fund,event],virtual);
  assert.deepEqual(trades,run(after,[empty,fund,event]));
  assert.equal(trades[0].fee,10n);
});

test("the fee period changes on the execution clock, independently of the closing timestamp", () => {
  const s = bank(101000,99010,100000,{ 280:3, 296:2, 304:5, 312:5000, 320:100 });
  s[13] = 1;
  s[14] = 2;
  const [event] = eventsOf(swap(1000,980,false,{ time:105, slot:512 }),pool,s);
  const [trade] = run(s,[create(100000,100000),{...event,clock:104}]);
  assert.equal(trade.fee,10n);
  assert.equal(trade.time,105);
  assert.throws(() => run(s,[create(100000,100000),event]),invalid);
});
