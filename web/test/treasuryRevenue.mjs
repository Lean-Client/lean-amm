// Offline by default. TREASURY_LIVE=1 also rebuilds the AMM checkpoint
// directly from the public finalized index, without an RPC or a wallet.
import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { V2_PROGRAM, V2_GENESIS } from "../src/v2deployment.js";
import { releases, saleAuthority, extended, ownToken, USDC } from "../src/presaleWire.js";
import { SOL, LEAN } from "../src/dayPrices.js";
import { loadRevenue, verifyLaunchPayments, TREASURY, BUYBACK, INITIAL_PAYMENTS } from "../treasury/revenue.mjs";

const cutoff = 1797570200, now = (cutoff+600)*1000;
const key = n => String(new PublicKey(Buffer.alloc(32,n)));
const pk = k => new PublicKey(k);
const asset = (mint,symbol,decimals,usd) => ({mint,symbol,decimals,usd});
const feeless = "7HaEjhEbuwvtFmXMQCPAFzUDztnGkRkA3GLpapTYf2Ti", rtm = "GSCcgumuunx1zS6MyGANdspuq2mMKjouZvo3oP6PQV8R";
// Dec 18 CSV reference prices allow exact regression checks without relying on a changing market.
const info = {
  [SOL]:asset(SOL,"SOL",9,55.39228200831566),
  [feeless]:asset(feeless,"FEELESS",6,0.00002401350777174097),
  [LEAN]:asset(LEAN,"LEAN",6,0.0006852547134969459),
  [rtm]:asset(rtm,"RTM",6,0.015714812032984804),
};
function saleBytes(row, state=2) {
  const d=Buffer.alloc(744);
  d.write("LLAUNCH1");
  d[10]=releases.get(row.program).venue;
  d[11]=state;
  d[13]=9;
  d.writeBigUInt64LE(10n,208);
  d.writeBigUInt64LE(BigInt(row.acceptedRaw),216);
  d.writeBigUInt64LE(BigInt(row.acceptedRaw)+321n,256); // excess is refunded, never fee-bearing
  d.writeBigUInt64LE(BigInt(row.acceptedRaw),272);
  d.writeBigUInt64LE(BigInt(Date.parse(row.settledAt)/1000),280);
  return d;
}
function index() {
  const accounts=[], addresses=[];
  const clock=Buffer.alloc(40);
  clock.writeBigInt64LE(BigInt(now/1000),32);
  const add=(pubkey,owner,d)=>accounts.push([pubkey,owner,"0",d.toString("base64")]);
  add(String(SYSVAR_CLOCK_PUBKEY),key(1),clock);
  for(const row of INITIAL_PAYMENTS) {
    addresses.push(row.sale);
    add(row.sale,row.program,saleBytes(row));
  }
  for(const state of [1,3]){
    addresses.push(key(state));
    add(key(state),INITIAL_PAYMENTS[0].program,saleBytes(INITIAL_PAYMENTS[0],state));
  }
  return {version:1,cluster:"mainnet-beta",at:now,addresses,programs:[...releases.keys()],preview:{accounts}};
}
const swap=(instruction=0,overrides={})=>({ time:cutoff+1, slot:100, instruction, signature:INITIAL_PAYMENTS[0].signature,
  pool:key(70), mintIn:LEAN, mintOut:SOL, feeMint:SOL, fee:"999", protocol:"17", ...overrides });
function api({ rows=[], end=cutoff, launches=index(), prices=info, mutate }={}) {
  const calls=[];
  const fetchImpl=async url=>{
    const u=new URL(url);
    calls.push(u);
    if (u.pathname==="/api/presales") return Response.json(launches);
    if (u.pathname==="/token-info") return Response.json(prices);
    assert.equal(u.pathname,"/v2/metrics");
    const start=+u.searchParams.get("start"), through=+u.searchParams.get("end"), offset=+u.searchParams.get("offset");
    const all=rows.filter(t=>t.time>=start && t.time<through);
    const page={version:2,program:V2_PROGRAM,offset,start,end:through,indexedThrough:end,total:all.length,
      trades:all.slice(offset,offset+500),nextOffset:offset+500<all.length?offset+500:null};
    if(start>=cutoff) mutate?.(page);
    return Response.json(page);
  };
  return {fetchImpl,calls,now};
}

