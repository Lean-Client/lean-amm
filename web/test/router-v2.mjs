// Verify the JS quote and instruction against the same cases replayed by
// tests/examples/router_v2.rs. No production connections or wallet.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {PublicKey} from "@solana/web3.js";
import {accountPlan, updateClassic, exactIn, swapInstruction} from "../examples/route-v2.mjs";
import {V2_BUILD_SHA256,V2_PROGRAM} from "../src/v2deployment.js";
import {TOKEN} from "../src/amm.js";
import {swapTx} from "../src/v2client.js";

const fixture = JSON.parse(await readFile(new URL("../../tests/fixtures/router-v2.json",import.meta.url)));
assert.equal(fixture.programId,V2_PROGRAM);
assert.equal(fixture.executableSha256,V2_BUILD_SHA256);
const rows = fixture.accounts.map(({address,owner,data,lamports}) => ({
  pubkey:new PublicKey(address),
  account:{owner:new PublicKey(owner),data:Buffer.from(data,"base64"),executable:false,lamports}
}));
const plan = accountPlan(rows[0].pubkey,rows[0].account);
assert.deepEqual(plan,rows.map(r=>r.pubkey));
const pool = updateClassic(rows);
assert.equal(pool.clock.slot,BigInt(fixture.slot));
const [authority,source,destination] = [1,2,3].map(n=>new PublicKey(Buffer.alloc(32,n)));
for (const {direction,amountIn,expected} of fixture.cases) {
  const amount = BigInt(amountIn);
  const [input,output,vin,vout] = direction === 0 ?
    [pool.mintA,pool.mintB,pool.vaultA,pool.vaultB] :
    [pool.mintB,pool.mintA,pool.vaultB,pool.vaultA];
  const q = exactIn(pool,input,output,amount);
  console.log(direction === 0 ? "A -> B" : "B -> A",amountIn,"->",q?.outAmount.toString() ?? "no quote");
  if (!expected) { assert.equal(q,null); continue; }
  const args = {input,output,amount,authority,source,destination,minOut:BigInt(expected.netOut)};
  assert.equal(q.direction,direction);
  assert.equal(q.inAmount,amount);
  assert.equal(q.outAmount,args.minOut);
  assert.equal(String(q.feeMint),expected.feeMint);
  assert.equal(q.feeAmount,BigInt(expected.feeAmount));
  assert.equal(q.protocolAmount,BigInt(expected.protocolAmount));
  const ix = swapInstruction(pool,args);
  assert.equal(ix.data.toString("hex"),expected.instructionHex);
  assert.deepEqual(ix.keys.map(k=>k.pubkey),
    [authority,pool.address,pool.auth,input,output,vin,vout,source,destination,TOKEN,TOKEN]);
  assert.equal(String(ix.programId),V2_PROGRAM);
  // Compare the native part of the browser swap. The wallet helper picks
  // its own token accounts, including wrapped SOL accounts.
  const {tx} = swapTx(pool.program,{...pool,nativeRent:2039280},authority,direction===0,amount,q.outAmount);
  const native = tx.instructions.find(i=>i.programId.equals(pool.program));
  assert.deepEqual(native.data,ix.data);
  assert.deepEqual(swapInstruction(pool,{...args,source:native.keys[7].pubkey,
    destination:native.keys[8].pubkey}).keys,native.keys);
  for (const minOut of [0n,q.outAmount+1n]) assert.throws(()=>swapInstruction(pool,{...args,minOut}));
  assert.throws(()=>swapInstruction(pool,{...args,source:vin}));
}
assert.equal(exactIn(pool,pool.mintA,pool.mintA,1000000000n),null);
assert.equal(exactIn(pool,pool.mintB,source,1000000000n),null);
assert.equal(exactIn(pool,pool.mintB,pool.mintA,2n**64n),null);
assert.throws(()=>updateClassic(rows.slice(0,5)));
assert.throws(()=>updateClassic([rows[0],rows[2],rows[1],...rows.slice(3)]));
assert.throws(()=>accountPlan(pool.address,{...rows[0].account,owner:TOKEN}));
for (const [index,offset] of [[0,8],[0,144],[3,32],[4,0],[5,39]]) {
  const data=Buffer.from(rows[index].account.data);
  data[offset]^=128;
  assert.throws(()=>updateClassic(rows.map((r,i)=>i===index?{...r,account:{...r.account,data}}:r)));
}
const short=Buffer.from(rows[4].account.data);
short.writeBigUInt64LE(pool.b.reserve+pool.b.protocol+pool.b.owed-1n,64);
assert.throws(()=>updateClassic(rows.map((r,i)=>i===4?{...r,account:{...r.account,data:short}}:r)));
console.log("Snapshot identity, fees, direction, native accounts, instruction bytes and rejection checks passed");
