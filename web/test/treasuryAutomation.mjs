import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Keypair,PublicKey,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import {signer,verifySignatures} from '../treasury/execution.mjs';
import {reserve} from '../treasury/buybacks.mjs';
import {SOL,LEAN} from '../src/dayPrices.js';
import {quotePolicy,nextBuy,spendable,THRESHOLD,BUY_FEE,FLOOR} from '../treasury/order.mjs';
import {empty,credit,limits,load,save,settle,available,funds,liquidity,digest} from '../../treasury/ledger.mjs';
import {combine} from '../api/revenue.js';

const seed={sale:'sale',signature:'test',mint:SOL,tokenProgram:null,verified:true,buybackRaw:'12000000000',buybackPaidRaw:'12000000000'};
const now=Date.now(),balance=15000000000n;
test("deduplicate verified receipts, use the exact available budget and reject pending orders",()=>{
  const s=empty();
  credit(s,[seed,seed]);
  assert.equal(available(s),12000000000n);
  for(const patch of [{verified:false},{mint:LEAN},{buybackPaidRaw:"1"},{sale:"other"},{signature:"again"}])
    assert.throws(()=>credit(s,[{...seed,...patch}]));
  const amount=available(s)-FLOOR-BUY_FEE;
  for(const invalid of [0n,100000000n,amount-1n,amount+1n])assert.throws(()=>limits(s,balance,invalid));
  assert.throws(()=>limits(s,available(s)-1n,amount));
  limits(s,balance,amount);
  s.pending={signature:"pending"};
  assert.throws(()=>limits(s,balance,amount));
});
test("strict five SOL threshold on verified budget and cash, including one-lamport boundaries",()=>{
  assert.equal(BUY_FEE,18000n);
  for(const delta of [-1n,0n,1n,3500000000n]){
    const amount=THRESHOLD+delta+FLOOR;
    for(const b of [{verified:amount,balance},{verified:balance,balance:amount}]){
      assert.equal(spendable(b),THRESHOLD+delta);
      assert.equal(nextBuy(b),delta>0n?THRESHOLD+delta-BUY_FEE:0n);
    }
  }
  assert.equal(nextBuy({verified:0n,balance}),0n);
  assert.equal(nextBuy({verified:balance,balance:-1n}),0n);
});
test("order floor includes impact and remaining slippage with a single 10% budget",()=>{
  const amount=10000000000n;
  const p={[SOL]:{usdPrice:50,blockId:2000},[LEAN]:{usdPrice:0.0005,blockId:2000}};
  const quote=(out,impact)=>({amount,out,impact,min:out-out/10n,slip:1000});
  for(const pct of [0,1,5,9,10]){
    const q=quote(10000000000n*BigInt(100-pct),pct/100);
    assert.equal(quotePolicy(q,p,amount,2001),900000000000n);
  }
  const q=quote(950000000000n,.05);
  for(const patch of [{impact:0.10001},{slip:1001},{min:q.min-1n},{min:q.min+1n},quote(899999999999n,.09)])
    assert.throws(()=>quotePolicy({...q,...patch},p,amount,2001));
  assert.throws(()=>quotePolicy(q,p,amount,5000));
  const tiny={...p,[LEAN]:{usdPrice:5e-7,blockId:2000}};
  assert.equal(quotePolicy(quote(1000000000000000n,0),tiny,amount,2000),900000000000000n);
  const fractional={...p,[LEAN]:{usdPrice:0.00054,blockId:2000}};
  assert.equal(quotePolicy(quote(925000000000n,0),fractional,amount,2000),833333333334n);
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
  assert.equal(available(s),12099985000n);
  const cash=available(s)+liquidity(s),amount=nextBuy(funds(s,cash));
  assert.equal(cash-amount-BUY_FEE,FLOOR+liquidity(s));
  assert.throws(()=>limits(s,cash-1n,amount));
  limits(s,cash,amount);
  s.events.push({kind:"buy",ok:true,delta:String(-amount-BUY_FEE),spentRaw:String(amount),at:new Date().toISOString()});
  assert.equal(available(s),FLOOR);
  assert.equal(nextBuy(funds(s,cash-amount-BUY_FEE)),0n);
  s.events.push({kind:"sweep",ok:true,raw:"12000000000",delta:"11999985000"});
  assert.equal(nextBuy(funds(s,cash+12000000000n)),6000000000n-15000n-BUY_FEE);
});
