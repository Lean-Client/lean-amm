// This file is excluded from web-only exports. Signers are loaded only for
// the exact transaction that passed the local policy and simulation.
import {readFileSync,existsSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {reserve,readBuybacks} from "../web/treasury/buybacks.mjs";
import {CLAIM_OWNER,WSOL,USDC,LEAN,RTM,FEELESS,inspectClaims} from "../web/treasury/claims.mjs";
import {INITIAL_PAYMENTS,loadRevenue,verifyLaunchPayments} from "../web/treasury/revenue.mjs";
import {nextBuy,spendable,makeBuy,FLOOR} from "../web/treasury/order.mjs";
import {connect,signer,verifySignatures,checkNetwork,planClaim,preflight} from "../web/treasury/execution.mjs";
import {available,liquidity,funds,buys,credit,digest,empty,ensure,limits,load,PolicyError,save,settle} from "./ledger.mjs";

process.umask(0o077);
console.error=console.warn=()=>{};
const print=(...args)=>process.stdout.write(args.join(" ")+"\n");
const mode=process.argv[2],live=mode==="--execute",path=process.env.LEDGER;
const key=(name,expected)=>{
  const values=JSON.parse(readFileSync(process.env[name],"utf8"));
  ensure(Array.isArray(values)&&values.length===64 && values.every(b=>Number.isInteger(b)&&b>=0&&b<256),"wallet-format");
  const bytes=Uint8Array.from(values);
  values.fill(0);
  try{return signer(bytes,expected)}catch(e){bytes.fill(0);throw e}
};
function sign(tx,name,expected) {
  const k=key(name,expected);
  try{tx.sign([k])}finally{k.secretKey.fill(0)}
}
const base58=bytes=>{
  const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n=BigInt("0x"+Buffer.from(bytes).toString("hex")),s="";
  for(;n>0n;n/=58n)s=alphabet[Number(n%58n)]+s;
  for(const byte of bytes){if(byte)break;s="1"+s}
  return s;
};
const minimum=new Map([[WSOL,500000n],[USDC,100000n],[LEAN,100000000n],[RTM,1000000n],[FEELESS,100000000n]]);
const retry=async(fn,n=3)=>{
  for(let i=1;i<=n;i++){
    try{return await fn()}catch(error){if(i===n)throw error;await delay(800*i)}
  }
};

async function main(){
  ensure(["--execute","--init","--preview"].includes(mode)&&path,"mode");
  const c=connect(process.env.CHAIN_READER);
  const rpc=async(method,params)=>{
    const r=await c._rpcRequest(method,params);
    ensure(!r.error && r.result!=null,"chain-read");
    return r.result;
  };
  await retry(()=>checkNetwork(c));
  const first=!existsSync(path);
  ensure(first ? !live : mode!=="--init","state-file");
  const state=first?empty():load(path);
  const commit=()=>{if(live)save(path,state)};
  async function resolve(timeout) {
    const pending=state.pending;
    if(!pending)return;
    const until=Date.now()+timeout;
    while(true){
      const [status]= (await c.getSignatureStatuses([pending.signature],{searchTransactionHistory:true})).value;
      if(status?.confirmationStatus==="finalized"){
        const tx=await c.getTransaction(pending.signature,{commitment:"finalized",maxSupportedTransactionVersion:0});
        const row=settle(state,tx);
        if(!row.ok || row.raced)state.pause=true;
        commit();
        print("finalized",row.kind,row.signature,row.raw??row.leanRaw,row.delta);
        ensure(!state.pause,"review-settlement");
        return;
      }
      if(!status && await c.getBlockHeight("finalized")>pending.expiry+32) {
        // A missing signature could reflect an RPC outage. Never blindly
        // repeat a purchase after a timeout. Resolve it before continuing.
        throw new PolicyError("review-expired-signature");
      }
      ensure(Date.now()<until,"await-finality");
      await delay(2200);
    }
  }
  ensure(!state.pause,"paused");
  if(state.pending){
    ensure(live,"pending");
    await resolve(12000);
  }
  async function pay(plan) {
    ensure(!state.pending && !state.pause,"pending");
    const balance=await retry(()=>preflight(c,plan));
    if(plan.kind==="buy")limits(state,balance,BigInt(plan.raw));
    else {
      const cost=plan.kind==="sweep"?0n:plan.rentCap;
      ensure(balance>=liquidity(state)+FLOOR+cost && available(state)>=FLOOR+cost,"reserve");
    }
    ensure(await c.getBlockHeight("confirmed")<plan.lifetime.lastValidBlockHeight-30,"expiry");
    plan.beforeSign();
    if(!live){
      print("simulated",plan.kind,plan.raw,plan.min??plan.mint);
      return;
    }
    const tx=plan.tx,hash=digest(tx.message);
    if(plan.kind==="sweep"){
      tx.sign([plan.temporary]);
      plan.temporary.secretKey.fill(0);
      // The owner authorizes closing ONLY the newly generated temporary
      // token account. It is readonly and is never a swap signer.
      plan.beforeSign();
      sign(tx,"CLAIM_SIGNER",CLAIM_OWNER);
    }
    sign(tx,"RESERVE_SIGNER",reserve);
    ensure(hash===digest(tx.message) && tx.signatures.every(sig=>sig.some(Boolean)),"signatures");
    plan.beforeSign();
    verifySignatures(tx);
    const wire=tx.serialize(),signature=base58(tx.signatures[0]);
    state.pending={signature,hash,expiry:plan.lifetime.lastValidBlockHeight,kind:plan.kind,
      raw:plan.raw,min:plan.min,mint:plan.mint,pool:plan.pool,destination:plan.destination,vault:plan.vault};
    commit();
    // A network timeout never starts a second order with a different hash.
    const id=await c.sendRawTransaction(wire,{skipPreflight:false,preflightCommitment:"confirmed",maxRetries:4});
    ensure(id===signature,"submission");
    print("submitted",plan.kind,id);
    await resolve(65000);
  }
  const reserveTrades=await retry(()=>readBuybacks(c));
  ensure(reserveTrades.trades.length===buys(state).length &&
    reserveTrades.trades.every(t=>buys(state).some(b=>b.signature===t.signature &&
      b.spentRaw===t.spentRaw && b.leanRaw===t.leanRaw)),"reconcile-trades");
  if(!state.sales.length){
    const initial=await retry(()=>verifyLaunchPayments({launches:INITIAL_PAYMENTS,rpc}));
    credit(state,initial);
    ensure(available(state)===7586250000n && initial.length===4,"initial-credits");
  }
  // New credit requires finalized receipts. A metadata or price API outage
  // never increases the budget and does not block previous verified revenue.
  let sales=[];
  try{sales=(await loadRevenue()).launches}catch{print("index unavailable")}
  const fresh=sales.filter(r=>r.mint===WSOL && r.tokenProgram===null && !state.sales.some(s=>s.sale===r.sale));
  if(fresh.length)credit(state,await verifyLaunchPayments({launches:fresh,rpc}));
  print("verified",state.sales.length,"available-lamports",available(state));
  if(mode==="--init"){
    for(const [name,w] of [["RESERVE_SIGNER",reserve],["CLAIM_SIGNER",CLAIM_OWNER]]){
      const s=key(name,w);s.secretKey.fill(0);
    }
    save(path,state);
    print("journal initialized, no transaction");
    return;
  }
  commit();
  const rows=await retry(()=>inspectClaims(c));
  const claims=rows.filter(r=>r.supported && minimum.has(r.mint) && r.amount>=minimum.get(r.mint)).sort((a,b)=>Number(b.mint===WSOL)-Number(a.mint===WSOL) ||
      (a.amount>b.amount?-1:1));
  let count=0;
  for(const row of claims){
    if(++count>12)break;
    if(row.mint!==WSOL && state.events.some(e=>e.pool===row.pool && e.mint===row.mint &&
      Date.parse(e.at)>Date.now()-86400000))continue;
    const rentCap=row.needsAta?3005000n:5000n;
    if(row.mint!==WSOL && spendable(funds(state,BigInt(await c.getBalance(reserve,"finalized"))))<rentCap)continue;
    const plan=await retry(()=>planClaim(c,row));
    await pay({...plan,vault:row.vault,rentCap});
    if(!live)await delay(450);
  }
  print("liquidity-reserved-lamports",liquidity(state));
  const budget=funds(state,BigInt(await c.getBalance(reserve,"finalized")));
  print("spendable-lamports",spendable(budget));
  const amount=nextBuy(budget);
  if(!amount){print("reserve floor");return}
  let b;
  try{b=await makeBuy(c,amount,impact=>print("impact-pct",(100*impact).toFixed(4)))}catch(e){
    const allowed=["impact","price age","price deviation","routing","quote service","existing WSOL"];
    print("buy skipped",allowed.includes(e.message)?e.message:"route or simulation");
    return;
  }
  await pay({...b,kind:"buy",raw:String(amount),min:String(b.quote.min),mint:WSOL});
  if(live)print("spendable-lamports",spendable(funds(state,BigInt(await c.getBalance(reserve,"finalized")))));
}
main().catch(e=>{
  print("stopped",e instanceof PolicyError?e.message:"validation or provider failure");
  if(!live)print("diagnostic",...(e.stack??"").split("\n").slice(1,5).map(l=>l.match(/(?:worker|execution|ledger|claims|revenue)\.mjs:\d+/)?.[0]??"external"));
  process.exitCode=1;
});
