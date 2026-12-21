// Synthetic Titan Exchange Portal HTTP responses. No upstream requests, keys or wallet.
import assert from "node:assert/strict";
import { ComputeBudgetProgram } from "@solana/web3.js";
import { address } from "./accounts.mjs";
import { TOKEN, WSOL } from "../src/amm.js";
import { PLACEHOLDER } from "../src/routePacket.js";
import { rankRoute } from "../src/routeRank.js";
import { createRouter, titanRoute } from "../src/routes.js";
import { titanFixture } from "./titanFixture.mjs";
import handler from "../api/titan.js";

const from=String(WSOL), to=String(address(26));
const terms={from,to,amount:100000000n,out:123456789n,slip:50};
const pair={decIn:9,decOut:6,progIn:TOKEN,progOut:TOKEN};
const body={inputMint:from,outputMint:to,amount:String(terms.amount),slippageBps:terms.slip};
const sample=titanFixture(terms);
function portal(offer=sample) {
  const {swapInstruction:{programId,accounts,data},inAmount,outAmount}=offer;
  return {inputMint:from,outputMint:to,amount:Number(inAmount),metadata:{ExpectedWinner:"Titan"},
    quotes:{Titan:{inAmount:Number(inAmount),outAmount,slippageBps:50,referenceId:"fixture",
      instructions:[{p:String(ComputeBudgetProgram.programId),a:[],d:""},
        {p:programId,a:accounts.map(({pubkey,isSigner,isWritable})=>({p:pubkey,s:isSigner,w:isWritable})),d:data}],
      steps:[{label:"Untrusted label",ammKey:accounts[17].pubkey,inputMint:from,outputMint:to,
        inAmount,outAmount,allocPpb:1000000000}],
      expiresAtMs:offer.expiresAtMs,platformFee:{},addressLookupTables:[],computeUnitsSafe:150000}}};
}
const original=globalThis.fetch;
const saved={TITAN_API_KEY:process.env.TITAN_API_KEY,TITAN_ENABLED:process.env.TITAN_ENABLED};
let counter=0, current;
const post=(edits={})=>handler({body,method:"POST",headers:{"content-type":"application/json"},
  socket:{remoteAddress:"mock-"+counter++},...edits},{
  setHeader(k,v) { assert.equal(k,"Cache-Control"); assert.equal(v,"no-store"); },
  status(code) { return {json:result=>[code,result]}; },
});
try {
  delete process.env.TITAN_API_KEY;
  delete process.env.TITAN_ENABLED;
  globalThis.fetch=async()=>{ throw Error("unexpected request"); };
  assert.deepEqual(await post(),[200,{enabled:false}]);
  process.env.TITAN_API_KEY="offline-example";
  assert.deepEqual(await post(),[200,{enabled:false}]);
  process.env.TITAN_ENABLED="true";
  for (const edit of [{inputMint:"invalid"},{outputMint:from},{inputMint:"1".repeat(33)},
    {amount:"18446744073709551616"},{amount:"-1"},{amount:1},{amount:"01"},{amount:"0"},
    {slippageBps:0},{slippageBps:5001},{slippageBps:1.2},{userPublicKey:from},{feeBps:1},{url:to}]) {
    assert.equal((await post({body:{...body,...edit}}))[0],400);
  }
  assert.equal((await post({method:"GET"}))[0],405);
  assert.equal((await post({headers:{"content-type":"application/json","sec-fetch-site":"cross-site"}}))[0],403);
  assert.equal((await post({query:{endpoint:"anything"}}))[0],400);
  assert.equal((await post({headers:{"content-type":"text/plain"}}))[0],415);
  let calls=0,discovery=0;
  globalThis.fetch=async(url,options)=>{
    const {origin,pathname,searchParams:s}=new URL(url);
    assert.equal(origin,"https://portal.api.titan.exchange");
    if (pathname==="/api/v1/venues") {
      discovery++;
      assert.equal(s.get("includeProgramIds"),"true");
      return Response.json({labels:["Unknown","Raydium","Raydium","Bogus,venue"],
        programIds:[to,...Array(3).fill(sample.swapInstruction.accounts[24].pubkey)]});
    }
    calls++;
    assert.equal(pathname,"/api/v1/quote/swap");
    assert.equal(s.get("dexes"),"Raydium");
    assert(!url.includes("offline-example"));
    assert.equal(options.headers["x-api-key"],"offline-example");
    assert.equal(options.headers.Accept,"application/json");
    assert.equal(options.redirect,"error");
    assert.equal(options.cache,"no-store");
    assert(options.signal);
    for (const [k,v] of Object.entries({...body,userPublicKey:String(PLACEHOLDER),providers:"Titan",
      titanSwapVersion:3,transactionFormat:0,simulate:false,createOutputTokenAccount:false,closeInputTokenAccount:false})) {
      assert.equal(s.get(k),String(v));
    }
    assert(!s.has("payer") && !s.has("feeAccount"));
    return new Response(current);
  };
  current=JSON.stringify(portal());
  const [one,two]=await Promise.all([post(),post()]);
  assert.deepEqual(one,[200,sample]);
  assert.deepEqual(one,two);
  assert.equal(calls,1);
  assert.equal(discovery,1);
  const parsed=titanRoute(one[1],terms,pair,Date.now());
  assert.equal(parsed.label,"Raydium");
  assert.equal(parsed.impact,null);
  assert.equal(parsed.out,terms.out);
  assert.equal(parsed.min,122839506n);
  const large={...terms,out:9007199254740993n};
  const str=JSON.stringify(portal(titanFixture(large)));
  current=str.replaceAll('"9007199254740993"',"9007199254740993");
  const [status,raw]=await post();
  assert.equal(status,200);
  assert.equal(raw.outAmount,String(large.out));
  // Real Portal split estimates can differ by one atomic unit from the
  // full amount when two legs are floored. Portal base64 may be unpadded.
  const split=portal(), r=split.quotes.Titan, ix=r.instructions[1];
  const bytes=Buffer.from(ix.d,"base64");
  const data=Buffer.concat([bytes,bytes.subarray(28)]);
  data[24]=2;
  data.writeUInt32LE(450000001,31);
  ix.d=data.toString("base64").replace(/=+$/,"");
  ix.a.push(...structuredClone(ix.a.slice(16)));
  ix.a[26].p=String(address(60));
  const [step]=r.steps;
  r.steps=[{...step,inAmount:"45000000",outAmount:"55555555",allocPpb:450000001},
    {...step,ammKey:ix.a[26].p,inAmount:"54999999",outAmount:"67901233",allocPpb:549999999}];
  current=JSON.stringify(split);
  const [splitCode,splitQuote]=await post();
  assert.equal(splitCode,200);
  assert.equal(splitQuote.swapInstruction.data,data.toString("base64"));
  r.steps[1].outAmount="67901232";
  current=JSON.stringify(split);
  assert.equal((await post())[0],502);
  const beforeRetry=globalThis.fetch, retry=[];
  globalThis.fetch=async url=>{
    retry.push(new URL(url).searchParams.get("onlyDirectRoutes"));
    const answer=portal();
    if (retry.length===1) answer.quotes.Titan.steps[0].inputMint=String(address(62));
    return Response.json(answer);
  };
  assert.deepEqual(await post(),[200,sample]);
  assert.deepEqual(retry,[null,"true"]);
  globalThis.fetch=beforeRetry;
  for (const mutate of [
    q=>q.inputMint=to,q=>q.amount++,q=>q.swapMode="ExactOut",q=>q.quotes={},
    q=>q.quotes.Titan.platformFee={feeBps:1},q=>q.quotes.Titan.expiresAtMs=Date.now(),
    q=>q.quotes.Titan.expiresAfterSlot=123,q=>q.quotes.Titan.steps=[],
    q=>q.quotes.Titan.steps[0].ammKey=from,q=>q.quotes.Titan.steps[0].inAmount="10",
    q=>q.quotes.Titan.steps[0].outputMint=from,q=>q.quotes.Titan.inAmount++,
    q=>q.quotes.Titan.outAmount="1",q=>q.quotes.Titan.slippageBps++,
    q=>q.quotes.Titan.instructions.push({p:to}),q=>q.quotes.Titan.instructions[1].a[0].p=to,
    q=>q.quotes.Titan.transaction="unexpected",q=>q.quotes.Titan.computeUnitsSafe=1000000,
    q=>q.quotes.Titan.addressLookupTables=[from,from],q=>q.quotes.Titan.instructions[1].d+="="
  ]) {
    const q=portal();mutate(q);current=JSON.stringify(q);
    const [code,error]=await post();
    assert([404,502].includes(code),String(mutate));
    assert.deepEqual(Object.keys(error),["error"]);
  }
  current="x".repeat(131073);
  assert.equal((await post())[0],502);
  const same={socket:{remoteAddress:"single-host"}};
  globalThis.fetch=async()=>new Response("",{status:404});
  for (let i=0;i<30;i++) assert.equal((await post(same))[0],404);
  assert.equal((await post(same))[0],429);
  globalThis.fetch=async()=>{ throw Error("upstream detail"); };
  assert.deepEqual(await post(),[502,{error:"Quote unavailable"}]);
  globalThis.fetch=async()=>new Response("upstream detail",{status:429});
  assert.deepEqual(await post(),[429,{error:"Quote unavailable"}]);
  globalThis.fetch=async()=>{ throw Error("must cool down"); };
  assert.equal((await post())[0],429);

  const entries=[["titan",1,1],["jupiter",1,1],["lean",1,1],["titan",1,2],["jupiter",2,1]]
    .map(([venue,a,m])=>({venue,amount_out:String(9007199254740995n+BigInt(a)),minimum_out:String(m)}));
  assert.deepEqual(entries.sort(rankRoute).map(e=>e.venue),["jupiter","titan","lean","jupiter","titan"]);
  // A late, very good Titan quote for the old amount must not replace a new one.
  const router=createRouter(()=>{});
  const mint=decimals=>{
    const data=Buffer.alloc(82); data[44]=decimals; data[45]=1;
    return {data,owner:TOKEN,executable:false};
  };
  const connection={getMultipleAccountsInfo:async()=>[mint(9),mint(6)]};
  const read=n=>router.read({...terms,amount:n,connection,enabled:true});
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  let unblock,signal;
  globalThis.fetch=async(url,options)=>{
    if (url==="/api/jupiter") return new Response("",{status:404});
    if (JSON.parse(options.body).amount==="1") return Response.json(titanFixture({...terms,amount:1n}));
    signal=options.signal;
    return new Promise(resolve=>{unblock=()=>resolve(Response.json(titanFixture(large)));});
  };
  read(terms.amount);await delay(5);read(terms.amount);await delay(450);
  read(1n);assert(signal.aborted);await delay(450);
  assert.equal(read(1n).titan.out,terms.out);
  unblock();await delay(10);
  assert.equal(read(1n).titan.amount,1n);
  assert.equal(read(1n).titan.out,terms.out);
  router.reset();
  let finish;
  const stalled={getMultipleAccountsInfo:()=>new Promise(resolve=>{finish=resolve;})};
  const request=()=>router.read({...terms,connection:stalled,enabled:true});
  assert.equal(request().status,"loading");
  await delay(3600);
  assert.equal(request().status,"unavailable");
  finish([mint(9),mint(6)]);
  await delay(5);
  assert.equal(request().status,"unavailable");
  router.reset();
} finally {
  globalThis.fetch=original;
  for (const name of ["TITAN_API_KEY","TITAN_ENABLED"]) {
    if (saved[name]===undefined) delete process.env[name]; else process.env[name]=saved[name];
  }
}
console.log("Titan HTTP contract, failover, quote isolation, atomic-unit ranking and stale response tests passed.");
