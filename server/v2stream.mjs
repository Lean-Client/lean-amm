// One confirmed log subscription per API process. Visitors can only read
// decoded trades for a known pool. No query parameter can trigger an RPC.
import { V2_PROGRAM, V2_BUILD_SHA256 } from "./v2deployment.mjs";
import { isAddress, positive, textAmounts } from "./v2state.mjs";
import { swaps } from "./v2history.mjs";
import { watchV2 } from "./v2watch.mjs";

const DEPLOYED = 480486410, MAX_ROWS = 1024;
const seconds = () => Math.floor(Date.now()/1000);
const delay = ms => new Promise(done => setTimeout(done,ms));
const wire = x => ({ pool:x.pool, sig:x.sig, slot:x.slot, instruction:x.instruction, t:x.t,
  side:x.side, in:x.in, out:x.out, mi:x.mintIn, mo:x.mintOut, vi:x.vi, vo:x.vo,
  auth:x.auth, decIn:x.decIn, decOut:x.decOut });
const encode = event => "data: "+textAmounts(event)+"\n\n";

export function createMarketStream({index,upstream,upstreamUrl,watch=watchV2,now=seconds,sleep=delay}) {
  const groups=new Map(), pending=new Map(), seen=new Set(), queue=[];
  let finalized=[], from=0, slot=0, through=0, online=false, gapSlot=0;
  let stopped=false, running=false;
  const current=()=>{
    const snapshot=index.snapshot();
    return snapshot?.pin.deployedSlot===DEPLOYED ? snapshot : null;
  };
  // Do not buffer an unbounded stream for slow readers. The next connection
  // starts with a complete replacement of the retained window.
  function write(res,body) {
    if(res.destroyed || res.writableEnded)return;
    try {
      if(res.writableLength>1024*1024)res.destroy();
      else res.write(body);
    } catch { res.destroy(); }
  }
  function publish(pool,event) {
    const clients=groups.get(pool);
    if(!clients)return;
    const body=encode(event);
    for(const res of clients)write(res,body);
  }
  function status() {
    return {live:online && !gapSlot && through>=now()-125, at:now(), slot};
  }
  function snapshot(pool) {
    const rows=finalized.filter(t=>t.pool===pool);
    const provisional=[...pending.values()].flat().filter(t=>t.pool===pool);
    const all=[...provisional,...rows].sort((a,b)=>b.slot-a.slot);
    const clipped=all.length>MAX_ROWS;
    return {type:"snapshot",program:V2_PROGRAM,sha256:V2_BUILD_SHA256,deployedSlot:DEPLOYED,
      pool,...status(),through,from:Math.max(from,clipped?all[MAX_ROWS-1].t+1:0),
      trades:all.slice(0,MAX_ROWS)};
  }
  function notify() {
    const state=current();
    for(const [pool,clients] of groups){
      if(!state?.pools.has(pool) || !slot || through<now()-180){
        for(const res of clients)res.end();
      } else publish(pool,{type:"status",pool,...status()});
    }
  }
  function reconcile() {
    const state=current(), history=state?.history, next=state?.pin.slot;
    if(!state){
      finalized=[];pending.clear();through=slot=from=0;notify();return;
    }
    if(!history || next<=slot || !positive(history.coverage.indexedFrom)){
      if(next>slot)gapSlot=Math.max(gapSlot,next);
      notify();return;
    }
    const start=Math.max(history.genesis ? 0 : history.coverage.indexedFrom,
      ...history.gaps.map(t=>t+1));
    // Replace the entire overlap with finalized data. A dropped fork,
    // a repeated signature or multiple fills in one transaction count once.
    const newest=history.trades.slice().reverse().map(wire);
    const continuous=slot>0 && start<=through;
    const overlap=new Set(newest.map(x=>x.sig));
    const older=continuous ? finalized.filter(x=>x.t<history.coverage.indexedFrom &&
      x.t>=now()-86400 && !overlap.has(x.sig)) : [];
    from=continuous ? Math.max(Math.min(start,from),...history.gaps.map(t=>t+1)) : start;
    finalized=[...newest,...older];
    if(finalized.length>8192){
      from=Math.max(from,finalized[8191].t+1);
      finalized.length=8192;
    }
    slot=next;
    through=history.coverage.indexedThrough;
    for(const [sig,rows] of pending)if(rows[0].slot<=slot)pending.delete(sig);
    if(gapSlot<=slot)gapSlot=0;
    for(const [pool,clients] of groups){
      if(state.pools.has(pool) && through>=now()-180)publish(pool,snapshot(pool));
      else for(const res of clients)res.end();
    }
  }
  function attach(url,res,admit) {
    const pool=url.searchParams.get("pool");
    if(url.searchParams.size!==1 || !isAddress(pool))return 400;
    const state=current();
    if(!state || !slot || through<now()-180)return 503;
    if(!state.pools.has(pool))return 404;
    if(!admit())return 429;
    const clients=groups.get(pool) || new Set();
    groups.set(pool,clients);clients.add(res);
    res.once("close",()=>{
      clients.delete(res);
      if(!clients.size)groups.delete(pool);
    });
    res.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8",
      "Cache-Control":"no-cache, no-store, no-transform","X-Accel-Buffering":"no",
      "X-Content-Type-Options":"nosniff"});
    write(res,encode(snapshot(pool)));
    return 200;
  }
  async function read({signature,slot:observed}) {
    for(let attempt=0;attempt<3;attempt++){
      if(attempt)await sleep(attempt*450);
      if(stopped || observed<=slot || !current())return;
      const result=await upstream("getTransaction",[signature,
        {encoding:"json",commitment:"confirmed",maxSupportedTransactionVersion:1}],1,1<<20);
      if(result.status!==200)break;
      const packet=JSON.parse(result.body.toString());
      if(!packet.result && !packet.error)continue;
      const state=current(), tx=packet.result;
      if(stopped || observed<=slot || !state)return;
      if(packet.id!==1 || packet.error || tx?.slot!==observed || tx.blockTime<now()-180 || tx.blockTime>now()+30)break;
      const rows=swaps(tx,state.pools,signature).reverse().map(wire);
      if(!rows.length || pending.has(signature))return;
      if(pending.size>=256 || rows.length>64)break;
      pending.set(signature,rows);
      for(const pool of new Set(rows.map(t=>t.pool)))
        publish(pool,{type:"trade",pool,...status(),trades:rows.filter(t=>t.pool===pool)});
      return;
    }
    throw Error("Missing execution");
  }
  // New log bursts share a bounded queue and at most five lookups/sec.
  // On overflow or missing evidence, rely on the finalized reconciliation.
  async function drain(){
    running=true;
    while(queue.length&&!stopped){
      const batch=queue.splice(0,3);
      await Promise.all([sleep(600),...batch.map(async item=>{
        try{await read(item);}
        catch {if(item.slot>slot){gapSlot=Math.max(gapSlot,item.slot);notify();}}
      })]);
    }
    running=false;
  }
  const stop=watch({upstreamUrl,onStatus(value){
    if(online&&!value)gapSlot=Math.max(gapSlot,slot+1);
    online=value;notify();
  },onLog(item){
    if(stopped || !slot || item.slot<=slot || seen.has(item.signature) || !current())return;
    if(queue.length>=96){gapSlot=Math.max(gapSlot,item.slot);return;}
    seen.add(item.signature);
    if(seen.size>512)seen.delete(seen.values().next().value);
    queue.push(item);
    if(!running)void drain();
  }});
  const heartbeat=setInterval(notify,12000);
  heartbeat.unref();
  return {attach,reconcile,close(){
    stopped=true;stop();clearInterval(heartbeat);
    for(const clients of groups.values())for(const res of clients)res.end();
  }};
}