test("Dec 18 checkpoint matches the CSV across all assets, excluding LP and refunded contributions",async()=>{
  const result=await loadRevenue(api());
  assert.equal(result.coverage.swaps,5025);
  assert.equal(result.coverage.sales,6);
  assert.equal(result.coverage.settled,4);
  assert.equal(result.coverage.verifiedPayments,4);
  assert.equal(result.asOf,"2026-12-18T05:03:19.000Z");
  assert.deepEqual(Object.fromEntries(result.tokens.map(t=>[t.symbol,t.ammRaw])),{
    SOL:"2934346244",FEELESS:"5857593308",LEAN:"268698321",RTM:"77468765",
  });
  assert.equal(result.tokens.find(t=>t.symbol==="SOL").launchRaw,"15172500000");
  assert.deepEqual(result.daily.map(r=>r.launchRawByMint[SOL]??"0"),["0","0","3147500000","0","2500000000","9525000000","0"]);
  assert.deepEqual(result.launches.map(r=>r.signature),INITIAL_PAYMENTS.map(r=>r.signature));
  assert.ok(Math.abs(result.launchUsd-840.4393987711694)<1e-9);
  assert.ok(Math.abs(result.ammUsd-164.08232989149163)<1e-9);
  assert.ok(Math.abs(result.daily.reduce((n,d)=>n+d.totalUsd,0)-result.totalUsd)<1e-9);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
});

test("complete pagination, routed swap legs, trusted incremental state and half-open windows",async()=>{
  const rows=Array.from({length:501},(_,i)=>swap(i));
  rows.push(swap(502,{time:cutoff+2,protocol:"5"}));
  const f=api({rows,end:cutoff+2});
  const a=await loadRevenue(f);
  assert.equal(a.coverage.swaps,5526);
  assert.equal(a.daily.at(-1).ammRawByMint[SOL],String(18944010n+501n*17n));
  assert.equal(f.calls.filter(u=>u.pathname==="/v2/metrics").length,3);
  a.daily.at(-1).ammRawByMint[SOL]="0";
  const next=api({rows,end:cutoff+3});
  const b=await loadRevenue({...next,previous:a});
  assert.equal(b.daily.at(-1).ammRawByMint[SOL],String(18944010n+501n*17n+5n));
  assert.equal(b.coverage.swaps,5527);
  assert.ok(next.calls.some(u=>u.searchParams.get("start")===String(cutoff+2)));
});

test("coverage fails closed on partial pages, bad protocol shares, stale records and missing historical sales",async()=>{
  for(const mutate of [p=>p.trades.pop(),p=>p.nextOffset=500,p=>p.trades.push(p.trades[0]),
    p=>p.trades[0].protocol="1000",p=>p.trades[0].feeMint=key(42),p=>p.trades[0].time=p.end,p=>p.program=key(38)])
    await assert.rejects(loadRevenue(api({rows:[swap()],end:cutoff+2,mutate})));
  await assert.rejects(loadRevenue(api({rows:[swap(),swap()],end:cutoff+2})),/Invalid AMM trade/);
  for (const edit of [l=>l.at-=900_000,l=>l.addresses.shift(),l=>l.programs.pop(),l=>l.addresses.push(key(4)),
    l=>l.preview.accounts[1][1]=key(8),l=>l.preview.accounts[1][3]="invalid"]) {
    const launches=index();
    edit(launches);
    await assert.rejects(loadRevenue(api({launches})));
  }
  await assert.rejects(loadRevenue({now,fetchImpl:()=>{throw Error("do not expose transport errors")}}),
    {message:"Revenue source unavailable"});
});

test("custom Token-2022 raises use the bound vault mint and preserve raw totals when there is no quote",async()=>{
  const launches=index(), mint=key(40), sale=key(48);
  const program=[...releases].find(([,pin])=>pin.extendedQuote)[0];
  const [auth,bump]=saleAuthority(pk(sale),pk(program)), address=ownToken(auth,pk(mint),extended);
  const d=saleBytes({...INITIAL_PAYMENTS[0],program,acceptedRaw:"2020"});
  d[8]=bump; d[9]=1; d[13]=7;
  d.set(pk(key(12)).toBytes(),16);
  d.set(address.toBytes(),80);
  const v=Buffer.alloc(178);
  v.set(pk(mint).toBytes());v.set(auth.toBytes(),32);v[108]=1;v.set([2,2,0,8,0],165);
  launches.addresses.push(sale);
  launches.preview.accounts.push([sale,program,"0",d.toString("base64")],[String(address),String(extended),"0",v.toString("base64")]);
  const result=await loadRevenue(api({launches}));
  const record=result.launches.find(r=>r.sale===sale);
  assert.equal(record.signature,null);
  assert.equal(record.verified,false);
  assert.equal(record.treasuryRaw,"50");
  assert.equal(record.buybackRaw,"51");
  assert.equal(record.buybackPaidRaw,null);
  assert.equal(record.mint,mint);
  assert.deepEqual(result.unpricedMints,[mint]);
  assert.equal(result.coverage.partialPrices,true);
  assert.equal(result.tokens.find(t=>t.mint===mint).totalRaw,"101");
  assert.equal(result.tokens.find(t=>t.mint===mint).usd,null);
  v.set(USDC.toBytes());
  launches.preview.accounts.at(-1)[3]=v.toString("base64");
  await assert.rejects(loadRevenue(api({launches})));
});

