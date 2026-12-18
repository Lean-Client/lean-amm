// Replay a captured LiteSVM snapshot. No external calls or wallet.
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { TOKEN, TOKEN_2022, WSOL, ataOf } from "../src/amm.js";
import * as V from "../src/v2client.js";
import { snapshot } from "./v2-fixture.mjs";

const pk = k => new PublicKey(k);
const named = new Map(snapshot.accounts.map(row => [row.name,pk(row.pubkey)]));
const address = name => named.get(name);
const records = new Map(snapshot.accounts.map(row => {
  const data = Buffer.alloc(row.length);
  Buffer.from(row.data,"base64").copy(data);
  return [row.pubkey, { owner:pk(row.owner), executable:false, data }];
}));
const record = key => records.get(key.toBase58()) ?? null;
const row = key => ({ pubkey:key,account:record(key) });
const program = record(address("pool")).owner;
const wallet = pk(record(address("nftAccount")).data.subarray(32,64));
const a = address("mintA"), b = address("mintB");
const chain = {
  async getMinimumBalanceForRentExemption(n) { return snapshot.rent[n]; },
  async getAccountInfo(k) { return record(k); },
  async getMultipleAccountsInfo(keys) {
    assert(keys.length <= 100);
    return keys.map(record);
  },
  async getProgramAccounts(id,{filters}) {
    assert(id.equals(program));
    const position = filters[0].dataSize === 320;
    assert.equal(filters[1].memcmp.bytes,position ? "DkvLjb63pHP" : "DkvLjahoKds");
    if (position) {
      assert.equal(filters[2].memcmp.offset,40);
      assert.equal(filters[2].memcmp.bytes,pk(record(address("position")).data.subarray(40,72)).toBase58());
    }
    return [row(address(position ? "position" : "pool"))];
  },
  async getTokenAccountsByOwner(user,{programId}) {
    assert(programId.equals(TOKEN) && user.equals(wallet));
    return { value:[row(address("nftAccount"))] };
  },
};

await assert.rejects(() => V.fetchPools(chain,undefined),/Configure/);
await assert.rejects(() => V.fetchPool(chain,TOKEN,address("pool")),/Invalid v2/);
await assert.rejects(() => V.fetchPool(chain,a,address("pool")),/owner/);
await assert.rejects(() => V.inspectPair(chain,a,a),/different/);
const [pool] = await V.fetchPools(chain,program);
assert.equal(pool.version,2);
assert(pool.address.equals(address("pool")) && pool.auth && pool.active && !pool.impaired);
assert(pool.mintA.equals(a) && pool.mintB.equals(b));
assert(pool.progA.equals(TOKEN_2022) && pool.progB.equals(TOKEN));
assert.equal(pool.infoA.flags, (2**31) + (2**26) + (2**12) + 2);
assert.equal(pool.a.flags,pool.infoA.flags);
for (const name of ["pause","permanentDelegate","freeze"]) {
  const k = pool.a.authorities[name];
  assert(k.equals(pool.infoA.authorities[name]));
  assert(pool.warnings.some(w => w.includes(k.toBase58())));
}
assert.equal(pool.infoA.fee.bps,100n);
assert.equal(pool.infoA.fee.maximum,1000000n);
assert.equal(pool.a.balance, pool.a.reserve + pool.a.owed + pool.a.protocol);
assert.equal(pool.b.balance, pool.b.reserve + pool.b.owed + pool.b.protocol);
assert.equal(pool.rate,10000000n);
assert.equal(pool.accB,2742465512568576n);
assert.equal(pool.resA,998913130n);
assert.equal(pool.resB,4000646521n);
assert.equal(pool.liquidity,1998999749n);

const [position] = await V.fetchPositions(chain,program,wallet,[pool]);
assert.equal(position.claimA,0n);
assert.equal(position.claimB,297189n);
assert.equal(position.available,pool.liquidity);
assert(!position.canAdjust);
const matured = V.positionState(pool,{...position,unlocked:0n,vesting:500n,cliff:pool.clock.unixTime-20n,
  frequency:10n,cliffAmount:100n,perPeriod:100n,periods:4n});
assert.equal(matured.locked,200n);
assert.equal(matured.available,300n);

const ammIx = built => {
  assert(built.size <= 1232);
  assert(built.tx.feePayer.equals(wallet));
  assert.equal(built.tx.signatures.length,0);
  const ixs = built.tx.instructions.filter(ix => ix.programId.equals(program));
  assert.equal(ixs.length,1);
  return ixs[0];
};
const forward = V.quoteSwap(pool,true,1000000n);
assert.deepEqual(forward,{received:3921412n,sent:3921412n,rate:10000000n,onInput:false,total:39611n,
  protocol:9903n,compounded:14854n,lp:14854n,inputFee:10000n,outputFee:0n,feeMint:b});
const reverse = V.quoteSwap(pool,false,10000000n);
assert.deepEqual(reverse,{received:2441149n,sent:2465808n,rate:10000000n,onInput:true,total:100000n,
  protocol:25000n,compounded:37500n,lp:37500n,inputFee:0n,outputFee:24659n,feeMint:b});
