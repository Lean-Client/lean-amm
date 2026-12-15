// Minimal router leg for classic SPL Token, pre-funded accounts, ExactIn.
// No network, wallet, ATA creation, SOL wrapping, signing or broadcast.
// Verify the mainnet deployment upstream before admitting any snapshots.
import { PublicKey, SYSVAR_CLOCK_PUBKEY, TransactionInstruction } from "@solana/web3.js";
import { TOKEN } from "../src/amm.js";
import { readPool, quoteSwap, U64 } from "../src/v2.js";
import { inspectPoolSnapshot } from "../src/v2accounts.js";
import { V2_PROGRAM } from "../src/v2deployment.js";

const program = new PublicKey(V2_PROGRAM);
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

// Use the discovery header to request these six accounts together. The pool
// itself is refreshed too. Do not keep an older price if an update fails.
export function accountPlan(address, account) {
  if (!account?.owner.equals(program) || account.executable) throw Error("Wrong pool owner");
  const p = readPool(account.data, bytes => new PublicKey(bytes));
  return [address, p.a.mint, p.b.mint, p.a.vault, p.b.vault, SYSVAR_CLOCK_PUBKEY];
}

// rows: ordered { pubkey: PublicKey, account: AccountInfo<Buffer> } pairs
// from a single snapshot, in accountPlan order.
export function updateClassic(rows) {
  const address = rows[0].pubkey;
  const plan = accountPlan(address, rows[0].account);
  requireThat(rows.length === plan.length && plan.every((key,i) =>
    rows[i]?.pubkey.equals(key) && rows[i].account && !rows[i].account.executable), "Missing or changed account");
  const [,mintA,mintB,vaultA,vaultB] = plan;
  const pool = inspectPoolSnapshot({program,address,mintA,mintB,vaultA,vaultB},
    rows.map(r => r.account));
  requireThat(pool.progA.equals(TOKEN) && pool.progB.equals(TOKEN), "Classic SPL pairs only");
  requireThat(pool.active && pool.liquidity && !pool.blocked && !pool.impaired, "Inactive or blocked");
  return pool;
}

// Input/output are PublicKeys. All amounts are raw bigint values.
// Treat errors or a null result as an unavailable edge.
export function exactIn(pool, input, output, amount) {
  const aToB = input.equals(pool.mintA) && output.equals(pool.mintB);
  if (!(aToB || (input.equals(pool.mintB) && output.equals(pool.mintA)))) return null;
  if (!pool.program.equals(program) || !pool.progA.equals(TOKEN) || !pool.progB.equals(TOKEN)) return null;
  const q = quoteSwap(pool, aToB, amount);
  if (!q) return null;
  return {direction:aToB ? 0 : 1, inAmount:amount, outAmount:q.received,
    feeAmount:q.total, feeMint:q.feeMint, protocolAmount:q.protocol, ratePpb:q.rate};
}

// Refresh the snapshot first. The caller checks ownership, balances,
// delegations and destination policy, and supplies the original approved floor.
export function swapInstruction(pool, {authority, source, destination, input, output, amount, minOut}) {
  const q = exactIn(pool, input, output, amount);
  requireThat(q && typeof minOut === "bigint" && minOut > 0n && minOut <= U64 && minOut <= q.outAmount,
    "No executable quote at the approved minimum");
  const [vin,vout] = q.direction === 0 ? [pool.vaultA,pool.vaultB] : [pool.vaultB,pool.vaultA];
  const accounts = [authority,pool.address,pool.auth,input,output,vin,vout,source,destination,TOKEN,TOKEN];
  requireThat(new Set(accounts.map(k => k.toBase58())).size === 10, "Aliased swap accounts");
  const keys = accounts.map((pubkey,i) => ({pubkey, isSigner:i===0,
    isWritable:i===0 || i===1 || (i>=5 && i<=8)}));
  const data = Buffer.alloc(20); // trailing hook counts are both zero
  data[0] = 3;
  data[1] = q.direction;
  data.writeBigUInt64LE(amount,2);
  data.writeBigUInt64LE(minOut,10);
  return new TransactionInstruction({programId:program,keys,data});
}
