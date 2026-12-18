// Fixed read-only snapshot. This server has no signer, writable user input
// or path to the separately installed collection worker.
import {getCache} from "@vercel/functions";
import {readReport} from "../treasury/status.mjs";
import {Connection} from "@solana/web3.js";
import {loadRevenue,verifyReportedPayment} from "../treasury/revenue.mjs";
import {inspectClaims} from "../treasury/claims.mjs";
import {readBuybacks} from "../treasury/buybacks.mjs";
import {SOL} from "../src/dayPrices.js";
import {V2_GENESIS} from "../src/v2deployment.js";

const endpoint=process.env.HELIUS_RPC_URL || process.env.MAINNET_RPC_URL || process.env.RPC_URL ||
  "https://api.mainnet-beta.solana.com";
const c=new Connection(endpoint,{commitment:"finalized",disableRetryOnRateLimit:true,
  fetch:(url,init)=>fetch(url,{...init,redirect:"error",signal:AbortSignal.timeout(7500)})});
let cached,report,lastBuys,until=0,loading;
const retry=async fn=>{
  try{return await fn()}catch{
    await new Promise(done=>setTimeout(done,350));
    return fn();
  }
};
const rpc=async(method,params)=>{
  const response=await c._rpcRequest(method,params);
  if(response.error)throw Error("Read unavailable");
  return response.result;
};
const chain=async()=>{
  if(await c.getGenesisHash()!==V2_GENESIS)throw Error("Wrong network");
  return readBuybacks(c,lastBuys);
};

export function combine(r,claims,buybacks) {
  const totals=new Map();
  for(const row of claims??[])totals.set(row.mint,(totals.get(row.mint)??0n)+row.amount);
  let sum=0;
  const tokens=r.tokens.map(token=>{
    const amount=totals.get(token.mint)??0n;
    if(token.priceUsd!=null)sum+=Number(amount)/10**token.decimals*token.priceUsd;
    return {...token,claimableRaw:claims?String(amount):null};
  });
  return {...r,tokens,buybacks,claimableUsd:claims?sum:null,stale:r.stale===true};
}

// Finalized SOL receipts replayed against both destination balances. The
// second transaction also refunded 679210018 lamports on a 1 SOL receipt.
// Display history is separate from the four initial worker credits.
const history=[
  ["F3MNHzA7xLZTnRCbUs4wQebynxUoCuZZJTwjo5vue2m7","9B4bhHEJaPpV1YQNfuR7SrXN3TweugAso1t95wR8TXKH",
    "2026-12-18T09:00:45.000Z","79159757720","1978993943",
    "5eRA6hjM8W48HofGnEQySpp3UWGgYHeCHZxAsrpguTAFpvLyyEYtBqyksMARbct6Vwwr1e6r7fXWKSUcEiDXupcy"],
  ["A5yQT5pc8D9hXQkJ7pBDmzptS4PQADX1MqqGgM2PsuKQ","5QF8ShqABQuYEyA1WESXtKYKVmvAVTD1cBgQtJAUbyDq",
    "2026-12-18T17:00:04.000Z","100000000000","2500000000",
    "4XjDhGnpX6Zh8e7PswZF9YNjCWqYSDFNC6LyBfQEegg4TSogeR3Nwtvadfqv6MyC3ESn21vhkdjgoyYS2zjyfhky"],
].map(([sale,program,settledAt,acceptedRaw,share,signature])=>({
  sale,program,settledAt,acceptedRaw,signature,verified:true,mint:SOL,tokenProgram:null,decimals:9,
  treasuryRaw:share,buybackRaw:share,treasuryPaidRaw:share,buybackPaidRaw:share
}));

