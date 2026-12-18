// Fixed read-only snapshot. This server has no signer, writable user input
// or path to the separately installed collection worker.
import {getCache} from "@vercel/functions";
import {readReport} from "../treasury/status.mjs";
import {Connection} from "@solana/web3.js";
import {loadRevenue,verifyLaunchPayments} from "../treasury/revenue.mjs";
import {inspectClaims} from "../treasury/claims.mjs";
import {readBuybacks} from "../treasury/buybacks.mjs";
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

async function refresh(){
  const [r,claims,buys]=await Promise.all([
    retry(()=>loadRevenue({previous:report,forDisplay:true})),
    retry(()=>inspectClaims(c)).catch(()=>null),
    retry(chain).catch(()=>null)
  ]);
  report=r;
  if(buys)lastBuys=buys;
  const missing=r.launches.filter(l=>!l.verified && !l.signature).slice(-4);
  let verified=[];
  if(missing.length)verified=await verifyLaunchPayments({launches:missing,rpc}).catch(()=>[]);
  const receipts=new Map(verified.map(v=>[v.sale,v]));
  const result=combine(r,claims,buys);
  result.launches=r.launches.map(l=>receipts.get(l.sale)??l);
  result.coverage={...r.coverage,verifiedPayments:result.launches.filter(l=>l.verified).length};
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
  if (prior && Date.parse(prior.asOf)>=Date.parse(result.asOf)) return;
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
    if(fallback)return res.status(200).json({...fallback,automation});
    return res.status(503).json({error:"Revenue snapshot unavailable."});
  }
}
