import { test } from "node:test";
import assert from "node:assert/strict";
import { createMetrics, executionClock } from "../v2metrics.mjs";
import { V2_PROGRAM } from "../v2deployment.mjs";
import { encode, decode, TOKEN } from "../v2state.mjs";

const key = (n) => encode(Buffer.alloc(32, n));
const accounts = [
  key(1),
  key(2),
  key(3),
  key(4),
  key(5),
  key(6),
  key(7),
  key(8),
  key(9),
  key(10),
  key(11),
  TOKEN,
  V2_PROGRAM,
];
function raw(length, tag, values) {
  const d = Buffer.alloc(length);
  d[0] = tag;
  for (const [offset, x] of Object.entries(values)) d.writeBigUInt64LE(BigInt(x), Number(offset));
  return encode(d);
}
const send = (a, m, b, n) => ({
  programIdIndex: 11,
  accounts: [a, m, b, 0],
  stackHeight: 2,
  data: raw(10, 12, { 1: n }),
});
function sample(dynamic = false) {
  const starting = dynamic ? 100000n : 100000000n;
  let x = starting,
    y = x,
    p = 0n;
  const rows = [];
  function add(data, keys, children) {
    const n = rows.length,
      sig = Buffer.alloc(64, 2);
    sig.writeUInt32LE(n);
    rows.push({
      slot: 100 + n,
      blockTime: 1000 + n,
      transactionIndex: 1,
      meta: { err: null, innerInstructions: [{ index: 0, instructions: children }] },
      transaction: {
        signatures: [encode(sig)],
        message: { accountKeys: accounts, instructions: [{ accounts: keys, programIdIndex: 12, data }] },
      },
    });
  }
  add(raw(96, 0, { 64: x, 72: y }), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [send(9, 3, 5, x), send(10, 4, 6, y)]);
  const snap = () => {
    const d = Buffer.alloc(1024);
    d.write("LEANAMM2");
    for (const n of [3, 4, 5, 6]) d.set(decode(accounts[n]), 16 + 32 * (n - 3));
    for (const [offset, v] of [
      [176, x],
      [184, y],
      [208, starting],
      [280, p],
      [288, 10000000n],
    ])
      d.writeBigUInt64LE(v, offset);
    if (dynamic) {
      d[15] = 1;
      d.writeUInt16LE(30,330);
      d.writeUInt16LE(120,332);
      d.writeUInt32LE(100000,336);
      d.writeBigUInt64LE(BigInt(998 + rows.length + (fixture.bad === "clock" ? 1 : 0)),344);
      d.writeBigUInt64LE(rows.length === 1 ? 0n : 100000n,352);
      d.writeBigUInt64LE(starting,368);
    }
    return {
      context: { slot: 99 + rows.length },
      value: [
        {
          pubkey: accounts[1],
          account: { owner: V2_PROGRAM, executable: false, data: [d.toString("base64"), "base64"] },
        },
      ],
    };
  };
  function more() {
    const gross = (1000n * y) / (x + 1000n),
      fee = (gross + 99n) / 100n;
    x += 1000n;
    y -= gross;
    p += (gross + 399n) / 400n;
    add(
      raw(20, 3, { 2: 1000 }),
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 11],
      [send(7, 3, 5, 1000n), send(6, 4, 8, gross - fee)]
    );
  }
  const fixture = { bad: "", calls: 0, more, diagnostics: [], failures: 0 };
  const upstream = async (method, [_, args], id) => {
    fixture.calls++;
    if (method === "getTransactionsForAddress" && fixture.failures > 0) {
      fixture.failures--;
      if (fixture.failures === 1) throw Error("private transport detail");
      return { status: 429, body: Buffer.from("private response") };
    }
    let result;
    if (method === "getProgramAccounts") result = snap();
    else if (method === "getBlockTime") result = 900 + _;
    else if (method === "getSignaturesForAddress") {
      result = rows.map((r) => ({ signature: r.transaction.signatures[0], err: null, slot: r.slot })).reverse();
      result.push({ slot: 98, err: null });
    } else {
      assert.equal(method, "getTransactionsForAddress");
      const off = Number(args.paginationToken || 0);
      const data = structuredClone(rows.filter((r) => r.slot > args.filters.slot.gt).slice(off, off + 100));
      if (fixture.bad === "missing") data.pop();
      if (fixture.bad === "repeated") data.push(data[0]);
      if (fixture.bad === "reorder") data.reverse();
      if (fixture.bad === "invalid") data.at(-1).meta.innerInstructions = [];
      if (fixture.bad === "partial") data.pop();
      result = { data, paginationToken: fixture.bad === "partial" ? null : String(off + 100) };
    }
    return { status: 200, body: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result })) };
  };
  fixture.api = createMetrics({
    upstream,
    report: (...entry) => fixture.diagnostics.push(entry),
    pause: async () => {},
    verifyDeployment: async () => ({ deployedSlot: 98, slot: 99 + rows.length }),
  });
  return fixture;
}
const read = (api, q) => {
  const r = api.get(new URL("https://example.org/v2/metrics?" + q));
  return { status: r.status, ...JSON.parse(r.body) };
};

