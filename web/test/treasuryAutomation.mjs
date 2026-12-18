import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Keypair,PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {signer,verifySignatures} from '../treasury/execution.mjs';
import {reserve} from '../treasury/buybacks.mjs';
import {SOL,LEAN} from '../src/dayPrices.js';
import {quotePolicy,nextBuy,DAY,MAX_BUY,FLOOR} from '../treasury/order.mjs';
import {empty,credit,limits,load,save,settle,available,liquidity,digest} from '../../treasury/ledger.mjs';
import {combine} from '../api/revenue.js';

const seed={sale:'sale',signature:'test',mint:SOL,tokenProgram:null,verified:true,buybackRaw:'1200000000',buybackPaidRaw:'1200000000'};
const now=Date.now(),balance=2000000000n;
const iso=t=>new Date(t).toISOString();
test("deduplicate receipts, exclude unconfirmed SOL and unrelated funds",()=>{
  const s=empty();
  assert.throws(()=>limits(s,balance,MAX_BUY,now));
  credit(s,[seed,seed]);
  assert.equal(available(s),1200000000n);
  for(const patch of [{verified:false},{mint:LEAN},{buybackPaidRaw:"1"},{sale:"other"},{signature:"again"}])
    assert.throws(()=>credit(s,[{...seed,...patch}]));
  assert.throws(()=>limits(s,MAX_BUY+FLOOR,MAX_BUY,now));
  assert.throws(()=>limits(s,balance,MAX_BUY+1n,now));
  limits(s,balance,MAX_BUY,now);
  s.pending={signature:"pending"};
  assert.throws(()=>limits(s,balance,MAX_BUY,now));
});
test("rolling day and hourly cooldown have no midnight reset",()=>{
  const s=empty();credit(s,[seed]);
  const check=()=>nextBuy({balance,verified:available(s),trades:s.events,now});
  for(let i=0;i<10;i++)s.events.push({ok:true,kind:"buy",spentRaw:String(MAX_BUY),delta:"0",at:iso(now-DAY+30000+i*3600000)});
  assert.equal(check(),0n);
  assert.throws(()=>limits(s,balance,MAX_BUY,now));
  s.events[0].at=iso(now-DAY-120001);
  assert.equal(check(),MAX_BUY);
  s.events[0].at=iso(now-1000);
  assert.equal(check(),0n);
});
test("price limits include integer minimum, stale slots, size and impact",()=>{
  const q={amount:MAX_BUY,out:10000000000n,min:9950000000n,slip:50,impact:0.01};
  const p={[SOL]:{usdPrice:50,blockId:2000},[LEAN]:{usdPrice:0.0005,blockId:2000}};
  quotePolicy(q,p,MAX_BUY,2001);
  for(const patch of [{impact:0.031},{slip:51},{min:9949999999n},{out:9710000000n,min:9670000000n}])
    assert.throws(()=>quotePolicy({...q,...patch},p,MAX_BUY,2001));
  assert.throws(()=>quotePolicy(q,p,MAX_BUY,5000));
});
test("pending journal survives restart, mismatches stop, settled SOL counted once after network costs",()=>{
  const folder=mkdtempSync(join(tmpdir(),"treasury-test-"));
  try{
    const path=join(folder,"state");
    const m={serialize:()=>Buffer.from("simulated"),staticAccountKeys:[reserve]};
    const state=empty();
    state.pending={kind:"sweep",signature:"one",hash:digest(m),raw:"1000000",mint:SOL};
    save(path,state);
    const s=load(path);
    const tx={transaction:{message:m,signatures:["one"]},blockTime:Math.floor(now/1000),
      meta:{err:null,fee:15000,preBalances:[50000000,0,123,123,1400000],postBalances:[50985000,0,123,123,400000]}};
    assert.throws(()=>settle(s,{...tx,transaction:{...tx.transaction,signatures:["other"]}}));
    assert.equal(settle(s,tx).raw,"1000000");
    assert.equal(available(s),485000n);
    assert.equal(liquidity(s),500000n);
    assert.throws(()=>settle(s,tx));
  }finally{rmSync(folder,{recursive:true,force:true})}
});
test("local signer verifies exact bytes, rejects wallet mismatch and modified signatures",()=>{
  const pair=Keypair.generate();
  const tx=new VersionedTransaction(new TransactionMessage({payerKey:pair.publicKey,instructions:[],recentBlockhash:String(PublicKey.default)}).compileToV0Message());
  const bytes=pair.secretKey;
  assert.throws(()=>signer(bytes,reserve));
  tx.sign([signer(bytes,pair.publicKey)]);
  bytes.fill(0);verifySignatures(tx);
  tx.signatures[0][17]^=1;
  assert.throws(()=>verifySignatures(tx));
});
test("claimable only counts protocol counters and missing reads remain unknown",()=>{
  const report={totalUsd:100,tokens:[{mint:SOL,priceUsd:50,decimals:9}]};
  const snap=combine(report,[{mint:SOL,amount:500000000n},{mint:SOL,amount:500000000n}],null);
  assert.equal(snap.claimableUsd,50);
  assert.equal(snap.totalUsd,100);
  assert.equal(combine(report,null,null).claimableUsd,null);
});

test("set aside half of each gross AMM SOL claim and leave the launch treasury alone",()=>{
  const s=empty();credit(s,[seed]);
  s.events.push({kind:"sweep",ok:true,raw:"200000001",delta:"199985001"});
  assert.equal(liquidity(s),100000001n);
  assert.equal(available(s),1299985000n);
  assert.throws(()=>limits(s,FLOOR+MAX_BUY+5000000n,MAX_BUY,now));
  limits(s,FLOOR+liquidity(s)+MAX_BUY+5000000n,MAX_BUY,now);
});
