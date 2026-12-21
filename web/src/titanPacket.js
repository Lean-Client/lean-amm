// Titan swap_route_v3 exact-in. Keep this allowlist smaller than Titan's
// venue set. Each supported venue has an explicit account map below.
// Layout: Titan-Pathfinder/titan-v3-cpi-example and integration-template.
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { ATA, TOKEN, TOKEN_2022, WSOL, ataOf } from "./amm.js";
import { PLACEHOLDER, checkedSwapInstructions } from "./routePacket.js";

export const TITAN = new PublicKey("T1TANpTeScyeqVzzgNViGDNrkQ6qHz9KrSBS4aNXvGT");
const pda = (program,seed,...keys) => PublicKey.findProgramAddressSync(
  [Buffer.from(seed),...keys.map(k=>k.toBuffer())],program)[0];
const ATLAS = pda(TITAN,"atlas");
const DLMM = new PublicKey("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo");
const DLMM_PRO = new PublicKey("dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n");
const PRO_AUTH = new PublicKey("FSUXyUKbTJ4A5Ccz5M6Uo4J2myc3RsDKTPU9vZwyeXru");
const RAY_CP = new PublicKey("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
const RAY_CL = new PublicKey("CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK");
const RAY_AMM = new PublicKey("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8");
const RAY_AUTH = new PublicKey("5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1");
const WHIRL = new PublicKey("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const TITAN_VENUES = Object.freeze([RAY_AMM,RAY_CP,RAY_CL,WHIRL,DLMM,DLMM_PRO].map(String));
const MIDS = new Set([WSOL.toBase58(), "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
export const isTitanBridge = mint=>MIDS.has(mint);
const check = ok => { if (!ok) throw Error("Unsupported or changed Titan route. Review a new quote."); };
const FULL = 1000000000;

function readSteps(data) {
  check(data.length>=36 && data[0]===42 && (data[1]===0 || data[1]===2 || data[1]===3));
  const amount=data.readBigUInt64LE(2), out=data.readBigUInt64LE(10), slip=data.readUInt16LE(18);
  const mints=data[20], count=data.readUInt32LE(24);
  check(amount>0n && out>0n && slip<=5000 && mints>=2 && mints<=3 && count>=1 && count<=4);
  check(data.readUIntLE(21,3)===0); // no provider fee, positive slippage fee or extension
  const steps=[];
  let p=28;
  for(let j=0;j<count;j++) {
    const tag=data[p++];
    check([1,2,3,10,36,104].includes(tag));
    let direction;
    if(tag===1 || tag===2) { direction=data[p++]; check(direction<=1); }
    const src=data[p], dst=data[p+1], weight=data.readUInt32LE(p+2), n=data[p+6];
    check(src<mints && dst<mints && src!==dst && dst!==0 && weight>0 && weight<=FULL);
    steps.push({tag,direction,src,dst,weight,n});
    p+=7;
  }
  check(p===data.length);
  // The final destination is the last leg's 'to', not necessarily the
  // last mint. A leg consumes a fraction of the source's remaining balance.
  const sink=steps.at(-1).dst, middle=mints===3?3-sink:null;
  const drained=new Set();
  let second=false;
  for(const s of steps) {
    check(!drained.has(s.src));
    if(s.src===0) check(!second && s.dst===(middle??sink));
    else {
      check(drained.has(0) && s.src===middle && s.dst===sink);
      second=true;
    }
    if(s.weight===FULL) drained.add(s.src);
  }
  check(drained.size===mints-1);
  return {version:3, at:10, amount, out, slip, min:out-out*BigInt(slip)/10000n,
    steps, mints, sink, middle};
}

export function decodeTitan(ix,payer) {
  check(ix.programId.equals(TITAN) && ix.keys.length<=100);
  const info=readSteps(ix.data), {steps,mints,sink,middle}=info;
  const keys=ix.keys, a=keys.map(k=>k.pubkey);
  const expect=(i,k,w=false) => check(a[i]?.equals(k) && (w===null || keys[i].isWritable===w));
  check(keys.every((k,i)=>k.isSigner===(i<2)));
  expect(0,payer,true); expect(1,payer,true); expect(2,ATLAS,null);
  expect(5,TOKEN); expect(6,TOKEN_2022); expect(7,SystemProgram.programId); expect(8,ATA);
  expect(9,TITAN); expect(10,TITAN); expect(11,TITAN);
  const nodes=Array.from({length:mints},(_,i)=>{
    const mint=a[12+mints+i], account=a[12+i];
    check(!keys[12+mints+i].isWritable && keys[12+i].isWritable);
    const program=account.equals(ataOf(ATLAS,mint,TOKEN)) ? TOKEN : TOKEN_2022;
    if(program===TOKEN_2022) check(!mint.equals(WSOL) && account.equals(ataOf(ATLAS,mint,program)));
    return {mint,program,account};
  });
  const endpoint=({mint,program},idx)=>{
    const account=ataOf(payer,mint,program);
    expect(idx,account,true);
    return {mint,program,account};
  };
  const input=endpoint(nodes[0],3), output=endpoint(nodes[sink],4);
  // In Portal V3, outputWsol=true sets bit zero. The returned WSOL
  // must stay in the output ATA for our single local close instruction.
  check((ix.data[1]===3)===output.mint.equals(WSOL));
  const via=middle===null?null:nodes[middle].mint.toBase58();
  if(via) check(isTitanBridge(via) && nodes[middle].program.equals(TOKEN));
  // A venue must never receive the user's signer or ATAs, even in an
  // otherwise unconstrained position such as a tick array or vault.
  const reserved=[payer,ATLAS,input.account,output.account,TOKEN,TOKEN_2022,ATA,SystemProgram.programId,
    TITAN,DLMM,DLMM_PRO,PRO_AUTH,RAY_CP,RAY_CL,RAY_AMM,RAY_AUTH,WHIRL,MEMO,...nodes.flatMap(n=>[n.mint,n.account])];
  if(via) reserved.push(ataOf(payer,nodes[middle].mint,TOKEN));
  const protectedKeys=new Set(reserved.map(k=>k.toBase58()));
  check(protectedKeys.size===reserved.length);
  let cursor=12+2*mints;
  for(const step of steps) {
    const {src,dst,n,tag,direction}=step, start=cursor;
    cursor+=n;
    check(cursor<=a.length);
    const from=nodes[src], to=nodes[dst];
    const pk=i=>a[start+i];
    const at=(i,address,write=false)=>expect(start+i,address,write);
    const free=(i,write=true)=>check(keys[start+i].isWritable===write &&
      !protectedKeys.has(pk(i).toBase58()));
    const source=(i,j)=>{at(i,from.account,true);at(j,to.account,true);};
    let pool;
    if(tag===36) {
      check(n===9 && from.program.equals(TOKEN) && to.program.equals(TOKEN));
      at(0,TOKEN); pool=1; at(2,RAY_AUTH); free(3); free(4); source(5,6);
      at(7,ATLAS,null); at(8,RAY_AMM);
      step.label="Raydium";
    } else if(tag===10) {
      check(n===14);
      at(0,ATLAS,null); at(1,pda(RAY_CP,"vault_and_lp_mint_auth_seed")); free(2,false); pool=3;
      source(4,5);
      at(6,pda(RAY_CP,"pool_vault",pk(pool),from.mint),true);
      at(7,pda(RAY_CP,"pool_vault",pk(pool),to.mint),true);
      at(8,from.program); at(9,to.program); at(10,from.mint); at(11,to.mint);
      at(12,pda(RAY_CP,"observation",pk(pool)),true); at(13,RAY_CP);
      step.label="Raydium CP";
    } else if(tag===1) {
      check(n>=15 && n<=22);
      check(direction===Number(Buffer.compare(from.mint.toBuffer(),to.mint.toBuffer())>0));
      at(0,ATLAS,null); free(1,false); pool=2; source(3,4);
      free(5); free(6); free(7); at(8,TOKEN); at(9,TOKEN_2022); at(10,MEMO);
      at(11,from.mint); at(12,to.mint);
      for(let i=13;i<n-1;i++) free(i);
      at(n-1,RAY_CL);
      step.label="Raydium CLMM";
    } else if(tag===2) {
      check(n===16);
      const [x,y]=direction?[from,to]:[to,from];
      at(0,x.program); at(1,y.program); at(2,MEMO); at(3,ATLAS,null); pool=4;
      at(5,x.mint); at(6,y.mint); at(7,x.account,true); free(8); at(9,y.account,true);
      free(10); free(11); free(12); free(13); free(14); at(15,WHIRL);
      step.label="Whirlpool";
    } else if(tag===104) {
      // Meteora DLMM Pro: no referral, optional bitmap, bounded tick arrays.
      check(n>=19 && n<=26);
      pool=0;
      at(1,PRO_AUTH);
      if(!pk(2).equals(DLMM_PRO)) free(2);
      free(3); free(4); source(5,6); at(7,DLMM_PRO);
      const [x,y]=pk(8).equals(from.mint)?[from,to]:[to,from];
      at(8,x.mint); at(9,y.mint); free(10); at(11,ATLAS,null);
      at(12,x.program); at(13,y.program); at(14,MEMO);
      at(15,pda(DLMM_PRO,"__event_authority")); at(16,DLMM_PRO);
      for(let i=17;i<n-1;i++) free(i);
      at(n-1,DLMM_PRO);
      step.label="Meteora DLMM Pro";
    } else {
      check(tag===3 && n>=18 && n<=25);
      pool=0;
      if(!pk(1).equals(DLMM)) free(1);
      free(2); free(3); source(4,5);
      const [x,y]=pk(6).equals(from.mint)?[from,to]:[to,from];
      at(6,x.mint); at(7,y.mint); free(8); at(9,DLMM,null);
      at(10,ATLAS,null); at(11,x.program); at(12,y.program); at(13,MEMO);
      at(14,pda(DLMM,"__event_authority")); at(15,DLMM,null);
      for(let i=16;i<n-1;i++) free(i);
      at(n-1,DLMM,null);
      step.label="Meteora DLMM";
    }
    free(pool);
    step.pool=pk(pool).toBase58();
    step.inputMint=from.mint.toBase58();
    step.outputMint=to.mint.toBase58();
  }
  check(new Set(steps.map(s=>s.pool)).size===steps.length);
  // A single optional read-only Jito guard may follow the counted legs.
  if(a.length===cursor+1) {
    check(!keys[cursor].isWritable && /^jitodontfronttitan[as][1-9A-HJ-NP-Za-km-z]*1{5,}$/.test(a[cursor].toBase58()));
    cursor++;
  }
  check(cursor===a.length);
  return {...info,input,output,via,bridge:null};
}

export function bindTitan(ix,payer,min) {
  const quote=decodeTitan(ix,PLACEHOLDER);
  check(typeof min==="bigint" && min>=quote.min && min<=quote.out);
  const data=Buffer.from(ix.data);
  // Use the exact reviewed integer floor. No extra on-chain slippage.
  data.writeBigUInt64LE(min,10);
  data.writeUInt16LE(0,18);
  const keys=ix.keys.map(k=>({...k}));
  keys[0].pubkey=keys[1].pubkey=payer;
  keys[3].pubkey=ataOf(payer,quote.input.mint,quote.input.program);
  keys[4].pubkey=ataOf(payer,quote.output.mint,quote.output.program);
  const bound=new TransactionInstruction({programId:TITAN,keys,data});
  const result=decodeTitan(bound,payer);
  check(result.min===min && result.slip===0);
  return bound;
}

export function titanInstructions(payer,ix,priority) {
  const info=decodeTitan(ix,payer);
  check(info.slip===0);
  return checkedSwapInstructions(payer,ix,priority,info);
}