for (const dir of [true,false]) {
  const min = (dir ? forward : reverse).received, amount = dir ? 1000000n : 10000000n;
  const built = await V.refreshSwapTx(chain,program,pool,wallet,dir,amount,min);
  const ix = ammIx(built);
  assert.equal(ix.data.length,20);
  assert.equal(ix.data[0],3);
  assert.equal(ix.data[1],dir ? 0 : 1);
  assert.equal(ix.data.readBigUInt64LE(2),amount);
  assert.equal(ix.data.readBigUInt64LE(10),min);
  assert.equal(ix.data.readUInt16LE(18),0);
  const [i,o] = dir ? [pool.a,pool.b] : [pool.b,pool.a];
  const [pi,po] = dir ? [pool.progA,pool.progB] : [pool.progB,pool.progA];
  assert.deepEqual(ix.keys.map(k=>k.pubkey),[wallet,pool.address,pool.auth,i.mint,o.mint,i.vault,o.vault,
    ataOf(wallet,i.mint,pi),ataOf(wallet,o.mint,po),pi,po]);
  assert.deepEqual(ix.keys.filter(k=>k.isSigner).map(k=>k.pubkey),[wallet]);
}
assert.throws(() => V.swapTx(program,pool,wallet,false,10000000n,reverse.received+1n),/minimum/);
assert.throws(() => V.swapTx(program,pool,wallet,true,1000000n,0n),/minimum/);
assert.equal(V.quoteSwap(pool,true,1n << 64n),null);
assert.equal(V.quoteSwap({...pool,active:false},true,1000000n),null);

const pair = await V.inspectPair(chain,a,b);
const terms = {sendA:1000000000n,sendB:4000000000n,cliff:10000000n,compound:5000,mode:2};
const flat = {sendA:terms.sendA,sendB:terms.sendB,cliff:terms.cliff};
assert.equal(V.previewOpen(pair,flat).terms.mode,1);
assert.throws(()=>V.previewOpen(pair,{...flat,mode:0}),/quote token/);
await assert.rejects(V.openPoolTx(chain,program,wallet,a,b,{...flat,mode:0},0,pair),/quote token/);
const claimable = ammIx(await V.openPoolTx(chain,program,wallet,a,b,flat,0,pair));
assert.equal(claimable.data[3],1);
assert(claimable.keys[4].pubkey.equals(b));
const initial = V.previewOpen(pair,terms);
assert.equal(initial.liquidity,pool.liquidity);
assert.equal(initial.reserveA,999000000n);
assert.equal(initial.reserveB,4000000000n);
const opening = await V.openPoolTx(chain,program,wallet,a,b,terms,0,pair);
const create = ammIx(opening);
assert.equal(opening.size,1212);
assert.equal((await V.openPoolTx(chain,program,wallet,a,b,terms,20000,pair)).size,1224);
assert(opening.position.nft.equals(await PublicKey.createWithSeed(opening.position.address,"nft",TOKEN)));
assert.equal(create.data.length,96);
assert.equal(create.data[0],0);
assert.equal(create.data[1],opening.pool.bump);
assert.equal(create.data[2],2);
assert.equal(create.data[3],2);
assert.equal(create.data.readBigUInt64LE(8),terms.cliff);
assert.equal(create.data.readBigUInt64LE(64),terms.sendA);
assert.equal(create.data.readBigUInt64LE(72),terms.sendB);
assert.equal(create.data.readUInt16LE(80),terms.compound);
assert.deepEqual(create.keys.map(k=>k.pubkey),[wallet,opening.pool.address,opening.pool.auth,a,b,
  opening.pool.vaultA,opening.pool.vaultB,opening.position.address,opening.position.nft,opening.position.nftAccount,
  ataOf(wallet,a,TOKEN_2022),ataOf(wallet,b,TOKEN),TOKEN,TOKEN_2022,TOKEN]);
assert.equal(opening.signers.length,2);
for (const patch of [
  {cliff:499999n},{cliff:890000001n},{activation:pair.clock.unixTime-1n},
  {activation:pair.clock.unixTime+2678401n},{adjustable:1},{mode:1},{compound:10001},
  {schedule:1,periods:10n,frequency:1n,reduction:950001n},
  {schedule:2,periods:10n,frequency:1n,reduction:9999n},
  {dynamic:true,filter:5,decay:5},{dynamic:true,control:16777216},
  {sendA:1},{sendA:-1n},{sendB:0n},{virtualA:1n<<64n},
]) assert.throws(() => V.previewOpen(pair,{...terms,...patch}));
assert(V.previewOpen(pair,{...terms,schedule:1,periods:10n,frequency:1n,reduction:950000n}));
assert(V.previewOpen(pair,{...terms,sendB:0n,virtualB:1000000n}));
assert(V.previewOpen(pair,{...terms,sendA:10n**16n,sendB:10n**16n}).liquidity>0n);

