// Native SOL Pump venue. Public account reads and unsigned instructions only.
// Official interface https://github.com/pump-fun/pump-public-docs/blob/main/idl/pump.json
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import { Buffer } from 'buffer';

export const PUMP = 6;
export const PUMP_ID = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_DATA = 'B5MvUwXdiW1NMM6QFFD3ssPKBujD4zMohncbM73Z2BQu';
export const PUMP_SLOT = 477469970n;
export const GLOBAL = '4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf';
export const CONFIG = '8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt';
const FEES = 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ';
const MAYHEM = 'MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e';
const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const WSOL = 'So11111111111111111111111111111111111111112';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const SYS = PublicKey.default.toBase58();
const TREASURY = '5nz2dksxmDg2wwbbTEdQuYsn6KgwWmgMxog4xeYqC61F';
const BUYBACK = '5PHS2HPbzMHQ5PVWMJMdABqhUNoZdKvLjqDfybHdySk8';
const fields = ['virtualTokens','virtualSol','realTokens','supply','protocolBps','creatorBps'];
const check = (ok,msg='Invalid Pump.fun sale terms.') => { if (!ok) throw Error(msg); };
const key = a => new PublicKey(a);
const buf = a => key(a).toBuffer();
const derive = (p,...seeds) => PublicKey.findProgramAddressSync(seeds.map(s=>Buffer.from(s)),key(p));
const ata = (owner,mint,token=T22) => derive(ATA,buf(owner),buf(token),buf(mint));
const u64 = n => typeof n==='bigint' && n>=0n && n<1n<<64n;
const read64 = (d,i) => new DataView(d.buffer,d.byteOffset,d.byteLength).getBigUint64(i,true);
const write64 = (d,i,n) => { check(u64(n)); new DataView(d.buffer,d.byteOffset,d.byteLength).setBigUint64(i,n,true); };
const divUp = (a,b) => (a+b-1n)/b;
const grossLimit = spend => spend+spend/19n;
const baseCost = (p,t) => t*p.virtualSol/(p.virtualTokens-t)+1n;
const fee = (amount,bps) => divUp(amount*bps,10000n);
const cost = (p,q) => q+fee(q,p.protocolBps)+fee(q,p.creatorBps);

export function pumpParams(p) {
  check(fields.every(k=>u64(p[k])) && p.virtualTokens>p.realTokens && p.realTokens>0n && p.supply>p.realTokens &&
    p.virtualSol>0n && p.protocolBps<=10000n && p.creatorBps<=10000n);
  const maxGross=grossLimit(cost(p,baseCost(p,p.realTokens)));
  check(u64(maxGross) && maxGross>=10000000n);
  return {...p,maxGross};
}
export const samePump = (p,q) => !!p && !!q && fields.every(k=>p[k]===q[k]);

export function parsePumpAccounts(global,config) {
  check(global?.owner===PUMP_ID && !global.executable && config?.owner===FEES && !config.executable,
    "The Pump.fun settings could not be verified.");
  const g=Uint8Array.from(global.data), f=Uint8Array.from(config.data);
  check(g.length>=1104 && read64(g,0)===0x7f726cc8b1e8e8a7n && g[450]===1 &&
    f.length>=109 && read64(f,0)===0x9b4c7bdbbb92348fn);
  const n=new DataView(f.buffer).getUint32(65,true);
  const taxBps=read64(g,1096);
  const p=pumpParams({virtualTokens:read64(g,73),virtualSol:read64(g,81),realTokens:read64(g,89),supply:read64(g,97),
    protocolBps:read64(f,93)+taxBps,creatorBps:read64(f,101),taxBps,buyback:key(g.slice(741,773)).toBase58()});
  check(n>0 && f.length>=69+40*n && (n===1 || read64(f,117)>0n || p.supply*p.virtualSol/p.virtualTokens<read64(f,109)),
    'The initial Pump.fun fee tier changed. Refresh before continuing.');
  check(p.buyback!==SYS);
  return p;
}

