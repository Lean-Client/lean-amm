// Indicative USD display only. Only the public raise mint is sent for a
// custom quote. No wallet addresses or sale terms go to the price service.
import { SOL, TRUSTED } from "./dayPrices.js";
import { isAddress, short } from "./tokens.js";
import { spl, extended, native2022 } from "./presaleWire.js";

const mintByName=Object.fromEntries(Object.entries(TRUSTED).map(([mint,name])=>[name,mint]));
const decimals={SOL:9,USDC:6,USDT:6,lSOL:9};
const positive=n=>Number.isFinite(n)&&n>0;
const compact=new Intl.NumberFormat("en-US",{notation:"compact",maximumSignificantDigits:3});
const precise=new Intl.NumberFormat("en-US",{maximumSignificantDigits:6});
const format=(n,prefix="$")=>prefix+(n>=1e-12&&n<1e15?compact.format(n):n.toExponential(2));
const timestamp=observed=>new Date(observed).toISOString().slice(11,16)+" UTC";

let snapshot, pending, retryAt=0;
const listeners=new Set();
const raises=new Map();
const waiting=[];
let active=0;

export const quoteLabel=mint=>!mint?"SOL":Object.hasOwn(TRUSTED,String(mint))?TRUSTED[String(mint)]:short(mint);
export function quoteAmount(value){
  const n=Number(value);
  return n>0&&n<1e-12?String(Number(n.toPrecision(6))):precise.format(value);
}

// Ignore third-party names and symbols. Reject a feed that labels an
// unfamiliar mint as SOL/USDC or reports an impossible decimal count.
export function launchQuote({currency,quote_mint:mint,quote_decimals:dec,quote_token_program:program,mint:sold,extended_quote:extendedQuote}) {
  if(extendedQuote===true&&(currency!=="SPL"||program!==String(extended)))return null;
  if(program!=null&&program!==String(spl)&&!(currency==="SPL"&&program===String(extended)))return null;
  if(currency==="SOL"||currency==="USDC"){
    if((mint!=null&&mint!==mintByName[currency])||(dec!=null&&dec!==decimals[currency]))return null;
    return {label:currency,mint:mintByName[currency],dec:decimals[currency]};
  }
  if(currency!=="SPL"||typeof mint!=="string"||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)||!isAddress(mint)||
      [SOL,String(native2022),sold,"11111111111111111111111111111111"].includes(mint)||
      !Number.isInteger(dec)||dec<0||dec>255)return null;
  // The SDK may use the token-only release for mainnet USDC. MCP tags
  // that program family as SPL even when the mint is canonical USDC.
  if(mint===mintByName.USDC&&program!==String(spl))return null;
  const label=quoteLabel(mint);
  if(Object.hasOwn(decimals,label)&&dec!==decimals[label])return null;
  return {mint,dec,label};
}

// Share in-flight jobs across Discover and the homepage. Expire each price
// separately so a fresh SOL price cannot keep a stale custom quote alive.
async function fetchRaise(mint,entry){
  while(active>=3)await new Promise(resolve=>waiting.push(resolve));
  active++;
  try{
    const response=await fetch("/api/market?feed=raise&mint="+mint,{
      credentials:"omit",redirect:"error",signal:AbortSignal.timeout(6500)
    });
    const data=response.ok?await response.json():null;
    if(Number.isSafeInteger(data?.observed)&&data.observed<=Date.now()+30000&&
      (!entry.data||entry.data.observed<=data.observed))entry.data=data;
  }catch{
    // Keep showing the amount in raise units if a quote is unavailable.
  }finally{
    active--;
    waiting.shift()?.();
    entry.retry=Date.now()+60000;
    entry.read=null;
    const listeners=[...entry.listeners];
    entry.listeners.clear();
    for(const refresh of listeners)refresh();
  }
}

