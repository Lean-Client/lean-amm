// Read-only treasury reporting. All amounts stay in base units until display.
// No wallet, server credentials, external transaction builders or signing.
import { PublicKey } from "@solana/web3.js";
import { V2_PROGRAM, V2_GENESIS } from "../src/v2deployment.js";
import {pumpRecord} from "../src/pump.js";
import { releases, ownToken, native2022, spl, extended, USDC } from "../src/presaleWire.js";
import { SOL, LEAN } from "../src/dayPrices.js";

const API = "https://lean-amm-api-production.up.railway.app";
export const TREASURY = "5nz2dksxmDg2wwbbTEdQuYsn6KgwWmgMxog4xeYqC61F";
export const BUYBACK = "5PHS2HPbzMHQ5PVWMJMdABqhUNoZdKvLjqDfybHdySk8";
const sources = {
  amm: API + "/v2/metrics",
  presales: "https://launch.leanclient.app/api/presales?view=index",
  prices: API + "/token-info",
  treasury: "https://solscan.io/account/" + TREASURY,
  buyback: "https://solscan.io/account/" + BUYBACK,
};
const iso = seconds => new Date(seconds * 1000).toISOString();
const date = seconds => iso(seconds).slice(0, 10);
const key = value => typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) &&
  new PublicKey(value).toBase58() === value;
const sig = value => typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(value);
function check(ok, message = "Incomplete revenue data") { if (!ok) throw Error(message); }
const u64 = value => {
  check(typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) < 1n << 64n);
  return BigInt(value);
};
function add(book, mint, value) {
  if (value) book[mint] = String(BigInt(book[mint] ?? 0) + value);
}

// Exact finalized AMM checkpoint, [start,end). Regenerate with bootstrap:false.
// 5,025 swap legs through 2026-12-18 05:03:19 UTC. Sum each leg's protocol,
// never the total fee. Claims move those same fees and contribute no revenue.
const START = 1797033600, END = 1797570200;
const assets = [
  [SOL, "SOL", 9], ["7HaEjhEbuwvtFmXMQCPAFzUDztnGkRkA3GLpapTYf2Ti", "FEELESS", 6],
  [LEAN, "LEAN", 6], ["GSCcgumuunx1zS6MyGANdspuq2mMKjouZvo3oP6PQV8R", "RTM", 6],
];
const checkpoint = [
  // UTC day, swaps, SOL, FEELESS, LEAN, RTM
  ["2026-12-12", 36, "15602132", "0", "0", "0"],
  ["2026-12-13", 26, "7297025", "0", "0", "0"],
  ["2026-12-14", 307, "23565878", "2233873262", "0", "0"],
  ["2026-12-15", 374, "4865747", "1866345729", "0", "0"],
  ["2026-12-16", 2624, "2431135349", "841017689", "205940043", "77468765"],
  ["2026-12-17", 1391, "432936103", "759962935", "47517700", "0"],
  ["2026-12-18", 267, "18944010", "156393693", "15240578", "0"],
];

