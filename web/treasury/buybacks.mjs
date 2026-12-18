// Shared transaction decoder. No dashboard input is a spending authorization.
import {PublicKey, TransactionInstruction} from "@solana/web3.js";
import {TOKEN,TOKEN_2022,ataOf,WSOL} from "../src/amm.js";
import {LEAN,SOL} from "../src/dayPrices.js";
import {JUPITER,decodeRoute} from "../src/routePacket.js";
import {BUYBACK_RESERVE} from "./claims.mjs";

export const reserve = new PublicKey(BUYBACK_RESERVE);
export const lean = new PublicKey(LEAN);
export const holding = ataOf(reserve,lean,TOKEN_2022);
export const wrapped = ataOf(reserve,WSOL,TOKEN);
export const SINCE="2026-12-18T05:29:00.000Z";

export function unpack(message,loadedAddresses) {
  const keys=message.getAccountKeys({accountKeysFromLookups:loadedAddresses});
  const instructions=message.compiledInstructions.map(compiled => new TransactionInstruction({
    programId:keys.get(compiled.programIdIndex),
    keys:Array.from(compiled.accountKeyIndexes,i=>({
      pubkey:keys.get(i),isSigner:message.isAccountSigner(i),isWritable:message.isAccountWritable(i)
    })),data:Buffer.from(compiled.data),
  }));
  return {keys,instructions};
}
export function verifyRoute(ix) {
  const info=decodeRoute(ix,reserve);
  if(!info.input.mint.equals(WSOL) || !info.output.mint.equals(lean) ||
     !info.output.program.equals(TOKEN_2022) || !info.input.program.equals(TOKEN) ||
     info.slip!==0 || info.via || info.steps.length!==1 || info.steps[0].label!=="Meteora DLMM" ||
     info.steps[0].pool!=="86FbfpLQCjAuZ3utsmzN8TqKnbZWzjF7jhRbC9mvUxCh")
    throw Error("Unexpected buyback route");
  return info;
}
export function purchase(tx) {
  const m=tx?.transaction?.message, meta=tx?.meta;
  if (!meta || meta.err!==null || !m || m.version!==0 || !Number.isSafeInteger(tx.blockTime) ||
      !m.staticAccountKeys[0].equals(reserve) || m.header.numRequiredSignatures!==1) return null;
  const {keys,instructions}=unpack(m,meta.loadedAddresses);
  const swaps=instructions.filter(x=>x.programId.equals(JUPITER));
  if(swaps.length!==1)return null;
  const {amount,out,steps}=verifyRoute(swaps[0]);
  const received=balances=>{
    const item=balances.find(b=>keys.get(b.accountIndex)?.equals(holding));
    if (!item) return 0n;
    if(item.mint!==LEAN || item.owner!==BUYBACK_RESERVE || item.uiTokenAmount.decimals!==6)
      throw Error("Wrong LEAN account");
    return BigInt(item.uiTokenAmount.amount);
  };
  const delta=received(meta.postTokenBalances)-received(meta.preTokenBalances);
  const cost=BigInt(meta.preBalances[0])-BigInt(meta.postBalances[0])-BigInt(meta.fee);
  if(delta<out || cost<amount || cost>amount+5000000n)throw Error("Inconsistent reserve settlement");
  return {signature:tx.transaction.signatures[0],at:new Date(tx.blockTime*1000).toISOString(),
    mint:SOL,symbol:"SOL",decimals:9,spentRaw:String(amount),leanRaw:String(delta),venue:steps[0].label};
}

export async function readBuybacks(c,prior=null) {
  const known=new Map((prior?.trades??[]).map(t=>[t.signature,t]));
  const cutoff=Date.parse(SINCE)/1000;
  let before, complete=false;
  const pending=[];
  // Query the destination, so claims and other treasury transfers are excluded.
  for(let i=0;i<10 && !complete;i++){
    const rows=await c.getSignaturesForAddress(holding,{before,limit:500},"finalized");
    for(const item of rows) {
      if(known.has(item.signature) || (item.blockTime!=null && item.blockTime<cutoff)){
        complete=true;
        break;
      }
      if(!item.err)pending.push(item.signature);
    }
    if(rows.length<500)complete=true;
    before=rows.at(-1)?.signature;
  }
  if(!complete)throw Error("Incomplete buyback history");
  for(let i=0;i<pending.length;i+=8) {
    const sigs=pending.slice(i,i+8);
    const records=await c.getTransactions(sigs,{commitment:"finalized",maxSupportedTransactionVersion:0});
    if(records.length!==sigs.length)throw Error("Buyback history length");
    for(let j=0;j<sigs.length;j++){
      const tx=records[j];
      if(!tx || tx.transaction.signatures[0]!==sigs[j])throw Error("Missing transaction");
      const trade=purchase(tx);
      if(trade)known.set(trade.signature,trade);
    }
  }
  const trades=[...known.values()].sort((a,b)=>b.at.localeCompare(a.at));
  const {value}=await c.getTokenAccountsByOwner(reserve,{mint:lean},"finalized");
  let held=0n;
  for(const {account} of value) {
    if(!account.owner.equals(TOKEN_2022) || account.data.length<165 ||
       !new PublicKey(account.data.subarray(0,32)).equals(lean) ||
       !new PublicKey(account.data.subarray(32,64)).equals(reserve))throw Error("Invalid holdings");
    held+=account.data.readBigUInt64LE(64);
  }
  return {wallet:BUYBACK_RESERVE,leanMint:LEAN,decimals:6,since:SINCE,
    heldRaw:String(held),boughtRaw:String(trades.reduce((n,t)=>n+BigInt(t.leanRaw),0n)),trades};
}