// The largest affordable exact-out purchase, capped at the real reserves.
// The fee rates round separately. Do not round a whole SOL or token in JS.
export function pumpQuote(params,gross) {
  const p=pumpParams(params);
  check(u64(gross));
  const budget=gross>p.maxGross?p.maxGross:gross;
  const net=budget-budget/20n;
  let q=net*10000n/(10000n+p.protocolBps+p.creatorBps);
  if (cost(p,q)>net) q--;
  if (cost(p,q)>net) q--;
  let tokens=q>0n?divUp(q*p.virtualTokens,p.virtualSol+q)-1n:0n;
  if (tokens>p.realTokens) tokens=p.realTokens;
  const curveSol=tokens>0n?baseCost(p,tokens):0n;
  const protocolFee=fee(curveSol,p.protocolBps),creatorFee=fee(curveSol,p.creatorBps);
  const spent=curveSol+protocolFee+creatorFee;
  const accepted=grossLimit(spent)<budget?grossLimit(spent):budget;
  check(accepted-accepted/20n===spent && spent<=net && (net<=2n || net-spent<=2n));
  return {accepted,used:accepted,fee:accepted/20n,net:spent,spent,curveSol,protocolFee,creatorFee,
    tokens,excess:gross-accepted,maxGross:p.maxGross,complete:tokens===p.realTokens};
}

export function pumpAddresses(launch,program) {
  const [auth,bump]=derive(program,'auth',buf(launch));
  const [mint,mintBump]=derive(program,'mint',buf(launch));
  const [vault,vaultBump]=ata(auth,mint);
  const [curve]=derive(PUMP_ID,'bonding-curve',buf(mint));
  return {auth,mint,vault,curve,bump,mintBump,vaultBump};
}
function instruction(program,keys,writable,signer,data) {
  const pubkeys=keys.map(key);
  check(new Set(pubkeys.map(k=>k.toBase58())).size===keys.length,'Duplicate Pump.fun transaction accounts.');
  return new TransactionInstruction({programId:key(program),data:Buffer.from(data),
    keys:pubkeys.map((pubkey,i)=>({pubkey,isWritable:writable.includes(i),isSigner:signer.includes(i)}))});
}

