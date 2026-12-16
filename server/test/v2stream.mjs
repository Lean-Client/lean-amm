// Fully synthetic RPC and socket. The browser must see one fill per
// instruction, even when notifications race the finalized index.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as next } from "node:timers/promises";
import { createMarketStream } from "../v2stream.mjs";
import { V2_PROGRAM } from "../v2deployment.mjs";
import { TOKEN, encode } from "../v2state.mjs";
import { swaps } from "../v2history.mjs";

const key=(i,n=32)=>encode(Buffer.alloc(n,i));
const [user,pool,auth,a,b,va,vb,input,output]=Array.from({length:9},(_,i)=>key(i+1));
const keys=[user,pool,auth,a,b,va,vb,input,output,TOKEN,V2_PROGRAM];
const pools=new Map([[pool,{auth,a:{mint:a,vault:va,tokenProgram:TOKEN,decimals:6},
  b:{mint:b,vault:vb,tokenProgram:TOKEN,decimals:6}}]]);
const now=1_795_000_000, start=481_000_000;
function tx(slot,id){
  const data=Buffer.alloc(20);
  data[0]=3;data.writeBigUInt64LE(100n,2);data.writeBigUInt64LE(1n,10);
  function leg(accounts,n){
    const bytes=Buffer.alloc(10);bytes[0]=12;bytes[9]=6;bytes.writeBigUInt64LE(n,1);
    return {data:encode(bytes),accounts,programIdIndex:9,stackHeight:2};
  }
  const ix={data:encode(data),programIdIndex:10,accounts:[0,1,2,3,4,5,6,7,8,9,9]};
  return {slot,blockTime:now-5,transaction:{signatures:[id],message:{accountKeys:keys,instructions:[ix,ix]}},
    meta:{err:null,innerInstructions:[0,1].map(index=>({index,instructions:[leg([7,3,5,0],100n),leg([6,4,8,2],250n)]}))}};
}
const abc=key(35,64), def=key(36,64);
const live=tx(start+1,abc), orphan=tx(start+3,def);
let reader,calls=0,clean=false;
let state={pin:{deployedSlot:480486410,slot:start},pools,
  history:{trades:[],gaps:[],coverage:{indexedThrough:now-15,indexedFrom:now-100}}};
const stream=createMarketStream({index:{snapshot:()=>state},now:()=>now,sleep:async()=>{},
  watch:opts=>{reader=opts;return ()=>{clean=true;}},
  upstream:async (method,args,id,cap)=>{
    calls++;assert.equal(method,"getTransaction");assert.equal(id,1);assert(cap<=1048576);
    assert.equal(args[1].commitment,"confirmed");
    return {status:200,body:Buffer.from(JSON.stringify({id:1,result:args[0]===abc?live:orphan}))};
  }});
const attach=(res,search="pool="+pool,allow=true)=>stream.attach(new URL("https://example.invalid/v2/stream?"+search),res,()=>allow);
const client=()=>Object.assign(new EventEmitter(),{events:[],
  writeHead(status,headers){assert.equal(status,200);assert.match(headers["Content-Type"],/^text\/event-stream/);},
  write(data){this.events.push(JSON.parse(data.slice(6)));return true;},
  end(){this.writableEnded=true;this.emit("close");},
  destroy(){this.destroyed=true;this.end();}});
const one=client(), two=client();
assert.equal(attach(one),503);
stream.reconcile();
assert.equal(attach(one,"pool=bad"),400);
assert.equal(attach(one,"pool="+pool+"&pool="+pool),400);
assert.equal(attach(one,"pool="+user),404);
assert.equal(attach(one,undefined,false),429);
reader.onStatus(true);
assert.equal(attach(one),200);assert.equal(attach(two),200);
assert.equal(one.events[0].live,true);assert.equal(calls,0);
reader.onLog({signature:abc,slot:start+1});
reader.onLog({signature:abc,slot:start+1});
await next();
assert.equal(calls,1);
assert.deepEqual(one.events,two.events);
assert.equal(one.events.at(-1).type,"trade");
assert.deepEqual(one.events.at(-1).trades.map(x=>[x.instruction,x.out]),[[3,"250"],[0,"250"]]);
const rejoin=client();attach(rejoin);
assert.deepEqual(rejoin.events[0].trades,one.events.at(-1).trades);
two.end();
const count=two.events.length;
state.pin.slot=start+2;
state.history.trades=swaps(live,pools,abc);state.history.coverage.indexedThrough=now-4;
stream.reconcile();
const last=()=>one.events.filter(x=>x.type==="snapshot").at(-1);
assert.equal(last().trades.length,2);
assert.equal(two.events.length,count);
reader.onLog({signature:def,slot:start+3});
await next();
assert.equal(one.events.at(-1).type,"trade");
state.pin.slot=start+4;
state.history.coverage.indexedFrom=now-4;
stream.reconcile();
assert.equal(last().trades.length,2,"overlapping same-second fills counted once");
assert.equal(last().trades[0].sig,abc,"orphan dropped");
rejoin.writableLength=1024*1024+1;
reader.onStatus(false);
assert.equal(one.events.at(-1).live,false);
assert.equal(rejoin.destroyed,true);
state=null;
stream.reconcile();
assert.equal(one.writableEnded,true);
stream.close();assert(clean);
console.log("Shared stream, replay, fork replacement, backpressure and cleanup passed.");
