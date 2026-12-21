import {test} from "node:test";
import assert from "node:assert/strict";
import {observePrograms,observeSales,observeWallet,eventURL,watchList,follows} from "../src/updateEvents.js";

const id="11111111111111111111111111111111",other="So11111111111111111111111111111111111111112";
const now=Date.parse("2026-12-21T10:00:00Z"),hour=3600000;
const sale={presale:id,mint:other,phase:"notice",opens:new Date(now+2*hour).toISOString(),closes:new Date(now+30*hour).toISOString()};
const feed=(over={})=>({cluster:"mainnet-beta",presales:[{...sale,...over}]});
const kinds=r=>r.events.map(e=>e.kind);

test("new scheduled, one-hour reminder, open and cached older responses",()=>{
  const a=observeSales(feed(),null,now);
  assert.deepEqual(kinds(a),["upcoming"]);
  assert.deepEqual(kinds(observeSales(feed(),a.state,now+1)),[]);
  const b=observeSales(feed(),a.state,now+hour);
  assert.deepEqual(kinds(b),["soon"]);
  const c=observeSales(feed({phase:"open"}),b.state,now+2*hour);
  assert.deepEqual(kinds(c),["open"]);
  assert.equal(observeSales(feed(),c.state,now+2*hour).state[id],"open");
  assert.deepEqual(kinds(observeSales(feed({phase:"open"}),null,now+2*hour)),[]);
  assert.deepEqual(kinds(observeSales(feed({phase:"open"}),{},now+2*hour)),["open"]);
  assert.deepEqual(kinds(observeSales(feed(),null,now,new Set())),[]);
  assert.deepEqual(kinds(observeSales(feed({phase:"filled"}),{},now+2*hour)),[]);
  assert.deepEqual(kinds(observeSales(feed(),{},now+31*hour)),[]);
  assert.throws(()=>observeSales({...feed(),cluster:"devnet"},{},now));
  assert.throws(()=>observeSales(feed({presale:"//spoof"}),null,now));
});

const program={address:id,cluster:"mainnet-beta",free_count:0,counts:{model:1,source:1,bytecode:0},
  facts:{loader:"upgradeable",read_slot:100,code_sha256:"a".repeat(64),frozen:"upgradeable",authority:other,last_deploy_slot:90}};
const watch=new Map([[id,null]]);
const sample=(p,state)=>observePrograms({programs:[p]},state,watch);
test("program alert compares finalized observations and proof levels separately",()=>{
  const a=sample(program);
  assert.deepEqual(kinds(a),[]);
  const changed={...program,free_count:1,facts:{...program.facts,read_slot:101,code_sha256:"b".repeat(64),frozen:"frozen",authority:null}};
  const b=sample(changed,a.state);
  assert.deepEqual(kinds(b),["code","authority","proof"]);
  assert.deepEqual(kinds(sample(changed,b.state)),[]);
  assert.equal(sample(program,b.state).partial,true);
  assert.deepEqual(kinds(sample(program,b.state)),[]);
  assert.deepEqual(kinds(sample({...program,counts:{model:0,source:2,bytecode:0}},a.state)),["coverage"]);
  assert.deepEqual(kinds(sample({...program,cluster:"devnet"},b.state)),[]);
});
test("legacy and native programs still get proof changes without deploy slots",()=>{
  for(const [loader,code_sha256,frozen] of [["native",null,"unknown"],["v2","c".repeat(64),"frozen"]]){
    const row={...program,facts:{loader,code_sha256,frozen,read_slot:100,authority:null,last_deploy_slot:null}};
    const a=sample(row);
    assert.equal(a.partial,false);
    assert.deepEqual(kinds(sample({...row,free_count:2},a.state)),["proof"]);
  }
});
test("proof watches and launch follows are scoped to existing mainnet storage",()=>{
  const map=new Map([["lean.directory.watch.v1."+id,JSON.stringify({alerts:true,base:{address:id,proofs:"0,1,1,0,0,0,0"}})],
    ["launch.follow.v1.mainnet-beta",JSON.stringify([other,"invalid"])],["launch.follow.v1.devnet",JSON.stringify([id])]]);
  const storage={length:map.size,key:i=>[...map.keys()][i],getItem:k=>map.get(k)};
  const w=watchList(storage);
  assert.equal(w.size,1);
  assert.deepEqual(kinds(observePrograms({programs:[{...program,free_count:1}]},null,w)),["proof"]);
  assert.deepEqual([...follows(storage)],[other]);
});
test("claims and refunds aggregate by sale, clear after collection, preserve incomplete baselines",()=>{
  const r={sale:id,receipt:other,phase:"claim",tokens:12n,back:0n};
  const a=observeWallet({rows:[r,r,{...r,back:3n}]});
  assert.deepEqual(kinds(a),["both"]);
  assert.equal(eventURL(a.events[0]),"/presales/"+id+"?collect=1");
  assert.deepEqual(kinds(observeWallet({rows:[r,{...r,back:1n}]},a.state)),[]);
  assert.deepEqual(observeWallet({incomplete:true,rows:[]},a.state).state,a.state);
  assert.deepEqual(observeWallet({rows:[]},a.state).state,{});
  assert.deepEqual(kinds(observeWallet({rows:[{...r,quoteFrozen:true}]})),[]);
  assert.deepEqual(kinds(observeWallet({rows:[{...r,quoteFrozen:true,tokenOnlyClaim:true}]})),["claim"]);
  for(const phase of ["refund","cancelled"])assert.deepEqual(kinds(observeWallet({rows:[{...r,phase,back:1n}]})),["refund"]);
  assert.deepEqual(kinds(observeWallet({rows:[{...r,receipt:null}]})),[]);
  assert.equal(eventURL({kind:"claim",id:"javascript:alert(1)"}),null);
  assert.equal(eventURL({kind:"<img>",id}),null);
});