const textFields=[['name',32,3],['symbol',10,35],['uri',179,45]];
function checkedText(k,v,n) {
  check(typeof v==='string' && v.length<=n && v.trim() &&
    (k==='name'?/^[ -~]+$/:/^[!-~]+$/).test(v),'Invalid Pump.fun '+k+'.');
  if(k==='uri') {
    const u=new URL(v);
    check(['https:','ipfs:'].includes(u.protocol) && u.hostname && !u.username && !u.password,
      'Use a public HTTPS or IPFS project URI.');
  }
  return v;
}
export function decodePump(data) {
  const d=Uint8Array.from(data),p={};
  check(d.length===744 && d[10]===PUMP && d[9]===0 && d[12]===6 && d[13]===9 && d[600]<=1);
  fields.forEach((k,i)=>p[k]=read64(d,608+8*i));
  textFields.forEach(([k,n,offset],i)=>{
    const size=d[376+i];check(size>0 && size<=n);
    p[k]=checkedText(k,String.fromCharCode(...d.slice(376+offset,376+offset+size)),n);
  });
  return pumpParams(p);
}
export function pumpAnnounceIx({program,launch,launcher,name,symbol,uri,start,end,soft,hard,
  walletCap=0n,walletBps=0,fill=0,params}) {
  const p=pumpParams(params),a=pumpAddresses(launch,program);
  check(u64(soft) && soft>=10000000n && u64(hard) && hard>=soft && hard<=p.maxGross &&
    [0,1].includes(fill) && Number.isSafeInteger(start) && start>=0 && Number.isSafeInteger(end) &&
    end-start>=86400 && end-start<=2592000);
  check(Number.isInteger(walletBps) && walletBps>=0 && walletBps<=10000 && u64(walletCap) &&
    (!walletCap || (!walletBps && walletCap>=10000000n && walletCap<=hard)));
  const d=new Uint8Array(319);
  d[1]=a.bump;
  [BigInt(start),BigInt(end),soft,hard].forEach((x,i)=>write64(d,2+8*i,x));
  d[34]=a.mintBump;d[35]=fill;write64(d,36,walletCap);
  new DataView(d.buffer).setUint16(44,walletBps,true);
  textFields.forEach(([k,n,offset],i)=>{
    const v=checkedText(k,{name,symbol,uri}[k],n);
    d[46+i]=v.length;d.set(new TextEncoder().encode(v),46+offset);
  });
  fields.forEach((k,i)=>write64(d,270+8*i,p[k]));
  d[318]=a.vaultBump;
  return instruction(program,[launch,launcher,a.auth,a.mint,a.vault,SYS,PUMP_ID,PUMP_DATA,GLOBAL,CONFIG],[0,1,2],[0,1],d);
}
export function pumpFinalizeIx({program,launch,payer,params}) {
  const {auth,mint,vault,curve}=pumpAddresses(launch,program);
  const [sol]=derive(MAYHEM,'sol-vault');
  const k=[launch,payer,auth,mint,vault,curve,PUMP_ID,derive(PUMP_ID,'mint-authority')[0],ata(curve,mint)[0],
    GLOBAL,TREASURY,BUYBACK,SYS,T22,ATA,MAYHEM,derive(MAYHEM,'global-params')[0],sol,
    derive(MAYHEM,'mayhem-state',buf(mint))[0],ata(sol,mint)[0],derive(PUMP_ID,'__event_authority')[0],
    WSOL,SPL,ata(curve,WSOL,SPL)[0],ata(auth,WSOL,SPL)[0],derive(PUMP_ID,'user_volume_accumulator',buf(auth))[0],
    CONFIG,params.buyback,PUMP_DATA];
  return instruction(program,k,[0,1,2,3,4,5,8,10,11,15,17,18,19,23,24,25,27],[1],[4]);
}

// Validate the public record before offering a deposit or using the amounts
// in a receipt. Canonical addresses matter even for a pending mint. Keep
// metadata parsing separate so it cannot affect payment accounting.
export function pumpRecord(data,launch,program) {
  const d=Uint8Array.from(data);
  const word=i=>read64(d,i);
  check(d.length===744 && word(0)===0x3148434e55414c4cn && d[10]===PUMP &&
    [1,2].includes(d[11]) && !d[9] && d[12]===6 && d[13]===9 && d[600]<=1);
  const a=pumpAddresses(launch,program);
  const eq=(i,k)=>key(d.slice(i,i+32)).equals(k);
  check(eq(16,a.mint) && eq(48,a.vault) && eq(80,a.auth) && a.bump===d[8] && a.mintBump===d[601]);
  const p=pumpParams(Object.fromEntries(fields.map((name,i)=>[name,word(608+i*8)])));
  const soft=word(208), hard=word(216), raised=word(256), start=word(184), end=word(192);
  check(soft>=10000000n && soft<=hard && hard<=p.maxGross && !word(232) && !word(240) &&
    start>=word(176) && start-word(176)<=2592000n && end-start>=86400n && end-start<=2592000n &&
    word(200)===end+172800n && (!d[600] || raised<=hard));
  const quote=pumpQuote(p,raised<hard?raised:hard);
  if(d[11]===2)check(raised>=soft && word(272)===quote.accepted && word(224)===quote.tokens &&
    word(280)>=end && word(280)<word(200) && eq(320,a.curve));
  else check(!word(272) && !word(224) && !word(280) && eq(320,PublicKey.default));
  return {params:p,quote};
}
