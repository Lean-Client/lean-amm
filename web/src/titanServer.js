// Server only. Titan Exchange Developers Portal REST, v3 on-chain swap.
// Keep this disabled until the production key and comparison use are approved.
import { Buffer } from "node:buffer";
import { ComputeBudgetProgram } from "@solana/web3.js";
import { WSOL } from "./amm.js";
import { check, PLACEHOLDER, UNITS } from "./routePacket.js";
import { amountOf, pub, readQuote } from "./quotePacket.js";
import { decodeTitan, isTitanBridge, TITAN, TITAN_VENUES } from "./titanPacket.js";

const API = "https://portal.api.titan.exchange/api/v1/";
const pending = new Map();
let retryAt = 0;

export function isTitanConfigured() {
  return process.env.TITAN_ENABLED==="true" && Boolean(process.env.TITAN_API_KEY?.trim());
}

export function validTitanRequest(body) {
  try {
    if (!body || Object.keys(body).length!==4 || !Number.isInteger(body.slippageBps) ||
        body.slippageBps<1 || body.slippageBps>5000) return false;
    amountOf(body.amount);
    return !pub(body.inputMint).equals(pub(body.outputMint));
  } catch { return false; }
}

// Portal JSON may encode u64 as a number. Recover its original digits on
// runtimes with JSON parse source support, otherwise reject unsafe amounts.
function exact(_field,value,context) {
  if (typeof value==="number" && !Number.isSafeInteger(value) && Number.isInteger(value)) {
    check(/^[1-9]\d{0,19}$/.test(context?.source));
    return context.source;
  }
  return value;
}
function units(v) {
  check(typeof v==="string" || Number.isSafeInteger(v));
  return amountOf(String(v));
}
function normalize(raw,request,started) {
  const {inputMint,outputMint,amount,slippageBps}=request;
  check(raw.inputMint===inputMint && raw.outputMint===outputMint && units(raw.amount)===BigInt(amount) &&
    (raw.swapMode==null || raw.swapMode==="ExactIn"));
  // Request the Titan on-chain provider exclusively. RFQ and other routers
  // have different execution, expiry and signature requirements.
  const r=raw.quotes?.Titan;
  if (!r) return null;
  check(units(r.inAmount)===BigInt(amount) && r.slippageBps===slippageBps);
  const out=units(r.outAmount);
  if ((r.platformFee!=null && (typeof r.platformFee!=="object" || Object.keys(r.platformFee).length)) ||
      r.expiresAfterSlot!=null || r.transaction!=null || !r.steps?.length ||
      (r.computeUnitsSafe!=null && units(r.computeUnitsSafe)>BigInt(UNITS))) return null;
  const expiry=r.expiresAtMs==null?started+30000:Number(r.expiresAtMs);
  check(Number.isSafeInteger(expiry));
  const expiresAtMs=Math.min(expiry,started+30000);
  if (expiresAtMs<=Date.now()+1500) return null;
  check(Array.isArray(r.instructions) && r.instructions.length<=4);
  // No provider setup, fee, close, or budget instructions enter our packet.
  const instructions=r.instructions.filter(ix=>ix.p!==String(ComputeBudgetProgram.programId));
  if (instructions.length!==1 || instructions[0].p!==String(TITAN)) return null;
  const {p,a,d}=instructions[0];
  check(Array.isArray(a) && a.length<=100);
  // The Portal can omit base64 padding. Accept either canonical form,
  // then use the padded representation required by the shared decoder.
  check(typeof d==="string" && d.length<=256);
  const data=Buffer.from(d,"base64").toString("base64");
  check(d===data || d===data.replace(/=+$/,""));
  const accounts=a.map(({p,s,w})=>({pubkey:p,isSigner:s,isWritable:w}));
  const quote={inputMint,outputMint,inAmount:amount,outAmount:String(out),slippageBps,
    otherAmountThreshold:String(out-out*BigInt(slippageBps)/10000n),priceImpactPct:null,expiresAtMs,
    swapInstruction:{programId:p,accounts,data},tables:r.addressLookupTables??[]};
  // The decoded program and accounts determine the route, never the label.
  const terms={from:inputMint,to:outputMint,amount:BigInt(amount),slip:slippageBps};
  const {info:{steps}}=readQuote(quote,terms,decodeTitan);
  check(Array.isArray(r.steps) && steps.length===r.steps.length);
  // Split step estimates are rounded down independently. Their sum can
  // trail a whole-route amount by at most one unit per additional leg.
  // The actual instruction must still match both headline amounts exactly.
  const flows=new Map();
  function flow(mint,value) {
    const f=flows.get(mint)??{balance:0n,credits:0n,debits:0n};
    f.balance+=value;
    if (value>0n) f.credits++; else f.debits++;
    flows.set(mint,f);
  }
  flow(inputMint,BigInt(amount));
  flow(outputMint,-out);
  r.steps.forEach((s,i)=>{
    check(s.ammKey===steps[i].pool && s.inputMint===steps[i].inputMint && s.outputMint===steps[i].outputMint);
    flow(s.inputMint,-units(s.inAmount));
    flow(s.outputMint,units(s.outAmount));
  });
  for (const {balance,credits,debits} of flows.values()) check(balance > -credits && balance < debits);
  return quote;
}

