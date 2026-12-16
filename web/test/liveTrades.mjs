import assert from "node:assert/strict";
import { V2_BUILD_SHA256,V2_PROGRAM } from "../src/v2deployment.js";
import { localPair } from "../src/marketData.js";
import { marketFrame,liveHistory } from "../src/liveTrades.js";
import { address,examplePool } from "./accounts.mjs";

const pool={...examplePool(22,address(7),address(8)),version:2};
const pair=localPair(pool,String(pool.mintA));
const now=Math.floor(Date.now()/1000),slot=481000000;
const row={pool:pair.id,auth:String(pool.auth),mi:pair.base,mo:pair.quote,
  vi:String(pool.vaultA),vo:String(pool.vaultB),decIn:6,decOut:6,side:"sell",slot,
  t:now-10,sig:"2".repeat(88),instruction:1,in:"5000000",out:"6000000"};
const header={slot,pool:pair.id,live:true,at:now};
const base={...header,type:"snapshot",through:now-10,from:0,program:V2_PROGRAM,
  sha256:V2_BUILD_SHA256,deployedSlot:480486410,trades:[row]};
const frame=marketFrame(null,base,pair,now);
assert.equal(frame.trades.length,1);
for(const patch of [{type:"status"},{at:now-170},{through:now-181},{sha256:"bad"},{program:"bad"},
  {deployedSlot:1},{pool:pair.base},{trades:Array(1025).fill(row)}])
  assert.equal(marketFrame(null,{...base,...patch},pair,now),null);
for(const patch of [{auth:pair.id},{mi:pair.id},{vi:row.vo},{side:"buy"},{sig:"broken"},
  {instruction:-1},{decIn:42},{in:"18446744073709551616"},{out:"0"},{t:now+45}])
  assert.equal(marketFrame(frame,{...base,trades:[{...row,...patch}]},pair,now),null);

const swap={...row,slot:slot+1,t:now,sig:"3".repeat(88)};
const delta={...header,type:"trade",trades:[{...swap,instruction:2},swap]};
const confirmed=marketFrame(frame,delta,pair,now);
assert.deepEqual(marketFrame(confirmed,delta,pair,now),confirmed);
const chart=liveHistory(pair,confirmed,300);
assert.equal(chart.day.count,3);
assert.equal(chart.day.volume,18);
assert.equal(chart.currency,pair.quote);
assert.equal(chart.trades[0].side,"sell");
assert.equal(chart.candles.reduce((total,x)=>total+x.volume,0),18);
const reversed=liveHistory(localPair(pool,pair.quote),confirmed,300);
assert.equal(reversed.day.volume,15);
assert.equal(reversed.trades[0].side,"buy");
const replaced=marketFrame(confirmed,{...base,slot:slot+2},pair,now);
assert.equal(replaced.trades.length,1);
assert.equal(marketFrame(replaced,delta,pair,now),null);
assert.equal(liveHistory(pair,{...frame,from:now-60},300).day.partial,true);
assert.equal(liveHistory(pair,{...frame,at:now+86400},300).day.volume,0);
assert.equal(liveHistory(pair,{...frame,at:now+86400,live:false},300).day.volume,null);
console.log("Live execution validation, rolling totals, currency, direction and corrections passed.");