function fakeRpc(edit=()=>{}) {
  return async (method,args)=>{
    if(method==="getGenesisHash") return V2_GENESIS;
    assert.equal(args[1].commitment,"finalized");
    if(method==="getMultipleAccounts")return {value:args[0].map(sale=>{
      const r=INITIAL_PAYMENTS.find(z=>z.sale===sale);
      return {owner:r.program,data:[saleBytes(r).toString("base64"),"base64"],executable:false};
    })};
    assert.equal(method,"getTransaction");
    const row=INITIAL_PAYMENTS.find(r=>r.signature===args[0]);
    const tx={blockTime:Date.parse(row.settledAt)/1000,
      transaction:{signatures:[row.signature],message:{accountKeys:[key(33),row.sale,row.program],
        instructions:[{programIdIndex:2,data:"Jg",accounts:[1,...Array(9).fill(0),3,4]}]}},
      meta:{err:null,loadedAddresses:{writable:[TREASURY,BUYBACK]},innerInstructions:[],
        preBalances:[0,Number(row.acceptedRaw),0,25,34],postBalances:[0,0,0,25+Number(row.treasuryRaw),34+Number(row.buybackRaw)]}};
    edit(tx);
    return tx;
  };
}

test("fresh payment verification requires mainnet, the exact sale, both recipients, and actual balance deltas",async()=>{
  const check=(rpc,launches=INITIAL_PAYMENTS)=>verifyLaunchPayments({launches,rpc});
  const rows=await check(fakeRpc());
  assert.equal(rows.reduce((n,r)=>n+BigInt(r.buybackPaidRaw),0n),7586250000n);
  assert.equal(rows.reduce((n,r)=>n+BigInt(r.treasuryPaidRaw),0n),7586250000n);
  for (const change of [t=>t.meta.postBalances[4]--,t=>t.meta.postBalances[3]++,t=>t.meta.preBalances[1]--,
    t=>t.meta.loadedAddresses.writable.reverse(),t=>t.blockTime++,t=>t.transaction.message.instructions[0].data="1",
    t=>t.meta.err={},t=>t.transaction.signatures[0]=INITIAL_PAYMENTS.at(-1).signature])
    await assert.rejects(check(fakeRpc(change)),/verify finalized/);
  await assert.rejects(check(async()=>"devnet"),/verify finalized/);
  await assert.rejects(check(fakeRpc(),[INITIAL_PAYMENTS[0],INITIAL_PAYMENTS[0]]),/verify finalized/);
  await assert.rejects(check(fakeRpc(),[{...INITIAL_PAYMENTS[0],acceptedRaw:"0"}]),/verify finalized/);
});

test("the public AMM history reproduces the embedded checkpoint", {skip:process.env.TREASURY_LIVE!=="1"},async()=>{
  const replay=await loadRevenue({...api(),bootstrap:false,fetchImpl:async (url,opts)=>{
    const u=new URL(url);
    if(u.pathname!=="/v2/metrics"||u.searchParams.get("start")===String(cutoff-1))
      return api().fetchImpl(url,opts);
    return fetch(url,opts);
  }});
  const expected=await loadRevenue(api());
  assert.deepEqual(replay.daily,expected.daily);
  assert.deepEqual(replay.tokens,expected.tokens);
  assert.equal(replay.coverage.swaps,expected.coverage.swaps);
});