// These four Finalize instructions were checked against finalized pre/post
// account balances. Each credited exactly half the fee to each destination.
// Never infer a transfer signature from a launch time or wallet balance.
const receipts = [
  ["9UZmMCY6Vwe3Ry4gykKpkWsCRhGzBF4u2jY2bPvt9nzK", "Hg6wmthzWZcsZAK2iq4kRSxYxVKLpyCgQGsfhbd3XLgd", 1797231666, "62950000000",
    "4iZ5spychVroi4P9EMXFgp83D53DRAtRPsuLQ9V6igtiN2nJyU21Lwk7NKWubgiURs9r24kXqCdPxZLtPfUNinMN"],
  ["31R2xDqoKU3x7paLegzj5Be3K1A3X36eqLviVx7dogm9", "CcTZirMgNUhuwqC8Z8MjUB1LiW6v7cgrUNym9mGvLuyP", 1797429677, "50000000000",
    "5xk1quyynZL9ztMSPaDYJjgaX83ZqstxpRe9amK1Hq9dTdDgxaPQuQnGwnohHGWUmyoZNUnHcg7LdHvz1LU7um8i"],
  ["86BzXyFHNAcAJwVV1s3APeTn2pzC1FUw4EuzVZ8sLoo4", "9B4bhHEJaPpV1YQNfuR7SrXN3TweugAso1t95wR8TXKH", 1797477151, "90500000000",
    "3ygEGcqjUzN3SmxBVyeH2ccmDb8pusa9gvvusg9uTVUjxKRFR9kF6B4maCxf1o1dHYba3bKwQVdyotbfDyBToYtH"],
  ["DPDBB9qo63Cu1QusbMYRtUXrpGR7KRZc99nYnE6GigTj", "8KDmVqCoA5XdPvr47KvAuLNkKk5mBjAQ7PCrYRj5aas9", 1797487204, "100000000000",
    "2earz7WkydGZXUxuDCPusHwbCZeQH2Sd3Y7XbzDwWQdw54i8Nqw28yKhCAX6EedQgvsMJRjTNsFdJTH2sHit9epW"],
];
const known = new Map(receipts.map(([sale, program, settled, accepted, signature]) =>
  [sale, { program, settled, accepted, signature }]));

// No network reads at import time. Always recheck these historical proofs
// against a trusted finalized mainnet RPC before treating cash as received.
export const INITIAL_PAYMENTS = Object.freeze(receipts.map(([sale,program,settled,acceptedRaw,signature]) => {
  const fee = BigInt(acceptedRaw) / 20n;
  return Object.freeze({ sale, program, settledAt:iso(settled), mint:SOL, decimals:9, tokenProgram:null, acceptedRaw,
    treasuryRaw:String(fee/2n), buybackRaw:String(fee-fee/2n), signature });
}));

// Retain only a trusted in-memory checkpoint. Never trust aggregates supplied
// by a browser or the caller's edits to a returned report.
const checkpoints = new WeakMap();
function initial(bootstrap) {
  const days = {}, state = { end:bootstrap ? END : START, swaps:0, days };
  if (bootstrap) for (const [day,count,...raw] of checkpoint) {
    state.swaps += count;
    days[day] = {};
    raw.forEach((n,i) => add(days[day], assets[i][0], BigInt(n)));
  }
  return state;
}

async function trades(get, start, end, offset = 0) {
  const row = await get(sources.amm + "?" + new URLSearchParams({ start, end, offset }));
  check(row?.version === 2 && row.program === V2_PROGRAM && row.start === start && row.end === end &&
    row.offset === offset && Number.isSafeInteger(row.indexedThrough) && row.indexedThrough >= end &&
    Number.isSafeInteger(row.total) && row.total >= offset && Array.isArray(row.trades) &&
    row.trades.length === Math.min(row.total-offset, 500) &&
    row.nextOffset === (offset+500 < row.total ? offset+500 : null), "Incomplete AMM metrics page");
  return row;
}

async function append(get, state, end) {
  if (end === state.end) return;
  const seen = new Set();
  let offset = 0, total, time = state.end, slot = 0;
  do {
    const page = await trades(get, state.end, end, offset);
    total ??= page.total;
    check(page.total === total, "AMM metrics changed during pagination");
    for (const t of page.trades) {
      const id = t.signature + ":" + t.instruction;
      check(sig(t.signature) && !seen.has(id) && Number.isSafeInteger(t.instruction) && t.instruction >= 0 &&
        Number.isSafeInteger(t.slot) && t.slot >= slot && Number.isSafeInteger(t.time) &&
        t.time >= time && t.time < end && key(t.pool) && key(t.mintIn) && key(t.mintOut) &&
        t.mintIn !== t.mintOut && [t.mintIn,t.mintOut].includes(t.feeMint), "Invalid AMM trade");
      const protocol = u64(t.protocol);
      check(protocol <= u64(t.fee), "Invalid AMM protocol share");
      seen.add(id);
      time = t.time;
      slot = t.slot;
      add(state.days[date(time)] ??= {}, t.feeMint, protocol);
    }
    offset = page.nextOffset;
  } while (offset !== null);
  check(seen.size === total);
  state.swaps += total;
  state.end = end;
}