const terms=["sale","program","settledAt","mint","tokenProgram","decimals","acceptedRaw","treasuryRaw","buybackRaw"];
export async function withReceipts(report,read,previous=[],budgetMs=3500) {
  const receipts=new Map();
  for(const r of [...previous.flatMap(p=>p?.launches??[]),...history]) {
    if(r.verified===true && r.treasuryPaidRaw===r.treasuryRaw && r.buybackPaidRaw===r.buybackRaw &&
       /^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(r.signature))receipts.set(r.sale,r);
  }
  const launches=report.launches.map(row=>{
    const saved=receipts.get(row.sale);
    return !row.verified && saved && terms.every(k=>saved[k]===row[k]) ? saved : row;
  });
  const pending=launches.filter(r=>!r.verified).reverse();
  if(read && pending.length && budgetMs>0){
    // Keep optional receipt checks inside the dashboard request budget.
    // Rotate so a few ambiguous transactions cannot starve older receipts.
    const requests=new Map();
    const start=pending.length>4 ? Math.floor(Date.now()/60000)%pending.length : 0;
    const batch=[...pending,...pending].slice(start,start+Math.min(pending.length,4));
    let timer,closed=false;
    const limit=new Promise(resolve=>{timer=setTimeout(resolve,budgetMs);});
    const rpc=(method,params)=>{
      if(closed)throw Error("Receipt deadline");
      const id=JSON.stringify([method,params]);
      if(!requests.has(id))requests.set(id,read(method,params));
      return requests.get(id);
    };
    try{
      await Promise.race([limit,Promise.all(batch.map(async row=>{
        const confirmed=await verifyReportedPayment(row,rpc);
        if(!closed && confirmed && terms.every(k=>confirmed[k]===row[k])) launches[launches.indexOf(row)]=confirmed;
      }))]);
    }finally{closed=true;clearTimeout(timer);}
  }
  return {...report,launches,coverage:{...report.coverage,verifiedPayments:launches.filter(l=>l.verified).length}};
}

async function refresh(){
  const deadline=Date.now()+16000;
  const [r,claims,buys]=await Promise.all([
    retry(()=>loadRevenue({previous:report,forDisplay:true})),
    retry(()=>inspectClaims(c)).catch(()=>null),
    retry(chain).catch(()=>null)
  ]);
  report=r;
  if(buys)lastBuys=buys;
  const prior=await Promise.resolve().then(()=>snapshots().get(snapshotKey)).catch(()=>null);
  const result=await withReceipts(combine(r,claims,buys),rpc,[prior,cached],Math.min(3500,deadline-Date.now()));
  // This copy survives cold starts while the historical index rebuilds. It
  // never seeds the private replay cursor or the separately signed heartbeat.
  await rememberSnapshot(result).catch(()=>{});
  until=Date.now()+(buys && claims ? 60000:10000);
  return cached=result;
}

const snapshots=()=>getCache({namespace:"lean-revenue"});
const snapshotKey="dashboard-v1";
export async function rememberSnapshot(result,store=snapshots()) {
  const prior=await store.get(snapshotKey);
  if (prior && (Date.parse(prior.asOf)>Date.parse(result.asOf) ||
      (prior.asOf===result.asOf && prior.coverage.verifiedPayments>=result.coverage.verifiedPayments))) return;
  await store.set(snapshotKey,result,{name:"Revenue history",ttl:86400});
}

export function previousSnapshot(value,now=Date.now()) {
  const age=now-Date.parse(value?.asOf);
  if (!(age>=0 && age<86400000) || value.version!==1 || !Array.isArray(value.daily) ||
      !Array.isArray(value.tokens) || !Array.isArray(value.launches)) return null;
  // Never present cached amounts as the current spendable wallet balance.
  return {...value,stale:true,claimableUsd:null,
    tokens:value.tokens.map(t=>({...t,claimableRaw:null})),
    buybacks:value.buybacks ? {...value.buybacks,heldRaw:null} : null};
}

export default async function handler(req,res) {
  if(req.method!=="GET" && req.method!=="HEAD"){
    res.setHeader("Allow","GET, HEAD");
    return res.status(405).end();
  }
  if(Object.keys(req.query||{}).length)return res.status(400).end();
  const automation=await readReport().catch(()=>null);
  try{
    if(Date.now()>=until)await (loading??=refresh().finally(()=>{loading=null}));
    res.setHeader("Cache-Control",cached.stale ? "public, max-age=10, s-maxage=30" :
      "public, max-age=20, s-maxage=60, stale-while-revalidate=120");
    return res.status(200).json({...cached,automation});
  }catch{
    res.setHeader("Cache-Control","no-store");
    const local=previousSnapshot(cached);
    const shared=await Promise.resolve().then(()=>snapshots().get(snapshotKey)).then(v=>previousSnapshot(v)).catch(()=>null);
    const fallback=shared && (!local || shared.asOf>local.asOf) ? shared : local;
    if(fallback)return res.status(200).json({...await withReceipts(fallback),automation});
    return res.status(503).json({error:"Revenue snapshot unavailable."});
  }
}