async function portal(path,timeout) {
  const response=await fetch(API+path,{
    headers:{"x-api-key":process.env.TITAN_API_KEY.trim(),Accept:"application/json"},
    redirect:"error",cache:"no-store",signal:AbortSignal.timeout(timeout),
  });
  if (response.status!==200) {
    await response.body?.cancel();
    if (response.status===429) retryAt=Date.now()+60000;
    return {status:response.status===404?404:response.status===429?429:502};
  }
  const parts=[];
  let bytes=0;
  for await (const chunk of response.body) {
    check((bytes+=chunk.length)<=128*1024);
    parts.push(chunk);
  }
  return {status:200,data:JSON.parse(Buffer.concat(parts).toString("utf8"),exact)};
}

// Venue labels are assigned by the Portal. Resolve them against our local
// program allowlist on each cold start. Cache only labels, never prices.
let discovery;
async function venues() {
  const {status,data}=await portal("venues?includeProgramIds=true",1500);
  if (status!==200) return {status:status===429?429:502};
  const {labels,programIds}=data;
  check(Array.isArray(labels) && Array.isArray(programIds) && labels.length===programIds.length);
  const supported=labels.filter((label,i)=>TITAN_VENUES.includes(programIds[i]) &&
    typeof label==="string" && label.length<=80 && label.trim() && !/[,\x00-\x1f]/.test(label));
  check(supported.length>0 && supported.length<=64);
  return {status:200,dexes:[...new Set(supported)].join(",")};
}

async function fetchTitan(query,body) {
  const started=Date.now();
  if (!discovery || discovery.until<=started) {
    const lookup=discovery={until:started+15000};
    lookup.result=venues().then(result=>{
      if (result.status===200) lookup.until=started+3600000;
      return result;
    }).catch(()=>({status:502}));
  }
  const found=await discovery.result;
  if (found.status!==200) return found;
  const params=new URLSearchParams(query);
  params.set("dexes",found.dexes);
  let result=await portal("quote/swap?"+params,3200);
  if (result.status!==200) return {status:result.status};
  // A pool allowlist alone does not constrain the bridge mint. Ask for
  // one direct alternative before giving up on an unsupported bridge.
  const steps=result.data?.quotes?.Titan?.steps;
  if (Array.isArray(steps) && steps.some(s=>s.inputMint!==body.inputMint && !isTitanBridge(s.inputMint))) {
    const remaining=5000-(Date.now()-started);
    if (remaining<500) return {status:404};
    params.set("onlyDirectRoutes","true");
    result=await portal("quote/swap?"+params,Math.min(2400,remaining));
    if (result.status!==200) return {status:result.status};
    if (!result.data?.quotes?.Titan?.steps?.every(s=>s.inputMint===body.inputMint &&
        s.outputMint===body.outputMint)) return {status:404};
  }
  const quote=normalize(result.data,body,started);
  return quote?{status:200,quote}:{status:404};
}

export async function getTitanQuote(body) {
  if (!isTitanConfigured()) return {status:503};
  if (Date.now()<retryAt) return {status:429};
  const {inputMint,outputMint,amount,slippageBps}=body;
  // The public comparison has no wallet. The client replaces only deterministic
  // payer accounts and simulates the rebuilt packet under the connected wallet.
  const query=new URLSearchParams({inputMint,outputMint,amount,slippageBps,
    providers:"Titan",numQuotes:"1",userPublicKey:String(PLACEHOLDER),titanSwapVersion:"3",
    transactionFormat:"0",simulate:"false",addSizeConstraint:"true",sizeConstraint:"1080",
    accountsLimitTotal:"40",createOutputTokenAccount:"false",closeInputTokenAccount:"false",
    ...(outputMint===String(WSOL)?{outputWsol:"true"}:{})}).toString();
  if (pending.has(query)) return pending.get(query);
  if (pending.size>=16) return {status:429};
  const task=fetchTitan(query,body).catch(()=>({status:502})).finally(()=>pending.delete(query));
  pending.set(query,task);
  return task;
}