const at = (d, pos) => new PublicKey(d.subarray(pos,pos+32)).toBase58();
function saleRow(sale, accounts) {
  const { owner:program, data:d } = accounts.get(sale) ?? {};
  const pin = releases.get(program);
  check(key(sale) && pin && d.length === 744 && d.subarray(0,8).equals(Buffer.from("LLAUNCH1")) &&
    d[10] === pin.venue && [1,2,3].includes(d[11]) && d[9] <= 1 && (!pin.quoteMint || d[9] === 1),
  "Unknown Fair Launch record");
  if (d[11] !== 2) return null;
  const amount = d.readBigUInt64LE(272), raised = d.readBigUInt64LE(256), hard = d.readBigUInt64LE(216);
  const settled = Number(d.readBigUInt64LE(280));
  // An exact-out purchase may leave a few lamports at the fee boundary.
  // Only the exact accepted amount, verified again against the receipt, earns fees.
  const expected = pin.pump ? pumpRecord(d,sale,program).quote.accepted : (raised < hard ? raised : hard);
  check(amount && (pin.pump ? raised : amount) >= d.readBigUInt64LE(208) && amount === expected &&
    Number.isSafeInteger(settled) && settled >= START, "Invalid Fair Launch settlement");
  let mint = d[9] ? String(USDC) : SOL, tokenProgram = d[9] ? String(spl) : null;
  if (pin.quoteMint) {
    // A custom sale stores the quote vault. Its mint and custody stay fixed
    // even after receipt claims empty the vault.
    const { owner, data:v } = accounts.get(at(d,80)) ?? {};
    const classic = owner === String(spl);
    check(classic ? !pin.extendedQuote && v.length === 165 :
      owner === String(extended) && pin.venue === 4 && (v.length === 165 || v[165] === 2), "Invalid raise vault");
    const auth = PublicKey.createProgramAddressSync(
      [Buffer.from("auth"), new PublicKey(sale).toBuffer(), d.subarray(8,9)], new PublicKey(program));
    mint = at(v,0);
    tokenProgram = owner;
    check(at(v,32) === String(auth) && [1,2].includes(v[108]) && [72,109,129].every(i => !v.readUInt32LE(i)) &&
      ![SOL, String(native2022), String(PublicKey.default), at(d,16)].includes(mint), "Wrong raise vault");
  }
  check(mint !== SOL || d[13] === 9);
  check(mint !== String(USDC) || (d[13] === 6 && tokenProgram === String(spl)));
  const fee = amount / 20n, treasury = fee / 2n, buyback = fee - treasury;
  const prior = known.get(sale);
  if (prior) check(program === prior.program && settled === prior.settled && prior.accepted === String(amount) && mint === SOL,
    "Historical Fair Launch changed");
  return {
    sale, program, settledAt:iso(settled), mint, decimals:d[13], tokenProgram, acceptedRaw:String(amount),
    treasuryRaw:String(treasury), buybackRaw:String(buyback), signature:prior?.signature ?? null, verified:!!prior,
    treasuryPaidRaw:prior ? String(treasury) : null, buybackPaidRaw:prior ? String(buyback) : null,
  };
}

