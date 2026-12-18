import assert from "node:assert/strict";
import {SOL, LEAN, QUOTES, poolPairFromSwap} from "../src/dayPrices.js";
for (const mint of QUOTES) {
  assert.deepEqual(poolPairFromSwap(mint, LEAN),[LEAN,mint]);
  assert.deepEqual(poolPairFromSwap(LEAN, mint),[LEAN,mint]);
}
assert.deepEqual(poolPairFromSwap(SOL, QUOTES[0]),[SOL,QUOTES[0]]);
assert.deepEqual(poolPairFromSwap(QUOTES[0], SOL),[SOL,QUOTES[0]]);
assert.deepEqual(poolPairFromSwap("customA","customB"),["customA","customB"]);
import {withdrawalFloor, transferFee, readPool, readPosition, feeRate, protocolRate, quote} from "../src/v2.js";
const b=Buffer.alloc(1056).subarray(32), encode=x=>Buffer.from(x).toString("hex");
b.write("LEANAMM2");
b[12]=1; b[424]=1; b[552+64]=2; b[376+3]=128;
for(const [offset,v] of [[176,1000000000n],[184,4000000000n],[208,2000000000n],[288,10000000n]]) b.writeBigUInt64LE(v,offset);
const p=readPool(b,encode);
assert.equal(p.adjustable,true);
assert.equal(p.a.flags,2147483648);
assert.equal(p.a.authorities.permanentDelegate,"01"+"00".repeat(31));
assert.equal(p.a.authorities.pause,null);
assert.equal(p.b.authorities.transferHook,"02"+"00".repeat(31));
assert.throws(()=>readPool(b.subarray(1),encode));
const position=Buffer.alloc(320);
position.write("LEANPOS2"); position.writeBigUInt64LE(42n,80);
assert.equal(readPosition(position,encode).permanent,42n);
assert.throws(()=>readPosition(b,encode));
for(const [f,r] of [[500000,250000],[4999999,2499999],[5000000,2500000],[10000000,2500000],[15000000,3000000],[20000000,3500000]]) assert.equal(protocolRate(BigInt(f)),BigInt(r));
const clock={slot:0n};
const q=quote(p,true,10000000n,clock);
assert.equal(q.sent,39207920n);
assert.equal(q.total,396040n);
assert.equal(q.protocol,99010n);
assert.equal(q.lp+q.protocol,q.total);
assert.equal(quote({...p,activation:1n},true,100n,clock),null);
assert.equal(quote({...p,b:{...p.b,virtual:10n**15n}},true,10000000n,clock),null);
// Explicitly distinguish A and B. Old mode 0 pays output, while new modes
// pay only B in both directions. Reinvestment only uses the LP portion.
for(const mode of [0,1,2]) for(const dir of [true,false]) {
  const sample={...p,a:{...p.a,mint:"base"},b:{...p.b,mint:"quote"},mode,compound:mode===2?5000:0};
  const result=quote(sample,dir,10000000n,clock);
  assert.equal(result.feeMint,!dir && !mode?"base":"quote");
  assert.equal(result.onInput,!dir && mode!==0);
  assert.equal(result.total,result.protocol+result.lp+result.compounded);
  assert.equal(result.compounded,mode===2?(result.total-result.protocol)/2n:0n);
}
const reverse=quote({...p,mode:1},false,40000000n,clock);
assert.equal(reverse.received,39600000n*1000000000n/4039600000n);
assert.equal(reverse.protocol,100000n);
const transfer={...p,b:{...p.b,flags:2}};
assert.throws(()=>quote(transfer,true,10000000n,clock));
assert.equal(quote(transfer,true,10000000n,{...clock,feeB:{bps:100n,maximum:10n}}).received,q.received-10n);
const scheduled={...p,periods:2n,frequency:10n,reduction:1000n};
assert.equal(feeRate({...scheduled,schedule:1},30n),9998000n);
assert.equal(feeRate({...scheduled,schedule:2},20n),8100000n);
assert.equal(feeRate({...p,dynamic:true,volatility:100000n,control:1n},1n),10000001n);
const boundary = { ...p, mode:2, compound:10000, a:{...p.a, virtual:1000000000000n}, b:{...p.b, virtual:2n**64n-1n-4990000000n} };
assert.equal(quote(boundary,false,1000000000n,clock),null);
assert(quote({...boundary,compound:0},false,1000000000n,clock).received>0n);
// A valid constant-product payout can still overflow Program.deltaBins.
// Test both the previous reserve and a different, pre-filter reference.
const limit=(2n**64n-1n)/20_000n;
const dynamic={...p,dynamic:true,lastUpdate:10n,filter:1,referenceB:1n,b:{...p.b,reserve:1n}};
const now={slot:99n,unixTime:10n};
assert(quote(dynamic,false,limit,now));
assert.equal(quote(dynamic,false,limit+1n,now),null);
const stale={...dynamic,b:{...dynamic.b,reserve:2n}};
assert.equal(quote(stale,false,limit,now),null);
assert(quote(stale,false,limit,{...now,unixTime:11n}));
assert(quote({...stale,referenceB:0n},false,limit,now));
const falling={...dynamic,a:{...p.a,reserve:1n},b:{...p.b,reserve:limit+2n}};
assert.equal(quote(falling,true,limit+1n,now),null);
assert(quote({...falling,dynamic:false},true,limit+1n,now));
// Fee rounding and the cap must not weaken the previous gross floor.
// Compare with an independent linear search over small raw withdrawals.
for (const bps of [0n,1n,500n,5000n,9999n,10000n]) for (const maximum of [0n,3n,100n]) {
  const fee={bps,maximum};
  const net=n=>n-transferFee(n,fee);
  for (const slip of [0,50,2500,5000,10000]) for(let gross=0n;gross<64n;gross++) {
    const floor=n=>n===0n?0n:BigInt(Math.max(1,Math.floor(Number(n)*(1-slip/10000))));
    let want=floor(gross);
    while(net(want)<floor(net(gross))) want++;
    assert.equal(withdrawalFloor(gross,fee,slip),want);
  }
}
assert.equal(withdrawalFloor(9n,{bps:1n,maximum:2n},5000),5n);
assert.equal(withdrawalFloor(9n,null,5000),4n);
assert.throws(()=>withdrawalFloor(1n,null,-1));
// A quote from rest and the first quote after idle use stored volatility.
const idle={...p,dynamic:true,volatility:100000n,control:100000n,filter:1,decay:3,lastUpdate:1n};
assert.equal(feeRate(idle,99n)-feeRate({...idle,volatility:0n},99n),10000n);
console.log("v2 account and quote checks passed");