test("dashboard can show a delayed common cutoff without relaxing payment or coverage checks",async()=>{
  function lag(hours) {
    const later=now+hours*3600000;
    const launches=index();
    launches.at=later;
    const clock=Buffer.alloc(40);
    clock.writeBigInt64LE(BigInt(later/1000),32);
    launches.preview.accounts[0][3]=clock.toString("base64");
    const sale=key(81), extra={...INITIAL_PAYMENTS[0],settledAt:new Date(now).toISOString()};
    launches.addresses.push(sale);
    launches.preview.accounts.push([sale,extra.program,"0",saleBytes(extra).toString("base64")]);
    return {...api({launches,rows:[swap()],end:cutoff+2}),now:later};
  }
  await assert.rejects(loadRevenue(lag(4)),/Stale AMM/);
  await assert.rejects(loadRevenue({...lag(24),forDisplay:true}),/Stale AMM/);
  const report=await loadRevenue({...lag(4),forDisplay:true});
  assert.equal(report.stale,true);
  assert.equal(report.asOf,new Date((cutoff+1)*1000).toISOString());
  assert.equal(report.coverage.swaps,5026);
  assert.equal(report.launches.length,4);
  const next=await loadRevenue({...lag(0),previous:report,forDisplay:true});
  assert.equal(next.stale,false);
  assert.equal(next.coverage.swaps,5026);
  await assert.rejects(loadRevenue({...api({end:cutoff+2,rows:[swap()],mutate:p=>p.trades.pop()}),
    forDisplay:true}),/Incomplete AMM/);
});

test("cold-start fallback retains the newest complete snapshot and drops time-sensitive balances",async()=>{
  const {combine,rememberSnapshot,previousSnapshot}=await import("../api/revenue.js");
  const snap=combine(await loadRevenue(api()),[{mint:SOL,amount:1000000000n}],{heldRaw:"30",boughtRaw:"23"});
  const db=new Map(), store={get:k=>db.get(k),set:(k,v)=>db.set(k,v)};
  await rememberSnapshot(snap,store);
  await rememberSnapshot({...snap,asOf:new Date(0).toISOString()},store);
  const recovered=previousSnapshot([...db.values()][0],now);
  assert.equal(recovered.stale,true);
  assert.equal(recovered.asOf,snap.asOf);
  assert.equal(recovered.totalUsd,snap.totalUsd);
  assert.equal(recovered.buybacks.boughtRaw,"23");
  assert.equal(recovered.buybacks.heldRaw,null);
  assert.equal(recovered.claimableUsd,null);
  assert.ok(recovered.tokens.every(t=>t.claimableRaw===null));
  assert.equal(previousSnapshot(snap,now+86400000),null);
  assert.equal(previousSnapshot({...snap,asOf:"invalid"},now),null);
  assert.equal(combine({...snap,stale:true},null,null).stale,true);
});

