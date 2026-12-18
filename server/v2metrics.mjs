// Historical data for indexers. This has its own cursor and never reads or
// replaces the small recent-trade ring used by the live charts.
import { setTimeout as delay } from "node:timers/promises";
import { V2_PROGRAM, POOL_SIZE, POOL_MAGIC } from "./v2deployment.mjs";
import { check, deployment, positive, decode, isAddress, textAmounts } from "./v2state.mjs";
import { createReplay, eventsOf } from "./v2replay.mjs";

const commitment = "finalized";
const PAGE = 500;
const fail = (status) => ({
  status,
  body: textAmounts({
    error: status === 400 ? "Invalid metrics window" : "Finalized metrics unavailable for this interval",
  }),
});

// Independently enumerate successful calls. Even missing transactions that
// leave balances unchanged (e.g. two offsetting swaps) must fail coverage.
async function signatures(rpc, from, through) {
  const pending = new Map();
  let before,
    previous = Infinity;
  for (;;) {
    const rows = await rpc("getSignaturesForAddress", [
      V2_PROGRAM,
      { commitment, minContextSlot: through, limit: 1000, before },
    ]);
    check(Array.isArray(rows) && rows.length > 0 && rows.length <= 1000);
    for (const row of rows) {
      check(positive(row.slot) && row.slot <= previous && row.err !== undefined);
      previous = row.slot;
      if (row.slot <= from) return pending;
      if (row.slot > through || row.err !== null) continue;
      check(decode(row.signature).length === 64 && !pending.has(row.signature));
      pending.set(row.signature, row.slot);
    }
    // The program deployment or the last verified bank must bound every scan.
    check(rows.length === 1000 && rows.at(-1).signature !== before);
    before = rows.at(-1).signature;
  }
}

// During execution the Clock sysvar still holds the parent's timestamp.
// Block production time is installed in the footer and remains the timestamp
// for metrics windows. Resolve the parent only for clock-dependent pool math.
export async function executionClock(rpc, slot, blockTime, priorSlot, priorTime) {
  check(positive(slot) && positive(blockTime) && priorSlot < slot && priorTime <= blockTime);
  // The previous observed finalized slot bounds the parent from below.
  if ((priorSlot + 1 === slot && priorTime > 0) || priorTime === blockTime) return priorTime;
  let time;
  try {
    time = await rpc("getBlockTime", [slot - 1], true);
  } catch {
    // A skipped slot has no timestamp. Ask for the actual parent, never
    // subtract a guessed number of seconds or relax pool reconciliation.
    const block = await rpc("getBlock", [
      slot, { commitment, transactionDetails: "none", rewards: false, maxSupportedTransactionVersion: 1 },
    ]);
    check(block?.blockTime === blockTime && positive(block.parentSlot) &&
      block.parentSlot >= priorSlot && block.parentSlot < slot);
    time = await rpc("getBlockTime", [block.parentSlot], true);
  }
  check(positive(time) && time >= priorTime && time <= blockTime);
  return time;
}