assert.deepEqual(V.quoteAdd(pool,1000000n,4100000n),{liquidity:1981163n,payA:990000n,payB:3964950n,refundA:0n,refundB:135050n});
assert.deepEqual(V.quoteRemove(pool,1000000n),{grossA:499706n,grossB:2001324n,netA:494708n,netB:2001324n});
const positionPlan = action => V.positionTx(chain,program,pool,wallet,action.type==="new"?null:position,action);
for (const [tag,length,action] of [
  [8,1,{type:"new"}],[1,27,{type:"add",sendA:1000000n,sendB:4100000n,minLiquidity:1981163n}],
  [2,27,{type:"remove",liquidity:1000000n,minA:499706n,minB:2001324n}],
  [4,3,{type:"claim"}],[5,49,{type:"lock",permanent:1000n,cliffAmount:100n,perPeriod:200n,periods:3n,frequency:10n}],
]) {
  const ix = ammIx(await positionPlan(action));
  assert.equal(ix.data[0],tag);
  assert.equal(ix.data.length,length);
  assert(ix.keys[0].isSigner && ix.keys[0].pubkey.equals(wallet));
  assert(ix.keys[1].pubkey.equals(pool.address));
}
await assert.rejects(() => positionPlan({type:"lock",permanent:pool.liquidity+1n}),/available/);
await assert.rejects(() => positionPlan({type:"lock",cliffAmount:1000n}),/future/);
await assert.rejects(() => positionPlan({type:"remove",liquidity:1000000n,minA:0n,minB:2001324n}),/minima/);
await assert.rejects(() => positionPlan({type:"adjust"}),/adjustable/);
await assert.rejects(() => positionPlan({type:"add",sendA:1000000n,sendB:4100000n,minLiquidity:1981164n}),/minimum/);

// Mutate copies to check that mint config and balances are refreshed.
async function changed(name,mutate,check) {
  const addr = address(name), prev = record(addr), copy = { ...prev,data:Buffer.from(prev.data) };
  mutate(copy);
  records.set(addr.toBase58(),copy);
  try { await check(); } finally { records.set(addr.toBase58(),prev); }
}
await changed("vaultA", r=>r.data.writeBigUInt64LE(pool.resA-1n,64), async()=>{
  const p = await V.fetchPool(chain,program,pool.address);
  assert(p.impaired && p.blocked);
  assert.equal(V.quoteSwap(p,true,1000000n),null);
  await assert.rejects(() => V.refreshSwapTx(chain,program,pool,wallet,true,1000000n,1000n),/Vault/);
});
await changed("vaultB", r=>r.data[108]=2, async()=>{
  assert.match((await V.fetchPool(chain,program,pool.address)).blocked,/frozen/);
});
await changed("pool", r=>r.data[144]^=1, async()=>{
  assert.equal((await V.fetchPools(chain,program)).length,0);
  await assert.rejects(() => V.fetchPool(chain,program,pool.address),/authority/);
});
await changed("nftAccount", r=>r.data.writeBigUInt64LE(0n,64), async()=>{
  assert.equal((await V.fetchPositions(chain,program,wallet,[pool])).length,0);
  await assert.rejects(() => positionPlan({type:"claim"}),/no longer/);
});
await changed("mintA", r=>r.data[50]^=1, async()=>{
  const p = await V.fetchPool(chain,program,pool.address);
  assert(p.warnings.some(x=>x.includes("permissions have changed")));
  await assert.rejects(() => V.openPoolTx(chain,program,wallet,a,b,terms,0,pair),/Token details changed/);
  await assert.rejects(() => positionPlan({type:"claim"}),/Token details changed/);
});
const mint = record(a);
const tlv = (d,t) => {
  for (let o=166; o+4<=d.length; o+=4+d.readUInt16LE(o+2)) if (d.readUInt16LE(o)===t) return o+4;
  throw Error("Fixture missing extension");
};
const fees = Buffer.from(mint.data), start = tlv(fees,1);
fees.writeBigUInt64LE(15n,start+90);
fees.writeUInt16LE(231,start+106);
const asMint = (data,epoch=14n) => V.readMint(a,{...mint,data},epoch);
assert.equal(asMint(fees).fee.bps,100n);
assert.equal(asMint(fees).upcomingFee.bps,231n);
assert.equal(asMint(fees,15n).fee.bps,231n);
const paused = Buffer.from(mint.data);
paused[tlv(paused,26)+32]=1;
assert.match(asMint(paused).blocked,/paused/);
const hook = Buffer.concat([mint.data,Buffer.from([14,0,64,0]),Buffer.alloc(32),b.toBuffer()]);
assert.match(asMint(hook).blocked,/Hook/);
assert.throws(()=>asMint(hook.subarray(0,-1)),/extension/);
assert.throws(()=>asMint(Buffer.concat([hook,hook.subarray(mint.data.length)])),/extension/);
assert.match(asMint(Buffer.concat([mint.data,Buffer.from([99,0,0,0])])).blocked,/Unsupported/);
assert.throws(()=>V.readMint(WSOL,mint,0n),/wrapped SOL/);
console.log("V2 LiteSVM fixture, account checks, transaction layouts and position tests passed");