export function warmRaisePrices(sales,refresh){
  const mints=new Set();
  for(const sale of sales){
    if(sale.currency!=="SPL")continue;
    const mint=launchQuote(sale)?.mint;
    if(mint)mints.add(mint);
    if(mints.size===24)break;
  }
  const jobs=[];
  for(const mint of mints){
    let entry=raises.get(mint);
    if(!entry){
      if(raises.size>=128)raises.delete(raises.keys().next().value);
      entry={retry:0,listeners:new Set()};
      raises.set(mint,entry);
    }
    if(!entry.read&&Date.now()>=entry.retry)entry.read=fetchRaise(mint,entry);
    if(entry.read){entry.listeners.add(refresh);jobs.push(entry.read);}
  }
  return Promise.all(jobs);
}

// Shared between homepage, Discover and the native launch preview. The page
// renders without waiting. A feed failure cannot block the quote-denominated UI.
export function warmLaunchPrices(onUpdate) {
  if (!pending && Date.now()>=retryAt) {
    retryAt=Date.now()+55000;
    pending=fetch("/api/market?feed=prices",{
      credentials:"omit",redirect:"error",signal:AbortSignal.timeout(6500)
    }).then(r=>r.ok?r.json():null).then(data=>{
      if (Number.isSafeInteger(data?.observed) && (!snapshot || data.observed>=snapshot.observed) &&
          data.observed<=Date.now()+30000) snapshot=data;
    }).catch(()=>{}).finally(()=>{
      pending=null;
      const list=[...listeners];
      listeners.clear();
      for (const refresh of list) refresh();
    });
  }
  if (pending) listeners.add(onUpdate);
}

export function usdRate(mint,dec,stakeRate=null,data=snapshot,now=Date.now()) {
  if (!Number.isSafeInteger(data?.observed) || data.observed<now-180000 || data.observed>now+30000 ||
      !Object.hasOwn(TRUSTED,mint) || !Object.hasOwn(decimals,TRUSTED[mint]) || decimals[TRUSTED[mint]]!==dec) return null;
  let usd,via="Jupiter";
  if (mint===mintByName.lSOL && positive(stakeRate)) {
    const ref=data.quotes?.[SOL];
    if (ref?.decimals!==9 || !positive(ref.usd)) return null;
    usd=ref.usd*stakeRate;
    via="Jupiter SOL price × stake pool rate";
  } else {
    const q=data.quotes?.[mint];
    if (q?.decimals!==dec) return null;
    usd=q.usd;
  }
  return positive(usd)?{usd,asOf:timestamp(data.observed),via}:null;
}

const quantity=value=>typeof value==="string" && /^\d{1,22}(?:\.\d{1,255})?$/.test(value) && positive(Number(value));

// Restrict feed additions to public labels and amounts only. Never pass
// program IDs, authorities or instructions to the receipt builder.
export function launchTerms(s) {
  const wallet=quantity(s.wallet_cap) ? s.wallet_cap : null;
  const bps=Number.isInteger(s.wallet_cap_bps)&&s.wallet_cap_bps>0&&s.wallet_cap_bps<=10000?s.wallet_cap_bps:0;
  const rate=Number.isInteger(s.trade_fee_ppb)&&s.trade_fee_ppb>=500000&&s.trade_fee_ppb<=890000000?s.trade_fee_ppb:0;
  const features=[];
  if(s.venue==="pump_fun")features.push("Pump.fun · mint at settlement");
  if(s.currency==="SPL"&&s.quote_token_program===String(extended)){
    features.push("Token-2022 raise");
    if(s.extended_quote===true){
      const controls=s.quote_controls, fee=controls?.transfer_fee;
      const valid=x=>Number.isInteger(x)&&x>=0&&x<=10000;
      const current=fee?.current?.basis_points, next=fee?.next?.basis_points;
      if(valid(current))features.push(current/100+"% raise transfer fee"+(valid(next)?" · "+next/100+"% scheduled":""));
      else if(fee)features.push("Review raise transfer fee");
      if(fee?.update_authority)features.push("Fee can change");
      if(controls?.transfer_hook)features.push(controls.hook_authority?"Updatable transfer hook":"Transfer hook");
      else if(controls?.hook_authority)features.push("Hook can be enabled");
      if(controls?.freeze_authority)features.push("Issuer can freeze");
      if(controls?.mint_authority)features.push("Issuer can mint");
      if(!controls)features.push("Review raise token controls");
    }
  }
  if(s.opens_immediately===true&&["open","filled"].includes(s.phase))features.push("Opened at announcement");
  if(s.custom_split===true)features.push("Custom token split");
  if(s.custom_token===true)features.push(s.mint_mode==="retain"?"Mint authority retained":"Custom token controls");
  if(s.virtual_curve===true)features.push("Virtual reserves");
  if(s.adjustable===true)features.push("Adjustable pool");
  if(rate)features.push(rate/10000000+(s.variable_fee===true?"% starting base fee":"% swap fee"));
  const quote=wallet&&launchQuote(s);
  if(quote)
    features.push((bps?bps/100+"% per wallet · ":"")+(wallet.length>28?quoteAmount(wallet):wallet)+" "+quote.label+(bps?" now":" per wallet"));
  return features;
}