export async function advance(rpc, previous, pin, write, stage = () => {}) {
  if (previous) check(previous.deployedSlot === pin.deployedSlot);
  const from = previous?.slot ?? pin.deployedSlot;
  const snapshot = await rpc("getProgramAccounts", [
    V2_PROGRAM,
    {
      commitment,
      encoding: "base64",
      withContext: true,
      minContextSlot: pin.slot,
      filters: [{ dataSize: POOL_SIZE }, { memcmp: { offset: 0, bytes: POOL_MAGIC } }],
    },
  ]);
  const bank = snapshot?.context?.slot;
  check(positive(bank) && bank >= pin.slot && bank > from && snapshot.value?.length > 0);
  const time = await rpc("getBlockTime", [bank]);
  check(positive(time) && time >= (previous?.time ?? 0));
  const pools = new Map(),
    states = new Map();
  for (const { pubkey, account } of snapshot.value) {
    check(
      isAddress(pubkey) &&
        !pools.has(pubkey) &&
        account.owner === V2_PROGRAM &&
        !account.executable &&
        account.data[1] === "base64"
    );
    const d = Buffer.from(account.data[0], "base64");
    check(d.length === POOL_SIZE && d.subarray(0, 8).equals(Buffer.from("LEANAMM2")));
    pools.set(pubkey, d);
    states.set(pubkey, createReplay(d, previous?.pools.get(pubkey)));
  }
  for (const pool of previous?.pools.keys() ?? []) check(pools.has(pool));
  stage("signature coverage");
  const pending = await signatures(rpc, from, bank);
  let slot = from,
    index = -1,
    lastTime = previous?.time ?? 0,
    priorSlot = from,
    priorTime = lastTime,
    clock,
    cursor;
  // Full pages arrive in canonical (slot, transactionIndex) order. Stream
  // the pages so the full transaction history never lives on the JS heap.
  stage("ordered transactions");
  while (pending.size) {
    const page = await rpc("getTransactionsForAddress", [
      V2_PROGRAM,
      {
        commitment,
        encoding: "json",
        maxSupportedTransactionVersion: 1,
        transactionDetails: "full",
        sortOrder: "asc",
        limit: 100,
        paginationToken: cursor,
        filters: { status: "succeeded", slot: { gt: from, lte: bank } },
      },
    ]);
    check(Array.isArray(page?.data) && page.data.length > 0 && page.data.length <= 100);
    for (const tx of page.data) {
      const signature = tx.transaction.signatures[0];
      check(
        pending.get(signature) === tx.slot &&
          tx.meta?.err === null &&
          Number.isSafeInteger(tx.transactionIndex) &&
          tx.transactionIndex >= 0 &&
          (tx.slot > slot || (tx.slot === slot && tx.transactionIndex > index)) &&
          positive(tx.blockTime) &&
          tx.blockTime >= lastTime &&
          tx.blockTime <= time &&
          Array.isArray(tx.meta.innerInstructions)
      );
      if (tx.slot !== slot) {
        priorSlot = slot;
        priorTime = lastTime;
        clock = undefined;
      } else check(tx.blockTime === lastTime);
      slot = tx.slot;
      index = tx.transactionIndex;
      lastTime = tx.blockTime;
      pending.delete(signature);
      const extra = tx.meta.loadedAddresses;
      const keys = new Set([
        ...tx.transaction.message.accountKeys,
        ...(extra?.writable ?? []),
        ...(extra?.readonly ?? []),
      ]);
      const trades = [];
      for (const pool of keys) {
        const state = states.get(pool);
        if (!state) continue;
        const data = pools.get(pool);
        for (const event of eventsOf(tx, pool, data)) {
          const tag = event.d[0];
          if ((tag === 0 && data[15]) || (tag === 3 && (data[15] || (data[13] && data[14])))) {
            stage("execution clock");
            clock ??= await executionClock(rpc, slot, lastTime, priorSlot, priorTime);
            event.clock = clock;
            stage("ordered transactions");
          }
          const trade = state.apply(event);
          if (trade) trades.push({ ...trade, signature, pool });
        }
      }
      trades.sort((a, b) => a.instruction - b.instruction);
      for (const trade of trades) write(trade);
    }
    if (pending.size) {
      check(typeof page.paginationToken === "string" && page.paginationToken && page.paginationToken !== cursor);
      cursor = page.paginationToken;
    }
  }
  stage("pool reconciliation");
  for (const state of states.values()) state.verify();
  return { pools, slot: bank, time, deployedSlot: pin.deployedSlot };
}