test("pages are contiguous, half-open and independent of request traffic", async () => {
  const f = sample(),
    api = f.api;
  for (let i = 0; i < 503; i++) f.more();
  const q = "start=1001&end=1503";
  assert.equal(read(api, q).status, 503);
  assert.equal(f.calls, 0);
  assert.equal(api.refresh(), api.refresh());
  await api.refresh();
  const n = f.calls;
  const page = read(api, q),
    rest = read(api, q + "&offset=500");
  assert.equal(page.status, 200);
  assert.equal(page.total, 502);
  assert.equal(page.nextOffset, 500);
  assert.equal(page.trades.length, 500);
  assert.equal(page.trades[0].time, 1001);
  assert.equal(page.trades[0].amountIn, "1000");
  assert.equal(page.trades.at(-1).time, 1500);
  assert.deepEqual(
    rest.trades.map((t) => t.time),
    [1501, 1502]
  );
  assert.equal(rest.nextOffset, null);
  assert.equal(read(api, "start=999&end=1001").total, 0);
  assert.equal(read(api, "start=1001&end=1504").status, 503);
  for (const bad of [
    q + "&offset=01",
    q + "&offset=1000",
    q + "&start=1000",
    q + "&z=x",
    "start=1&end=1",
    "start=3",
    "start=0&end=1",
  ])
    assert.equal(read(api, bad).status, 400);
  assert.equal(f.calls, n);
});
test("missing, reordered and repeated history never publish a zero", async () => {
  for (const bad of ["missing", "repeated", "reorder", "partial", "invalid"]) {
    const f = sample();
    f.more();
    f.more();
    f.bad = bad;
    await assert.rejects(f.api.refresh());
    assert.equal(read(f.api, "start=1000&end=1002").status, 503);
  }
});
test("invalid update rolls back inserted swaps and retains the last verified cutoff", async () => {
  const f = sample(),
    q = "start=1000&end=1002";
  f.more();
  f.more();
  await f.api.refresh();
  const old = read(f.api, q);
  assert.equal(old.total, 1);
  f.more();
  f.more();
  f.bad = "invalid";
  await assert.rejects(f.api.refresh());
  assert.deepEqual(read(f.api, q), old);
  assert.equal(read(f.api, "start=1000&end=1004").status, 503);
  f.bad = "";
  await f.api.refresh();
  assert.equal(read(f.api, "start=1000&end=1004").total, 3);
});

test("transient reads retry in place and never report provider details", async () => {
  const f = sample();
  f.more();
  f.failures = 2;
  await f.api.refresh();
  assert.deepEqual(f.diagnostics, [
    ["getTransactionsForAddress", 1],
    ["getTransactionsForAddress", 2],
  ]);
  assert.equal(read(f.api, "start=1000&end=1001").status, 200);
  f.more();
  f.failures = 4;
  f.diagnostics.length = 0;
  await assert.rejects(f.api.refresh(), /Incomplete historical metrics update/);
  assert.equal(f.failures, 1);
  assert.deepEqual(f.diagnostics, [
    ["getTransactionsForAddress", 1],
    ["getTransactionsForAddress", 2],
    ["getTransactionsForAddress", 3],
    ["ordered transactions", 0],
  ]);
  assert.equal(read(f.api, "start=1000&end=1002").status, 503);
  assert.equal(read(f.api, "start=1000&end=1001").status, 200);
  await f.api.refresh();
  assert.equal(read(f.api, "start=1000&end=1002").total, 1);
});

test("dynamic pools use the parent clock while history windows retain the transaction time", async () => {
  const f = sample(true);
  await f.api.refresh(); // creation at slot 100, execution timestamp 999
  f.more();
  await f.api.refresh();
  assert.equal(read(f.api, "start=1000&end=1001").total, 0);
  f.more();
  await f.api.refresh();
  const q = "start=1001&end=1002";
  const before = read(f.api, q);
  assert.equal(before.total, 1);
  assert.equal(before.trades[0].time, 1001);
  f.more();
  f.bad = "clock";
  await assert.rejects(f.api.refresh());
  assert.deepEqual(read(f.api, q), before);
  assert.deepEqual(f.diagnostics.at(-1), ["pool reconciliation", 0]);
  f.bad = "";
  await f.api.refresh();
  const full = sample(true);
  for (let i = 0; i < 3; i++) full.more();
  await full.api.refresh();
  assert.deepEqual(read(full.api, "start=1000&end=1003"), read(f.api, "start=1000&end=1003"));
});

test("execution time is bounded, uses observed parents and resolves skipped slots", async () => {
  const unused = () => { throw Error("unexpected lookup"); };
  assert.equal(await executionClock(unused, 501, 101, 500, 100), 100);
  assert.equal(await executionClock(unused, 508, 101, 500, 101), 101);
  assert.equal(await executionClock(async () => 105, 510, 105, 500, 100), 105);
  for (const time of [0, 99, 106, 100.5]) {
    await assert.rejects(executionClock(async () => time, 510, 105, 500, 100));
  }
  const seen = [];
  const skip = async (method, [slot, options]) => {
    seen.push([method, slot]);
    if (method === "getBlock") {
      assert.equal(options.transactionDetails, "none");
      assert.equal(options.commitment, "finalized");
      return { parentSlot: 507, blockTime: 105 };
    }
    if (slot === 509) throw Error("skipped");
    return 103;
  };
  assert.equal(await executionClock(skip, 510, 105, 500, 100), 103);
  assert.deepEqual(seen, [["getBlockTime",509], ["getBlock",510], ["getBlockTime",507]]);
  for (const parent of [499, 510, 511]) {
    await assert.rejects(executionClock(async (method) => {
      if (method === "getBlockTime") throw Error("skipped");
      return {parentSlot:parent,blockTime:105};
    }, 510, 105, 500, 100));
  }
});
