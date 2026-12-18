// No wallet key or signing code. Only the swap instruction survives the HTTP
// response, after two decodes, a fixed pool check and balance simulation.
import { TOKEN,TOKEN_2022 } from "../src/amm.js";
import { LEAN,SOL } from "../src/dayPrices.js";
import { jupiterRoute, buildJupiter } from "../src/routes.js";
import { JUPITER,PLACEHOLDER,readTables,packet,swapInstructions } from "../src/routePacket.js";
import { reserve, wrapped, holding, unpack, verifyRoute } from "./buybacks.mjs";

export const MAX_BUY=100000000n, MAX_DAY=1000000000n, FLOOR=20000000n;
export const PRIORITY=20000;
export const DAY=86400000;
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const address=x=>x.toBase58();

export function nextBuy({verified,balance,trades,now}) {
  // Include rent, pending execution and a small allowance for network fees.
  const recent=trades.filter(t=>Date.parse(t.at)>now-DAY-120000);
  if (recent.some(t=>Date.parse(t.at)>now-3600000))return 0n;
  const today=recent.reduce((s,t)=>s+BigInt(t.spentRaw),0n);
  const amount=[MAX_BUY,MAX_DAY-today,balance-FLOOR-5000000n,verified-5000000n]
    .reduce((a,b)=>a<b?a:b);
  return amount<10000000n ? 0n : amount;
}

export function quotePolicy(quote,prices,amount,slot) {
  check(amount>=10000000n && amount<=MAX_BUY,"size");
  check(quote.amount===amount && quote.slip===50 && Number.isFinite(quote.impact) &&
    quote.impact<=0.03 && quote.out>0n && quote.min*10000n>=quote.out*9950n,"impact");
  const a=prices[SOL], b=prices[LEAN];
  for(const p of [a,b])check(p && Number.isFinite(p.usdPrice) && p.usdPrice>0 &&
    Number.isSafeInteger(p.blockId) && Math.abs(slot-p.blockId)<1500,"price age");
  // Also apply the 3% limit against the independent USD spot reference.
  const expected=Number(amount)/1000*a.usdPrice/b.usdPrice;
  check(Number(quote.min)>=expected*0.97 && Number(quote.out)<=expected*1.1,"price deviation");
}

async function json(url,fetcher) {
  const r=await fetcher(url,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});
  check(r.ok,"quote service");
  const parts=[];let bytes=0;
  for await (const chunk of r.body) {
    check((bytes+=chunk.length)<=131072,"oversize");
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
export async function queryQuote(amount,fetcher=fetch){
  const started=Date.now();
  const params=new URLSearchParams({
    inputMint:SOL,outputMint:LEAN,amount:String(amount),slippageBps:"50",taker:address(PLACEHOLDER),
    wrapAndUnwrapSol:"false",transactionVersion:"0",maxAccounts:"40",maxBytes:"1080",
    onlyDirectRoutes:"true",dexes:"Meteora DLMM"
  });
  const [raw,prices]=await Promise.all([
    json("https://api.jup.ag/swap/v2/build?"+params,fetcher),
    json("https://api.jup.ag/price/v3?ids="+SOL+","+LEAN,fetcher)
  ]);
  check(raw.transactionVersion===0 && !raw.tipInstruction && !raw.otherInstructions?.length &&
    raw.swapMode==="ExactIn" && raw.routePlan.length===1 && !raw.platformFee,"routing");
  const quote=jupiterRoute({...raw,tables:Object.keys(raw.addressesByLookupTableAddress??{})},
    {from:SOL,to:LEAN,amount,slip:50},{progIn:TOKEN,progOut:TOKEN_2022,decIn:9,decOut:6},started);
  return {quote,prices};
}

export async function verifyBuy(c,tx,quote) {
  const m=tx.message;
  const ids=m.addressTableLookups.map(v=>v.accountKey);
  const tables=ids.length?readTables(ids,await c.getMultipleAccountsInfo(ids,"confirmed")):[];
  const {instructions}=unpack(m,m.resolveAddressTableLookups(tables));
  const ix=instructions.find(i=>i.programId.equals(JUPITER));
  const route=verifyRoute(ix);
  check(route.amount===quote.amount && route.out===quote.min && route.amount<=MAX_BUY,"wrong amounts");
  const canonical=packet(reserve,swapInstructions(reserve,ix,PRIORITY),tables,m.recentBlockhash);
  check(Buffer.from(m.serialize()).equals(Buffer.from(canonical.message.serialize())),"unexpected instructions");
}
export async function makeBuy(c,amount,observe=()=>{}) {
  const {quote,prices}=await queryQuote(amount);
  observe(quote.impact);
  quotePolicy(quote,prices,amount,await c.getSlot("confirmed"));
  const [native,ata]=await c.getMultipleAccountsInfo([wrapped,holding],"confirmed");
  check(!native,"existing WSOL");
  if(ata) check(ata.owner.equals(TOKEN_2022) && ata.data.readUInt32LE(72)===0 &&
    ata.data.readUInt32LE(129)===0,"restricted holding");
  const result=await buildJupiter(c,reserve,{...quote,best:quote},PRIORITY);
  const lifetime=await c.getLatestBlockhash("confirmed");
  result.tx.message.recentBlockhash=lifetime.blockhash;
  await verifyBuy(c,result.tx,quote);
  result.beforeSign();
  return {tx:result.tx,quote,lifetime,beforeSign:result.beforeSign};
}