// An empty SQLite filename creates a private temporary DB. The process can
// reconstruct it from chain on any restart. Keep the old published row bound
// while a refresh is writing rows on the same connection.
export function createMetrics({ upstream, verifyDeployment = deployment, pause = delay, report = () => {} }) {
  let db, insert, low, high, select, published, refreshing;
  async function init() {
    const { DatabaseSync } = await import("node:sqlite");
    const tmp = new DatabaseSync("");
    tmp.exec(
      "CREATE TABLE leg(seq INTEGER PRIMARY KEY, t INTEGER NOT NULL, body TEXT NOT NULL); CREATE INDEX by_time ON leg(t)"
    );
    insert = tmp.prepare("INSERT INTO leg VALUES(?,?,?)");
    low = tmp.prepare("SELECT seq FROM leg WHERE t>=? AND t<? AND seq<=? ORDER BY t,seq LIMIT 1");
    high = tmp.prepare("SELECT seq FROM leg WHERE t>=? AND t<? AND seq<=? ORDER BY t DESC,seq DESC LIMIT 1");
    select = tmp.prepare("SELECT body FROM leg WHERE seq>=? AND seq<=? ORDER BY seq LIMIT 500");
    db = tmp;
  }
  // RPC nodes and the history index can trail the finalized pool scan.
  // Keep the same pinned read parameters on retry. Never skip a page.
  async function rpc(method, args, historicalClock = false) {
    const full = method === "getTransactionsForAddress";
    if (method === "getBlockTime") await pause(historicalClock ? 100 : 2500);
    if (full || method === "getSignaturesForAddress") await pause(250);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await pause(attempt === 1 ? 1000 : 3500);
      try {
        const r = await upstream(method, args, 1, full ? 16 << 20 : 8 << 20);
        check(r.status === 200);
        const j = JSON.parse(r.body.toString());
        check(j?.jsonrpc === "2.0" && j.id === 1 && !j.error && j.result != null);
        if (full) check(Array.isArray(j.result.data) && j.result.data.length > 0);
        if (method === "getSignaturesForAddress") check(Array.isArray(j.result) && j.result.length > 0);
        return j.result;
      } catch {
        // Only method constants and counts may cross the diagnostic boundary.
        report(method, attempt + 1);
      }
    }
    throw Error("Historical read unavailable");
  }
  async function update() {
    let phase = "deployment";
    const stage = (name) => {
      phase = name;
    };
    try {
      const pin = await verifyDeployment(rpc);
      stage("temporary database");
      if (!db) await init();
      let seq = published?.seq ?? 0;
      db.exec("BEGIN");
      try {
        stage("pool discovery");
        const next = await advance(
          rpc,
          published,
          pin,
          (row) => insert.run(++seq, row.time, textAmounts(row)),
          stage
        );
        stage("atomic publish");
        db.exec("COMMIT");
        published = { ...next, seq };
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    } catch {
      report(phase, 0);
      throw Error("Incomplete historical metrics update");
    }
  }
  function refresh() {
    if (!refreshing)
      refreshing = update().finally(() => {
        refreshing = null;
      });
    return refreshing;
  }
  function get(url) {
    const q = url.searchParams;
    for (const [name, value] of q) {
      if (
        !["start", "end", "offset"].includes(name) ||
        q.getAll(name).length !== 1 ||
        !/^(0|[1-9][0-9]{0,15})$/.test(value) ||
        !Number.isSafeInteger(Number(value))
      )
        return fail(400);
    }
    const start = Number(q.get("start")),
      end = Number(q.get("end")),
      offset = Number(q.get("offset"));
    if (!positive(start) || end <= start || offset % PAGE !== 0) return fail(400);
    if (!published || end > published.time) return fail(503);
    try {
      const { time: indexedThrough, slot, seq } = published;
      const first = low.get(start, end, seq)?.seq;
      // Verified nondecreasing block time makes each time range contiguous.
      const total = first == null ? 0 : high.get(start, end, seq).seq - first + 1;
      if (offset && offset >= total) return fail(400);
      const trades = total ? select.all(first + offset, first + total - 1).map((row) => JSON.parse(row.body)) : [];
      check(trades.length === Math.min(total - offset, PAGE));
      const nextOffset = offset + trades.length < total ? offset + trades.length : null;
      return {
        status: 200,
        body: textAmounts({
          version: 2,
          program: V2_PROGRAM,
          slot,
          indexedThrough,
          start,
          end,
          offset,
          total,
          nextOffset,
          trades,
        }),
      };
    } catch {
      return fail(503);
    }
  }
  return { refresh, get };
}