// A custom supply split alone can change the opening price, even for a
// plain SPL token. Never fill a missing opening quote with the sale FDV.
export function openingValue(sale,data,now=Date.now()) {
  const asset=launchQuote(sale);
  if(!asset)return null;
  const {label:currency,mint,dec}=asset;
  const split=sale.custom_split===true;
  const separate=split||sale.virtual_curve===true||sale.custom_token===true||sale.extended_quote===true;
  const f=sale.opening_pool_fdv??(separate?null:sale.starting_fdv);
  if (!f || !positive(f.soft) || !positive(f.hard) ||
      f.soft>f.hard || (f.current!=null && (!positive(f.current) || f.current<f.soft || f.current>f.hard))) return null;
  let ref;
  if(sale.currency==="SPL"){
    if(data===undefined)data=raises.get(mint)?.data;
    const quote=data?.quotes?.[mint];
    if(Number.isSafeInteger(data?.observed)&&data.observed>=now-180000&&data.observed<=now+30000&&
      quote?.decimals===dec&&positive(quote.usd))ref={usd:quote.usd,asOf:timestamp(data.observed)};
  }else ref=usdRate(mint,dec,null,data,now);
  const rate=ref?.usd??1,lo=(f.current??f.soft)*rate, hi=(f.current??f.hard)*rate;
  if(!positive(lo)||!positive(hi)) return null;
  const prefix=ref?"$":"",suffix=ref?"":" "+currency;
  const first=format(lo,prefix),last=format(hi,prefix);
  const range=first===last?first:first+"–"+last;
  const basis=f.current!=null?"At currently accepted contributions.":"Soft to hard cap.";
  const source=ref?"Jupiter at "+ref.asOf+" · 1 "+currency+" ≈ $"+quoteAmount(rate)+".":"USD quote unavailable.";
  const supply=quantity(sale.token_supply)?Number(sale.token_supply):null;
  let price;
  if (supply && (sale.opening_pool_fdv || sale.venue==="pump_fun")) {
    const quote=n=>Number((n/supply).toPrecision(5)).toString();
    const a=quote(f.current??f.soft), b=quote(f.current??f.hard);
    price=(a===b?a:a+"–"+b)+" "+currency+" per token";
  }
  return {text:"≈ "+range+suffix, price,
    title:sale.venue==="pump_fun"
      ? "Average contributor cost × full supply. The curve spot price differs. "+basis+" "+source
      : "Opening pool price × full supply (FDV). "+basis+" "+
      (split?"The creator chose how many tokens go to buyers and the pool. ":"")+
      (separate?"Includes virtual reserves and current transfer taxes where applicable. The sale price can differ. ":"")+source};
}

// Value the effective reserves directly, preserving the fraction of a quote
// base unit that can be lost by formatting the opening price or flooring FDV.
export function poolValue(terms,rate) {
  if (!rate || !positive(rate.usd)) return null;
  const {virtualB,supply,virtualA,dec}=terms;
  const quote=Number(virtualB*supply)/Number(supply+virtualA)/10**dec;
  const usd=quote*rate.usd;
  return positive(usd)?"≈ $"+(usd<1e12?precise.format(usd):usd.toExponential(4)):null;
}