function settlements(index, now) {
  check(index?.cluster === "mainnet-beta" && index.version === 1 && Number.isSafeInteger(index.at) &&
    index.at >= now-300000 && index.at <= now+30000 && index.programs.length === releases.size &&
    new Set(index.programs).size === releases.size && index.programs.every(p => releases.has(p)) &&
    Array.isArray(index.addresses) && new Set(index.addresses).size === index.addresses.length &&
    Array.isArray(index.preview?.accounts), "Incomplete Fair Launch index");
  const accounts = new Map();
  for (const [k, owner, , b64] of index.preview.accounts) {
    check(key(k) && !accounts.has(k) && typeof b64 === "string");
    accounts.set(k, {owner, data:Buffer.from(b64,"base64")});
  }
  const rows = index.addresses.map(sale => saleRow(sale, accounts)).filter(Boolean);
  check(receipts.every(([sale]) => rows.some(r => r.sale === sale)), "Missing historical Fair Launch");
  const clock = accounts.get("SysvarC1ock11111111111111111111111111111111");
  check(clock?.data.length === 40, "Missing Fair Launch clock");
  const through = Math.min(Math.floor(index.at/1000), Number(clock.data.readBigInt64LE(32)));
  check(through >= Math.floor(now/1000)-600, "Stale Fair Launch index");
  return { through, rows:rows.sort((a,b) => a.settledAt.localeCompare(b.settledAt)), sales:index.addresses.length };
}

// Verify the program, record, Finalize discriminator, payout accounts AND
// observed spendable balance deltas. A preview, unrelated wallet deposit or
// quoted fee by itself never qualifies. This is a read, not a spending policy.
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function finalize(data) {
  if (typeof data !== "string" || !data || data.length > 128 || data[0] === "1") return false;
  let n = 0n;
  for (const char of data) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return false;
    n = n*58n + BigInt(digit);
  }
  while (n > 255n) n >>= 8n;
  return n === 4n;
}

// A native finalize may be followed by ClaimSol in the same transaction.
// Reconstruct the closed receipt from finalized ContributeSol instructions.
// Require one isolated Finalize + ClaimSol and both exact fee credits.
// The refund only explains a debit. It never increases spendable revenue.
async function bundledRefund(row, saleData, tx, keys, finalizeIx, rpc) {
  const raised = saleData.readBigUInt64LE(256), accepted = BigInt(row.acceptedRaw);
  const outer = tx.transaction.message.instructions;
  const touches = ix => ix.accounts.some(i => keys[i] === row.sale);
  const actions = outer.filter(touches);
  check(!row.tokenProgram && raised > accepted && actions.length === 2 && actions[0] === finalizeIx &&
    !tx.meta.innerInstructions.some(group => group.instructions.some(ix =>
      touches(ix) && keys[ix.programIdIndex] === row.program)));
  const other = [...outer.filter(ix => ix !== finalizeIx), ...tx.meta.innerInstructions.flatMap(g => g.instructions)];
  check(!other.some(ix => ix.accounts.some(i => keys[i] === TREASURY || keys[i] === BUYBACK)));
  const claim = actions[1];
  check(keys[claim.programIdIndex] === row.program && claim.data === "6" && claim.accounts.length === 8);
  const [sale, receipt, owner] = claim.accounts.map(i => keys[i]);
  check(keys[claim.accounts[4]] === at(saleData,48) && keys[claim.accounts[5]] === at(saleData,16));
  check(sale === row.sale && key(receipt) && key(owner) && new Set([sale,receipt,owner,TREASURY,BUYBACK]).size === 5 &&
    tx.meta.preBalances[claim.accounts[1]] > 0 && tx.meta.postBalances[claim.accounts[1]] === 0);
  const opts = {commitment:"finalized"};
  const history = await rpc("getSignaturesForAddress", [receipt, {...opts, limit:10}]);
  check(Number.isSafeInteger(tx.slot) && tx.slot > 0 && Array.isArray(history) &&
    history.length > 1 && history.length < 10 && history[0].signature === tx.transaction.signatures[0] &&
    history[0].err === null && history[0].slot === tx.slot && new Set(history.map(r=>r.signature)).size === history.length);
  let contributed = 0n;
  for (const entry of history.slice(1)) {
    check(sig(entry.signature) && Number.isSafeInteger(entry.slot) && entry.slot > 0 && entry.slot < tx.slot &&
      entry.err !== undefined);
    if (entry.err !== null) continue;
    const prev = await rpc("getTransaction", [entry.signature, {...opts, encoding:"json", maxSupportedTransactionVersion:1}]);
    check(prev?.meta?.err === null && prev.transaction.signatures[0] === entry.signature && prev.slot === entry.slot);
    const message = prev.transaction.message, extra = prev.meta.loadedAddresses;
    const names = [...message.accountKeys,...(extra?.writable ?? []),...(extra?.readonly ?? [])];
    const calls = [...message.instructions,...prev.meta.innerInstructions.flatMap(g => g.instructions)]
      .filter(ix => names[ix.programIdIndex] === row.program && names[ix.accounts[1]] === receipt);
    check(calls.length === 1);
    const ix = calls[0];
    check(names[ix.accounts[0]] === sale && names[ix.accounts[2]] === owner &&
      names[ix.accounts[3]] === String(PublicKey.default) && /^[1-9A-HJ-NP-Za-km-z]{1,13}$/.test(ix.data));
    let data = 0n;
    for (const ch of ix.data) data = data*58n + BigInt(alphabet.indexOf(ch));
    check((data >> 64n) === 2n && ix.data[0] !== "1");
    const amount = Buffer.from(data.toString(16).padStart(18,"0"),"hex").readBigUInt64LE(1);
    const i = ix.accounts[0], pre = prev.meta.preBalances[i], post = prev.meta.postBalances[i];
    check(amount > 0n && Number.isSafeInteger(pre) && Number.isSafeInteger(post) && BigInt(post)-BigInt(pre) === amount);
    contributed += amount;
  }
  check(contributed > 0n && contributed <= raised);
  const refund = contributed*(raised-accepted)/raised;
  check(refund > 0n && refund <= saleData.readBigUInt64LE(288));
  return refund;
}

