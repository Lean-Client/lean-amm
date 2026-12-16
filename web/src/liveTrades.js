// Only for the selected market's display. Confirmed fills may disappear at
// finalization. They never change quotes, cached pool state or wallet inputs.
import { V2_BUILD_SHA256, V2_PROGRAM } from "./v2deployment.js";
import { localTrade, bars } from "./marketData.js";

const amount = x => typeof x==="string" && /^[1-9][0-9]{0,19}$/.test(x) && BigInt(x)<(1n<<64n);
const positive = n => Number.isSafeInteger(n) && n>0;
const key = x => x.sig+"."+x.instruction;
const LIMIT=1024;

export function marketFrame(previous, msg, pair, now=Math.floor(Date.now()/1000)){
  if(!msg || pair.version!=="v2" || msg.pool!==pair.id || typeof msg.live!=="boolean" ||
    !positive(msg.at) || msg.at>now+30 || msg.at<now-60 || !positive(msg.slot) ||
    msg.slot<=480486410 || (previous && msg.slot<previous.slot))return null;
  const initial=msg.type==="snapshot";
  if(!initial && (!previous || previous.pool!==pair.id || previous.slot!==msg.slot))return null;
  if(msg.type==="status")return {...previous,live:msg.live,at:msg.at};
  if(initial){
    if(msg.program!==V2_PROGRAM || msg.sha256!==V2_BUILD_SHA256 || msg.deployedSlot!==480486410 ||
      !positive(msg.through) || msg.through<now-180 || msg.through>now+30 ||
      !Number.isSafeInteger(msg.from) || msg.from<0 || msg.from>now+31)return null;
  }else if(msg.type!=="trade")return null;
  if(!Array.isArray(msg.trades) || msg.trades.length>(initial?LIMIT:64))return null;
  const seen=new Set(), trades=[];
  for(const x of msg.trades){
    if(!x || !positive(x.slot) || x.slot<=480486410 || (!initial && x.slot<=msg.slot) ||
      !Number.isSafeInteger(x.instruction) || x.instruction<0 || typeof x.sig!=="string" ||
      !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(x.sig) || !amount(x.in) || !amount(x.out) ||
      x.t>now+30 || !localTrade(x,pair))return null;
    if(!seen.has(key(x)))trades.push(x);
    seen.add(key(x));
  }
  if(!initial)for(const x of previous.trades)if(!seen.has(key(x)))trades.push(x);
  trades.sort((a,b)=>b.t-a.t || b.slot-a.slot);
  let from=initial?msg.from:previous.from;
  if(trades.length>LIMIT){
    from=Math.max(from,trades[LIMIT-1].t+1);
    trades.length=LIMIT;
  }
  return {pool:msg.pool,slot:msg.slot,at:msg.at,live:msg.live,from,
    through:initial?msg.through:previous.through,trades};
}

export function liveHistory(pair, frame, interval){
  const rows=frame.trades.map(x=>localTrade(x,pair)).filter(Boolean);
  const start=frame.at-86400;
  const recent=rows.filter(x=>x.time>=start);
  const partial=!frame.live || rows.length!==frame.trades.length ||
    frame.from>Math.max(start,pair.createdAt||0);
  const volume=recent.length||!partial ? recent.reduce((n,t)=>n+t.total,0) : null;
  const before=rows.find(t=>t.time<=start)?.price;
  return {
    source:frame.trades.some(t=>t.slot>frame.slot)?"Solana · confirmed swaps":"Solana · finalized swaps",
    live:frame.live, through:frame.through, sampled:frame.at*1000,
    currency:pair.quoteUsd?"USD":pair.quote, partial:frame.from>0 || partial,
    trades:rows.slice(0,100), candles:bars(rows,interval),
    day:{volume,count:volume==null?null:recent.length,partial,
      change:before && !partial ? (rows[0].price/before-1)*100 : null},
  };
}
