// Fixed read-only snapshot. This server has no signer, writable user input
// or path to the separately installed collection worker.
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
  return {...r,tokens,buybacks,claimableUsd:claims?sum:null,stale:false};
}

async function refresh(){
  const [r,claims,buys]=await Promise.all([
    retry(()=>loadRevenue({previous:report})),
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
  until=Date.now()+(buys && claims ? 60000:10000);
  return cached=result;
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
    res.setHeader("Cache-Control","public, max-age=20, s-maxage=60, stale-while-revalidate=120");
    return res.status(200).json({...cached,automation});
  }catch{
    res.setHeader("Cache-Control","no-store");
    if(cached && Date.now()-Date.parse(cached.asOf)<86400000)return res.status(200).json({...cached,automation,stale:true});
    return res.status(503).json({error:"Revenue snapshot unavailable."});
  }
}