test("only an exactly reconstructed native receipt refund can accompany a finalized payment",async()=>{
  const {verifyReportedPayment}=await import("../treasury/revenue.mjs");
  const row=INITIAL_PAYMENTS[0], receipt=key(34), owner=key(35), deposit="4".repeat(88);
  const total=BigInt(row.acceptedRaw)+321n;
  const buf=Buffer.alloc(9);buf[0]=2;buf.writeBigUInt64LE(total,1);
  let encoded="";
  const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  for(let n=BigInt("0x"+buf.toString("hex"));n;n/=58n)encoded=alphabet[Number(n%58n)]+encoded;
  const make=(mutate=()=>{})=>{
    const prev={slot:9,transaction:{signatures:[deposit],message:{
      accountKeys:[row.sale,receipt,owner,row.program,String(PublicKey.default)],
      instructions:[{accounts:[0,1,2,4],programIdIndex:3,data:encoded}]}},
      meta:{err:null,innerInstructions:[],preBalances:[0],postBalances:[Number(total)]}};
    const history=[{signature:row.signature,slot:10,err:null},{signature:deposit,slot:9,err:null}];
    const claim={programIdIndex:2,data:"6",accounts:[1,5,6,7,8,9,10,11]};
    const base=fakeRpc(t=>{
      t.slot=10;
      t.meta.loadedAddresses.writable.push(receipt,owner,key(36),key(37),key(38),key(39),key(40));
      t.meta.preBalances[1]+=321;
      t.meta.preBalances[5]=535600;
      t.meta.postBalances[5]=0;
      t.transaction.message.instructions.push(claim);
      mutate({t,prev,history,claim});
    });
    return async (method,args)=>{
      if(method==="getSignaturesForAddress"){
        assert.equal(args[0],receipt);
        return history;
      }
      if(method==="getTransaction" && args[0]===deposit)return prev;
      if(method!=="getMultipleAccounts")return base(method,args);
      const d=saleBytes(row);
      pk(key(37)).toBuffer().copy(d,48);
      pk(key(38)).toBuffer().copy(d,16);
      d.writeBigUInt64LE(321n,288);
      return {value:[{owner:row.program,data:[d.toString("base64"),"base64"],executable:false}]};
    };
  };
  assert.equal((await verifyReportedPayment(row,make())).buybackPaidRaw,row.buybackRaw);
  const [proof]=await verifyLaunchPayments({launches:[row],rpc:make()});
  assert.equal(proof.buybackPaidRaw,row.buybackRaw);
  assert.equal(proof.treasuryPaidRaw,row.treasuryRaw);
  const {credit,empty,available}=await import("../../treasury/ledger.mjs");
  const journal=empty();
  credit(journal,[proof,proof]);
  assert.equal(available(journal),BigInt(row.buybackRaw));
  assert.equal(journal.sales.length,1);
  for(const mutate of [
    ({t})=>t.meta.preBalances[1]--, ({t})=>t.meta.preBalances[1]++,
    ({t})=>t.meta.postBalances[3]--, ({t})=>t.meta.postBalances[4]++,
    ({t})=>t.meta.postBalances[5]++, ({claim})=>claim.data="7", ({claim})=>claim.accounts[2]=8,
    ({history})=>history.pop(), ({history})=>history.push(history[1]),
    ({prev})=>prev.meta.err={}, ({prev})=>prev.meta.postBalances[0]--,
    ({prev})=>prev.transaction.message.instructions[0].data="6",
    ({t})=>t.transaction.message.instructions.push({programIdIndex:2,accounts:[3],data:"6"}),
    ({t})=>t.meta.innerInstructions.push({instructions:[{programIdIndex:6,accounts:[4]}]}),
    ({claim})=>claim.accounts[4]=9, ({claim})=>claim.accounts[5]=8,
    ({prev})=>prev.transaction.message.instructions[0].accounts[3]=3,
    ({prev})=>prev.slot++, ({history})=>history[0].slot++, ({history})=>history[1].err={},
    ({t})=>t.transaction.message.instructions.reverse()
  ]){
    assert.equal(await verifyReportedPayment(row,make(mutate)),null);
    await assert.rejects(verifyLaunchPayments({launches:[row],rpc:make(mutate)}),/verify finalized/);
  }
});

test("a failed receipt is isolated and finalized evidence is reused only for identical terms",async()=>{
  const {withReceipts}=await import("../api/revenue.js");
  const launches=INITIAL_PAYMENTS.slice(0,2).map(r=>({...r,verified:false,signature:null}));
  const report={launches,coverage:{settled:2}};
  const bad=fakeRpc(tx=>{if(tx.transaction.signatures[0]===INITIAL_PAYMENTS[1].signature)tx.meta.postBalances[3]--});
  const partial=await withReceipts(report,bad);
  assert.equal(partial.coverage.verifiedPayments,1);
  assert.equal(partial.launches[0].signature,INITIAL_PAYMENTS[0].signature);
  assert.equal(partial.launches[1].signature,null);
  assert.equal((await withReceipts(report,null,[partial])).coverage.verifiedPayments,1);
  const complete=await withReceipts(report,fakeRpc(),[partial]);
  assert.equal(complete.coverage.verifiedPayments,2);
  assert.equal((await withReceipts(report,null,[complete])).coverage.verifiedPayments,2);
  assert.equal((await withReceipts({...report,launches:[{...launches[0],buybackRaw:"1"}]},null,[complete])).coverage.verifiedPayments,0);
  assert.equal(launches[0].verified,false);
});

test("slow optional receipts do not block the report or modify a returned snapshot",async()=>{
  const {withReceipts}=await import("../api/revenue.js");
  const report={launches:[{...INITIAL_PAYMENTS[0],verified:false,signature:null}],coverage:{settled:1}};
  let release,calls=0;
  const pending=new Promise(done=>{release=done});
  const result=await withReceipts(report,()=>{calls++;return pending},[],10);
  release(V2_GENESIS);
  await new Promise(done=>setImmediate(done));
  assert.equal(result.coverage.verifiedPayments,0);
  assert.equal(result.launches[0].signature,null);
  assert.equal(calls,1);
});

