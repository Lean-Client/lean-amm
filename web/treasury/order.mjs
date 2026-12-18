// No wallet key or signing code. Only the swap instruction survives the HTTP
// response, after two decodes, a fixed pool check and balance simulation.
import { TOKEN,TOKEN_2022 } from "../src/amm.js";
import { LEAN,SOL } from "../src/dayPrices.js";
import { jupiterRoute, buildJupiter, tightenJupiterMinimum } from "../src/routes.js";
import { JUPITER,PLACEHOLDER,UNITS,readTables,packet,swapInstructions } from "../src/routePacket.js";
import { reserve, wrapped, holding, unpack, verifyRoute } from "./buybacks.mjs";

export const THRESHOLD=5000000000n, FLOOR=20000000n, SLIPPAGE_BPS=1000;
export const PRIORITY=20000;
export const BUY_FEE=5000n+(BigInt(UNITS)*BigInt(PRIORITY)+999999n)/1000000n;
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const address=x=>x.toBase58();

// balance excludes the liquidity allocation. Never authorize an unsolicited
// deposit by counting it as verified revenue. Protect the operating float
// against both balances. All remaining lamports pay for the swap and its fee.
export function spendable({verified,balance}) {
  const budget=(verified<balance?verified:balance)-FLOOR;
  return budget>0n?budget:0n;
}
export function nextBuy(funds) {
  const budget=spendable(funds);
  return budget>THRESHOLD?budget-BUY_FEE:0n;
}

// Convert the decimal price (including exponent notation) to a ratio so
// rounding never weakens the minimum by one LEAN base unit.
function ratio(x) {
  const [mantissa,exponent="0"]=String(x).split("e");
  const [whole,fraction=""]=mantissa.split(".");
  const shift=Number(exponent)-fraction.length;
  return [BigInt(whole+fraction)*10n**BigInt(Math.max(0,shift)),10n**BigInt(Math.max(0,-shift))];
}
const ceilDiv=(n,d)=>(n+d-1n)/d;
export function quotePolicy(quote,prices,amount,slot) {
  check(typeof amount==="bigint" && amount+BUY_FEE>THRESHOLD && amount<2n**64n,"size");
  check(quote.amount===amount && quote.slip===SLIPPAGE_BPS && Number.isFinite(quote.impact) &&
    quote.impact>=0 && quote.impact<=0.10 && quote.out>0n &&
    quote.min===quote.out-quote.out*BigInt(SLIPPAGE_BPS)/10000n,"impact");
  const a=prices[SOL], b=prices[LEAN];
  for(const p of [a,b])check(p && Number.isFinite(p.usdPrice) && p.usdPrice>0 &&
    Number.isSafeInteger(p.blockId) && Math.abs(slot-p.blockId)<1500,"price age");
  const [sa,sb]=ratio(a.usdPrice), [la,lb]=ratio(b.usdPrice);
  // SOL has 9 decimals and LEAN has 6. The quote, Jupiter impact and USD
  // reference each impose a floor. Bind the highest once, with zero extra slip.
  const n=amount*sa*lb, d=1000n*sb*la;
  const reference=ceilDiv(9n*n,10n*d);
  const [i,j]=ratio(quote.impact);
  const implied=ceilDiv(quote.out*9n*j,10n*(j-i));
  const minimum=[quote.min,reference,implied].reduce((x,y)=>x>y?x:y);
  check(quote.out>=minimum && quote.out*10n*d<=11n*n,"price deviation");
  return minimum;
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
    inputMint:SOL,outputMint:LEAN,amount:String(amount),slippageBps:String(SLIPPAGE_BPS),taker:address(PLACEHOLDER),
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
    {from:SOL,to:LEAN,amount,slip:SLIPPAGE_BPS},{progIn:TOKEN,progOut:TOKEN_2022,decIn:9,decOut:6},started);
  return {quote,prices};
}

export async function verifyBuy(c,tx,quote) {
  const m=tx.message;
  const ids=m.addressTableLookups.map(v=>v.accountKey);
  const tables=ids.length?readTables(ids,await c.getMultipleAccountsInfo(ids,"confirmed")):[];
  const {instructions}=unpack(m,m.resolveAddressTableLookups(tables));
  const ix=instructions.find(i=>i.programId.equals(JUPITER));
  const route=verifyRoute(ix);
  check(route.amount===quote.amount && route.out===quote.min && route.amount+BUY_FEE>THRESHOLD,"wrong amounts");
  const canonical=packet(reserve,swapInstructions(reserve,ix,PRIORITY),tables,m.recentBlockhash);
  check(Buffer.from(m.serialize()).equals(Buffer.from(canonical.message.serialize())),"unexpected instructions");
}
export async function makeBuy(c,amount,observe=()=>{}) {
  const {quote:raw,prices}=await queryQuote(amount);
  observe(raw.impact);
  const minimum=quotePolicy(raw,prices,amount,await c.getSlot("confirmed"));
  const quote=tightenJupiterMinimum(raw,minimum);
  const [native,ata]=await c.getMultipleAccountsInfo([wrapped,holding],"confirmed");
  check(!native,"existing WSOL");
  check(ata && ata.owner.equals(TOKEN_2022) && ata.data.readUInt32LE(72)===0 &&
    ata.data.readUInt32LE(129)===0,"restricted holding");
  const result=await buildJupiter(c,reserve,{...quote,best:quote},PRIORITY);
  const lifetime=await c.getLatestBlockhash("confirmed");
  result.tx.message.recentBlockhash=lifetime.blockhash;
  await verifyBuy(c,result.tx,quote);
  result.beforeSign();
  return {tx:result.tx,quote,lifetime,beforeSign:result.beforeSign};
}