async function confirmPayments(launches, rpc) {
  const opts = { commitment:"finalized" };
  check(Array.isArray(launches) && launches.length <= 100 && new Set(launches.map(r => r.sale)).size === launches.length);
  if (!launches.length) return [];
  check(await rpc("getGenesisHash", []) === V2_GENESIS);
  const accounts = new Map();
  async function read(keys) {
    if (!keys.length) return;
    check(keys.every(key));
    const result = await rpc("getMultipleAccounts", [keys, { ...opts, encoding:"base64" }]);
    check(result.value.length === keys.length);
    result.value.forEach((a,i) => {
      check(a && !a.executable && a.data[1] === "base64");
      accounts.set(keys[i], { owner:a.owner, data:Buffer.from(a.data[0],"base64") });
    });
  }
  await read(launches.map(row => row.sale));
  await read([...accounts.values()].filter(a => releases.get(a.owner)?.quoteMint).map(a => at(a.data,80)));
  const confirmed = [];
  for (const request of launches) {
    const row = saleRow(request.sale, accounts);
    check(row && ["program","mint","settledAt","acceptedRaw","treasuryRaw","buybackRaw"].every(k => request[k] === row[k]));
    const destination = owner => row.tokenProgram
      ? String(ownToken(new PublicKey(owner),new PublicKey(row.mint),new PublicKey(row.tokenProgram))) : owner;
    const treasury = destination(TREASURY), reserve = destination(BUYBACK);
    const when = Date.parse(row.settledAt)/1000;
    let signature = row.signature ?? request.signature;
    if (!signature) {
      const history = await rpc("getSignaturesForAddress", [reserve, { ...opts, limit:100 }]);
      const matching = history.filter(tx => tx.err === null && tx.blockTime === when);
      check(matching.length === 1);
      signature = matching[0].signature;
    }
    check(sig(signature) && (!request.signature || request.signature === signature));
    const tx = await rpc("getTransaction", [signature, { ...opts, encoding:"json", maxSupportedTransactionVersion:1 }]);
    check(tx?.meta?.err === null && tx.blockTime === when && tx.transaction.signatures[0] === signature);
    const { meta, transaction:{message} } = tx;
    const keys = [...message.accountKeys, ...(meta.loadedAddresses?.writable ?? []), ...(meta.loadedAddresses?.readonly ?? [])];
    const instructions = [...message.instructions, ...meta.innerInstructions.flatMap(g => g.instructions)];
    const finalizers = instructions.filter(ix => keys[ix.programIdIndex] === row.program && finalize(ix.data) &&
      keys[ix.accounts[0]] === row.sale && keys[ix.accounts[10]] === treasury && keys[ix.accounts[11]] === reserve);
    check(finalizers.length === 1);
    const delta = (address, owner) => {
      const index = keys.indexOf(address);
      check(index > 0);
      if (!row.tokenProgram) {
        check(Number.isSafeInteger(meta.preBalances[index]) && Number.isSafeInteger(meta.postBalances[index]));
        return BigInt(meta.postBalances[index]) - BigInt(meta.preBalances[index]);
      }
      const balance = entries => {
        const token = entries.find(t => t.accountIndex === index);
        check(token?.mint === row.mint && token.programId === row.tokenProgram && (!owner || token.owner === owner));
        return u64(token.uiTokenAmount.amount);
      };
      return balance(meta.postTokenBalances) - balance(meta.preTokenBalances);
    };
    const source = row.tokenProgram ? at(accounts.get(row.sale).data,80) : row.sale;
    const t = delta(treasury, TREASURY), b = delta(reserve, BUYBACK);
    // Do not authorize a nominal amount when issuer taxes or a batched
    // transaction make the exact recipient credits ambiguous.
    check(t === BigInt(row.treasuryRaw) && b === BigInt(row.buybackRaw));
    const excess = -delta(source) - BigInt(row.acceptedRaw);
    if (excess !== 0n) {
      check(excess > 0n && row.mint === SOL);
      check(excess === await bundledRefund(row,accounts.get(row.sale).data,tx,keys,finalizers[0],rpc));
    }
    confirmed.push({ ...row, signature, verified:true, treasuryPaidRaw:String(t), buybackPaidRaw:String(b) });
  }
  return confirmed;
}

