// This key only authenticates timer reports. It is unrelated to Solana.
import {createPublicKey,verify} from "node:crypto";
import {getCache} from "@vercel/functions";
const verifier=createPublicKey({key:Buffer.from("MCowBQYDK2VwAyEAOs4+4dtcNoPKp7lxRgslYyaJQpQSfpG3BDNGBzIarPc=","base64"),format:"der",type:"spki"});
const attrs=["checkedAt","nextCheckAt","action","impactPct","liquidityRaw","availableRaw"];
const actions=new Set(["bought","impact","price","cooldown","route","paused","funds","checking"]);
const cacheKey="automation-v1";
const cache=()=>getCache({namespace:"lean-revenue"});
const amount=s=>typeof s==="string" && /^(0|[1-9]\d{0,19})$/.test(s);
export function checkReport(envelope,now=Date.now(),age=300000,key=verifier){
  try{
    const s=envelope?.report;
    if(!s || Object.keys(envelope).length!==2 || Object.keys(s).length!==attrs.length ||
       !attrs.every(a=>Object.hasOwn(s,a)) || !actions.has(s.action) ||
       !amount(s.availableRaw) || !amount(s.liquidityRaw) ||
       !(s.impactPct===null || (Number.isFinite(s.impactPct) && Math.abs(s.impactPct)<=1000)) ||
       typeof envelope.signature!=="string" || envelope.signature.length!==88)return null;
    const last=Date.parse(s.checkedAt),next=Date.parse(s.nextCheckAt);
    if(new Date(last).toISOString()!==s.checkedAt || new Date(next).toISOString()!==s.nextCheckAt ||
       last>now+30000 || last<now-age || next<=last || next>last+3600000)return null;
    const signed=Buffer.from("lean-revenue/1\n"+JSON.stringify(s));
    return verify(null,signed,key,Buffer.from(envelope.signature,"base64"))?s:null;
  }catch{return null}
}

export async function readReport(store=cache()){
  return checkReport(await store.get(cacheKey),Date.now(),86400000);
}
export async function storeReport(envelope){
  const report=checkReport(envelope);
  if(!report)return 403;
  const store=cache();
  const prev=await readReport(store);
  if(prev && report.checkedAt<=prev.checkedAt)return report.checkedAt===prev.checkedAt?204:409;
  await store.set(cacheKey,envelope,{name:"Reserve automation",ttl:86400});
  return 204;
}
