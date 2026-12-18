import { verify } from "node:crypto";
import { Keypair, Connection, PublicKey } from "@solana/web3.js";
import {TOKEN} from "../src/amm.js";
import {V2_GENESIS,V2_PROGRAM} from "../src/v2deployment.js";
import {reserve,wrapped,holding} from "./buybacks.mjs";
import {buildReserveSweep,buildClaimTransaction,CLAIM_OWNER,WSOL,USDC,LEAN,RTM,FEELESS} from "./claims.mjs";
import {FLOOR} from "./order.mjs";

const check=ok=>{if(!ok)throw Error("Transaction outside collection policy")};
export function connect(url){
  const parsed=new URL(url);
  check(parsed.protocol==="https:");
  return new Connection(url,{commitment:"finalized",disableRetryOnRateLimit:true,
    fetch:(u,init)=>fetch(u,{...init,redirect:"error",signal:AbortSignal.timeout(12000)})});
}
export function signer(bytes,expected){
  const pair=Keypair.fromSecretKey(bytes);
  check(String(pair.publicKey)===String(expected));
  return {publicKey:pair.publicKey,secretKey:bytes};
}
export function verifySignatures(tx){
  const data=tx.message.serialize();
  check(tx.signatures.length===tx.message.header.numRequiredSignatures);
  for(const [i,sig] of tx.signatures.entries()){
    const key=Buffer.concat([Buffer.from("302a300506032b6570032100","hex"),tx.message.staticAccountKeys[i].toBuffer()]);
    check(verify(null,data,{key,type:"spki",format:"der"},sig));
  }
}
const eq=(a,b)=>Buffer.from(a).equals(Buffer.from(b));
export function checkSweep(tx,row,temporary,rent) {
  const m=tx.message, k=m.staticAccountKeys, ix=m.compiledInstructions;
  check(row.mint===WSOL && row.supported && row.amount>0n && [0,1].includes(row.side));
  check(m.version===0 && m.header.numRequiredSignatures===3 && m.header.numReadonlySignedAccounts===1 &&
    m.header.numReadonlyUnsignedAccounts===5 && !m.addressTableLookups.length && ix.length===4);
  const names=[reserve,temporary,CLAIM_OWNER,row.pool,row.vault,PublicKey.default,TOKEN,WSOL,V2_PROGRAM,row.authority].map(String);
  check(k.length===names.length && new Set(names).size===k.length && k.every((key,i)=>String(key)===names[i]));
  for(const [i,[program,...indexes]] of [[5,0,1],[6,1,7],[8,3,9,7,4,1,6],[6,1,0,2]].entries())
    check(ix[i].programIdIndex===program && eq(ix[i].accountKeyIndexes,indexes));
  const data=Buffer.from(ix[0].data);
  check(data.length===52 && data.readUInt32LE()===0 && rent>0 && rent<=3000000 &&
    data.readBigUInt64LE(4)===BigInt(rent) && data.readBigUInt64LE(12)===165n && eq(data.subarray(20),TOKEN.toBuffer()));
  check(eq(ix[1].data,[18,...new PublicKey(CLAIM_OWNER).toBytes()]) &&
    eq(ix[2].data,[6,row.side,0]) && eq(ix[3].data,[9]));
}
export async function checkNetwork(c){
  check(await c.getGenesisHash()===V2_GENESIS);
  const slot=await c.getSlot("finalized");
  const stamp=await c.getBlockTime(slot);
  check(Number.isSafeInteger(stamp) && Math.abs(Date.now()-stamp*1000)<90000);
}
export async function planClaim(c,row){
  const sweep=row.mint===WSOL;
  check(sweep || [USDC,LEAN,RTM,FEELESS].includes(row.mint));
  const pair=sweep ? Keypair.generate():null;
  const temporary=pair && {publicKey:pair.publicKey,secretKey:pair.secretKey};
  const rent=sweep?await c.getMinimumBalanceForRentExemption(165):0;
  const lifetime=await c.getLatestBlockhash("confirmed");
  const tx=sweep ? buildReserveSweep(row,reserve,temporary.publicKey,rent,lifetime.blockhash)
    : buildClaimTransaction(row,reserve,lifetime.blockhash);
  const beforeSign=()=>{
    if(sweep)checkSweep(tx,row,temporary.publicKey,rent);
    else check(eq(tx.message.serialize(),buildClaimTransaction(row,reserve,lifetime.blockhash).message.serialize()));
  };
  beforeSign();
  return {kind:sweep?"sweep":"claim",tx,lifetime,temporary,beforeSign,
    raw:String(row.amount),pool:row.pool,mint:row.mint,destination:row.destination};
}
export async function preflight(c,plan) {
  const {tx,kind}=plan;
  const addresses=kind==="buy"?[reserve,wrapped,holding]:kind==="sweep"?
    [reserve,plan.temporary.publicKey,new PublicKey(CLAIM_OWNER)]:[reserve,new PublicKey(plan.destination)];
  const before=await c.getMultipleAccountsInfo(addresses,"confirmed");
  const {value:v}=await c.simulateTransaction(tx,{sigVerify:false,commitment:"confirmed",
    accounts:{encoding:"base64",addresses:addresses.map(String)}});
  check(v.err===null && v.accounts?.length===addresses.length && before[0]?.owner.equals(PublicKey.default));
  const balance=BigInt(v.accounts[0].lamports), delta=balance-BigInt(before[0].lamports);
  check(balance>=FLOOR && BigInt(before[0].lamports)>=FLOOR+5000000n);
  const tokenDelta=i=>BigInt(Buffer.from(v.accounts[i].data[0],"base64").readBigUInt64LE(64))-
    (before[i]?.data.readBigUInt64LE(64)??0n);
  if(kind==="sweep"){
    check(!before[1] && !v.accounts[1]?.lamports && before[2].lamports===v.accounts[2].lamports &&
      delta+15000n>=BigInt(plan.raw));
  }else if(kind==="claim"){
    const rent=before[1]?0n:BigInt(v.accounts[1].lamports);
    check(rent>=0n && rent<=3000000n && delta===-5000n-rent && tokenDelta(1)>=BigInt(plan.raw));
  }
  else check(kind==="buy" && !before[1] && !v.accounts[1]?.lamports &&
    delta<=-BigInt(plan.raw)-5000n && delta>=-BigInt(plan.raw)-5000000n && tokenDelta(2)>=BigInt(plan.min));
  return BigInt(before[0].lamports);
}