// Isolate each receipt so an unavailable proof never hides its neighbors.
export async function verifyReportedPayment(launch, rpc) {
  try {
    const [confirmed] = await confirmPayments([launch], rpc);
    return confirmed;
  } catch {
    return null;
  }
}

export async function verifyLaunchPayments({ launches, rpc }) {
  try {
    return await confirmPayments(launches, rpc);
  } catch {
    throw Error("Could not verify finalized Fair Launch payments");
  }
}

function summarize(state, launch, launches, indexedThrough, info, pricedAt) {
  const days = {}, tokens = new Map(), metadata = new Map(assets.map(([mint,symbol,decimals]) => [mint,{symbol,decimals}]));
  metadata.set(String(USDC), { symbol:"USDC", decimals:6 });
  for (const r of launches) metadata.set(r.mint, { ...metadata.get(r.mint), decimals:r.decimals });
  const totals = { ammUsd:0, launchUsd:0, totalUsd:0 };
  for (let ts = START; ts < state.end; ts += 86400) {
    const day = date(ts);
    days[day] = { date:day, ammUsd:0, launchUsd:0, totalUsd:0, ammRawByMint:{...state.days[day]}, launchRawByMint:{} };
  }
  for (const r of launches) add(days[r.settledAt.slice(0,10)].launchRawByMint,r.mint,BigInt(r.treasuryRaw)+BigInt(r.buybackRaw));
  for (const day of Object.values(days)) {
    for (const source of ["amm","launch"]) for (const [mint,raw] of Object.entries(day[source+"RawByMint"])) {
      if (!tokens.has(mint)) {
        const t = info[mint], pin = metadata.get(mint);
        if (t) check(t.mint === mint && (!pin || pin.decimals === t.decimals), "Mismatched token metadata");
        const decimals = pin?.decimals ?? t?.decimals ?? null;
        check(decimals === null || (Number.isInteger(decimals) && decimals >= 0 && decimals <= 255));
        const symbol = pin?.symbol ?? (/^[\w.$-]{1,18}$/.test(t?.symbol ?? "") ? t.symbol : mint.slice(0,6)+"…");
        const priceUsd = decimals !== null && Number.isFinite(t?.usd) && t.usd > 0 ? t.usd : null;
        tokens.set(mint,{ mint, symbol, decimals, priceUsd, ammRaw:"0", launchRaw:"0", totalRaw:"0", usd:priceUsd ? 0 : null });
      }
      const token = tokens.get(mint);
      add(token, source+"Raw", BigInt(raw));
      add(token, "totalRaw", BigInt(raw));
      if (token.priceUsd === null) continue;
      const usd = Number(raw)/10**token.decimals * token.priceUsd;
      check(Number.isFinite(usd));
      day[source+"Usd"] += usd;
      token.usd += usd;
    }
    day.totalUsd = day.ammUsd + day.launchUsd;
    totals.ammUsd += day.ammUsd;
    totals.launchUsd += day.launchUsd;
  }
  totals.totalUsd = totals.ammUsd + totals.launchUsd;
  const list = [...tokens.values()].sort((a,b) => (b.usd ?? -1)-(a.usd ?? -1));
  const unpricedMints = list.filter(t => t.usd === null).map(t => t.mint);
  check(Number.isFinite(totals.totalUsd) && unpricedMints.length < list.length, "Revenue prices unavailable");
  const asOf = iso(state.end-1);
  return { version:1, asOf, pricedAt:new Date(pricedAt).toISOString(), ...totals, tokens:list, unpricedMints,
    daily:Object.values(days), launches, sources:{ ...sources },
    coverage:{ from:iso(START), through:asOf, ammIndexedThrough:iso(indexedThrough), launchIndexedThrough:iso(launch.through),
      swaps:state.swaps, sales:launch.sales, settled:launches.length, verifiedPayments:launches.filter(r=>r.verified).length,
      partialPrices:!!unpricedMints.length, pricing:"Current USD quotes applied to all days" } };
}