test("Pump.fun credits only an exact curve purchase and verifies both SOL transfers",async t=>{
  const {presale,position}=await import("../src/presaleReceipts.js");
  const {pumpAddresses,pumpQuote}=await import("../src/pump.js");
  const program=key(144), sale=key(145), owner=key(146);
  assert.ok(!releases.has(program));
  releases.set(program,{venue:6,capped:null,pump:true,instant:true,scheduled:true});
  t.after(()=>releases.delete(program));
  const a=pumpAddresses(sale,program);
  const p={virtualTokens:1073000000000000n,virtualSol:30000000000n,realTokens:793100000000000n,
    supply:1000000000000000n,protocolBps:195n,creatorBps:30n};
  const end=BigInt(cutoff-300),start=end-86400n;
  let budget=1000000000n;
  while(budget<1000001000n && pumpQuote(p,budget).accepted===budget)budget++;
  const q=pumpQuote(p,budget);
  assert.ok(q.accepted<budget);
  const raised=budget+100000000n;
  const d=Buffer.alloc(744);
  d.write("LLAUNCH1"); d[8]=a.bump; d[10]=6; d[11]=1; d[12]=6; d[13]=9; d[601]=a.mintBump;
  for(const [i,k] of [[16,a.mint],[48,a.vault],[80,a.auth],[112,pk(owner)]])d.set(k.toBuffer(),i);
  for(const [i,n] of [[176,start],[184,start],[192,end],[200,end+172800n],[208,budget],[216,budget],[256,raised]])
    d.writeBigUInt64LE(n,i);
  Object.values(p).forEach((n,i)=>d.writeBigUInt64LE(n,608+i*8));
  const read=when=>presale({owner:pk(program),data:d},pk(program),pk(sale),when);
  assert.equal(read(start).phase,"open");
  assert.equal(read(end).phase,"finalize");
  assert.equal(read(end+172800n).phase,"refund");
  d[48]^=1;
  assert.throws(()=>read(start));
  d[48]^=1;
  const launches=index();
  launches.addresses.push(sale);
  launches.preview.accounts.push([sale,program,"0",d.toString("base64")]);
  assert.ok(!(await loadRevenue(api({launches}))).launches.some(r=>r.sale===sale));
  d[11]=2;
  d.writeBigUInt64LE(q.tokens,224);
  d.writeBigUInt64LE(q.accepted,272);
  d.writeBigUInt64LE(end+1n,280);
  d.set(a.curve.toBuffer(),320);
  const receipt=Buffer.alloc(80);
  receipt.writeBigUInt64LE(0x3130545043524c4cn);
  receipt.set(pk(sale).toBuffer(),8);receipt.set(pk(owner).toBuffer(),40);
  receipt.writeBigUInt64LE(raised,72);
  const r=await position({owner:pk(program),data:receipt},pk(key(147)),read(end+2n),pk(owner));
  assert.equal(r.tokens,q.tokens);
  assert.equal(r.back,raised-q.accepted);
  launches.preview.accounts.at(-1)[3]=d.toString("base64");
  const result=await loadRevenue(api({launches}));
  const row=result.launches.find(r=>r.sale===sale);
  assert.equal(row.acceptedRaw,String(q.accepted));
  assert.equal(row.treasuryRaw,String(q.fee/2n));
  assert.equal(row.buybackRaw,String(q.fee-q.fee/2n));
  const signature=INITIAL_PAYMENTS[0].signature;
  const tx=await fakeRpc()("getTransaction",[signature,{commitment:"finalized"}]);
  tx.transaction.message.accountKeys=[key(149),sale,program];
  tx.blockTime=Number(end+1n);
  tx.meta.preBalances[1]=Number(raised);
  tx.meta.postBalances[1]=Number(raised-q.accepted);
  tx.meta.postBalances[3]=25+Number(row.treasuryRaw);
  tx.meta.postBalances[4]=34+Number(row.buybackRaw);
  const verify=()=>verifyLaunchPayments({launches:[{...row,signature}],rpc:async method=>
    method==="getGenesisHash"?V2_GENESIS:method==="getTransaction"?tx:
    {value:[{owner:program,data:[d.toString("base64"),"base64"],executable:false}]}});
  assert.equal((await verify())[0].buybackPaidRaw,row.buybackRaw);
  tx.meta.postBalances[4]++;
  await assert.rejects(verify());
  for(const offset of [10,16,48,80,224,272,320,613,640]) {
    d[offset]^=1;
    launches.preview.accounts.at(-1)[3]=d.toString("base64");
    await assert.rejects(loadRevenue(api({launches})),undefined,"tampered field "+offset);
    d[offset]^=1;
  }
});
