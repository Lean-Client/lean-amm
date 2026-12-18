import {createHash} from "node:crypto";
import {readFileSync,openSync,closeSync,fsyncSync,renameSync,writeFileSync} from "node:fs";
import {dirname} from "node:path";
import {purchase,reserve} from "../web/treasury/buybacks.mjs";
import {WSOL} from "../web/treasury/claims.mjs";
import {FLOOR,MAX_BUY,MAX_DAY,DAY} from "../web/treasury/order.mjs";

export function ensure(condition,code){
  if(!condition)throw new PolicyError(code);
}
export class PolicyError extends Error{}
export const digest=m=>createHash("sha256").update(m.serialize()).digest("hex");
export const empty=()=>({version:1,reserve:String(reserve),sales:[],events:[],pending:null});
export function load(path){
  const d=JSON.parse(readFileSync(path,"utf8"));
  ensure(d.version===1 && d.reserve===String(reserve) && Array.isArray(d.sales) && Array.isArray(d.events) &&
    Object.hasOwn(d,"pending"),"journal");
  return d;
}
// One exclusive process lock, write-ahead record before any submission,
// atomic replace and directory fsync. Never store signatures of unbroadcast
// messages together with the message bytes or any raw wallet material.
export function save(path,state) {
  const tmp=path+".next";
  const fd=openSync(tmp,"w",0o600);
  try {writeFileSync(fd,JSON.stringify(state)+"\n");fsyncSync(fd)}finally{closeSync(fd)}
  renameSync(tmp,path);
  const dir=openSync(dirname(path),"r");
  try {fsyncSync(dir)}finally{closeSync(dir)}
}
export function credit(state,rows){
  for(const row of rows){
    ensure(row.verified===true && row.mint===WSOL && row.tokenProgram===null &&
      typeof row.signature==="string" && BigInt(row.buybackPaidRaw)>0n &&
      row.buybackPaidRaw===row.buybackRaw,"receipt");
    const old=state.sales.find(s=>s.sale===row.sale || s.signature===row.signature);
    if(old){
      ensure(old.sale===row.sale && old.signature===row.signature && old.raw===row.buybackPaidRaw,"duplicate");
      continue;
    }
    state.sales.push({sale:row.sale,signature:row.signature,raw:row.buybackPaidRaw});
  }
}
// Reserve half of the *gross* native AMM receipt for liquidity. Any odd
// lamport stays reserved. Network and account costs come from the buy side.
// Fair Launch already makes its own 50/50 split during settlement.
export const liquidity=state=>state.events.reduce((n,e)=>
  n+(e.ok && e.kind==="sweep"?(BigInt(e.raw)+1n)/2n:0n),0n);
export const available=state=>state.sales.reduce((n,r)=>n+BigInt(r.raw),0n)+
  state.events.reduce((n,e)=>n+BigInt(e.delta),0n)-liquidity(state);
export const buys=state=>state.events.filter(e=>e.kind==="buy" && e.ok);
export function limits(state,balance,amount,now) {
  const recent=buys(state).filter(t=>Date.parse(t.at)>now-DAY-120000);
  ensure(!state.pending && amount>0n && amount<=MAX_BUY &&
    recent.every(t=>Date.parse(t.at)<=now-3600000) &&
    recent.reduce((n,t)=>n+BigInt(t.spentRaw),amount)<=MAX_DAY,"cap");
  ensure(balance>=liquidity(state)+FLOOR+amount+5000000n && available(state)>=amount+5000000n,"funding");
}

export function settle(state,tx) {
  const p=state.pending, m=tx?.transaction?.message, meta=tx?.meta;
  ensure(p && m && meta && tx.transaction.signatures[0]===p.signature && digest(m)===p.hash &&
    m.staticAccountKeys[0].equals(reserve) && Number.isSafeInteger(tx.blockTime) &&
    meta.preBalances.every(Number.isSafeInteger) && meta.postBalances.every(Number.isSafeInteger),"confirmation");
  const delta=BigInt(meta.postBalances[0])-BigInt(meta.preBalances[0]);
  const ok=meta.err===null, fee=BigInt(meta.fee);
  ensure(fee>0n && fee<=50000n && !state.events.some(e=>e.signature===p.signature),"network-fee");
  const row={signature:p.signature,kind:p.kind,at:new Date(tx.blockTime*1000).toISOString(),
    delta:String(delta),fee:String(fee),ok};
  if(!ok) ensure(delta===-fee,"failed-debit");
  else if(p.kind==="buy"){
    const trade=purchase(tx);
    ensure(trade && trade.spentRaw===p.raw && BigInt(trade.leanRaw)>=BigInt(p.min),"bad-trade");
    Object.assign(row,trade);
  }else if(p.kind==="sweep"){
    ensure(delta+fee>=0n && meta.postBalances[1]===0 && meta.preBalances[1]===0 &&
      meta.postBalances[2]===meta.preBalances[2] &&
      BigInt(meta.preBalances[4])-BigInt(meta.postBalances[4])===delta+fee,"bad-claim");
    Object.assign(row,{mint:p.mint,pool:p.pool,raw:String(delta+fee),raced:delta+fee<BigInt(p.raw)});
  }else{
    const dest=m.staticAccountKeys.findIndex(k=>String(k)===p.destination);
    const rent=BigInt(meta.postBalances[dest])-BigInt(meta.preBalances[dest]);
    ensure(p.kind==="claim" && rent>=0n && rent<=3000000n && delta===-fee-rent,"unexpected-debit");
    const net=address=>{
      const i=m.staticAccountKeys.findIndex(k=>String(k)===address);
      const read=balances=>balances.find(b=>b.accountIndex===i && b.mint===p.mint)?.uiTokenAmount?.amount;
      const a=read(meta.preTokenBalances)??(meta.preBalances[i]===0?"0":null),b=read(meta.postTokenBalances);
      ensure(i>0 && a!=null && b!=null,"token-balance");
      return BigInt(b)-BigInt(a);
    };
    const received=net(p.destination);
    ensure(received>=0n && net(p.vault)===-received,"settled-balance");
    Object.assign(row,{mint:p.mint,pool:p.pool,raw:String(received),raced:received<BigInt(p.raw)});
  }
  state.events.push(row);
  state.pending=null;
  return row;
}