// The application should cache the returned report and retain its last known
// good value when an upstream is unavailable. The archive cursor is exclusive.
export async function loadRevenue({ fetchImpl = fetch, now = Date.now(), previous, rpc, bootstrap = true, forDisplay = false } = {}) {
  const signal = AbortSignal.timeout(20000);
  const get = async url => {
    try {
      const response = await fetchImpl(url, { signal, redirect:"error" });
      check(response.ok);
      return await response.json();
    } catch { throw Error("Revenue source unavailable"); }
  };
  const state = structuredClone(checkpoints.get(previous) ?? initial(bootstrap));
  // A one-second historical query returns the verified high-water mark.
  const [probe,index] = await Promise.all([trades(get,END-1,END),get(sources.presales)]);
  const launch = settlements(index, now);
  const end = Math.min(probe.indexedThrough, launch.through, Math.floor(now/1000));
  // Only the public dashboard may show a delayed, explicitly dated snapshot.
  // Keep the same exclusive cutoff for both sources and all verification checks.
  const age = Math.floor(now/1000) - end;
  check(end >= state.end && age <= (forDisplay ? 86400 : 3600), "Stale AMM metrics");
  await append(get,state,end);
  let launches = launch.rows.filter(r => Date.parse(r.settledAt) < end * 1000);
  if (rpc) launches = await verifyLaunchPayments({launches,rpc});
  const mints = [...new Set([...Object.values(state.days).flatMap(day => Object.keys(day)), ...launches.map(r => r.mint)])];
  const info = {};
  for (let i=0; i<mints.length; i+=100) {
    const ids = mints.slice(i,i+100);
    const page = await get(sources.prices+"?mints="+ids.join(","));
    check(page && typeof page === "object" && !Array.isArray(page));
    for (const id of ids) info[id] = page[id];
  }
  const report = summarize(state,launch,launches,probe.indexedThrough,info,now);
  if (forDisplay) report.stale = age > 3600;
  checkpoints.set(report,state);
  return report;
}
