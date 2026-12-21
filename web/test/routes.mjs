// Offline fixtures only. No wallet, RPC, or Jupiter service.
import { Keypair,VersionedTransaction } from "@solana/web3.js";
import { LIGHTHOUSE } from "../src/swapWallet.js";
import assert from "node:assert/strict";
import { AddressLookupTableProgram, PublicKey, SystemProgram, TransactionMessage, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { address,owner } from "./accounts.mjs";
import { TOKEN, TOKEN_2022, WSOL, ataOf, createAtaIx } from "../src/amm.js";
import { tightenJupiterMinimum, jupiterRoute, buildJupiter, verifyJupiter, createJupiter, viaStakeV2, buildStakeV2 } from "../src/routes.js";
import { packet, PLACEHOLDER, JUPITER, decodeRoute, readTables } from "../src/routePacket.js";
import { jupiterPacket } from "../src/routeRelay.js";
import { V2_GENESIS, V2_PROGRAM } from "../src/v2deployment.js";
import * as sp from "../src/stakepool.js";
import handler from "../api/jupiter.js";

const key = k => k.toBase58();
const input = WSOL, output = address(26), payer = owner;
const from = key(input), to = key(output);
const amount = 100000000n, out = 7424625108n, slip = 50;
const min = 7387501983n;
const pair = {decIn:9,decOut:6,progIn:TOKEN,progOut:TOKEN_2022};
const DAMM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";
const src = ataOf(PLACEHOLDER,input,TOKEN), dest = ataOf(PLACEHOLDER,output,TOKEN_2022);
const pool = address(28);
const keys = [PLACEHOLDER,src,dest,input,output,TOKEN,TOKEN_2022,JUPITER,
  "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf", JUPITER,
  DAMM,address(27),pool,src,dest,address(29),address(30),output,input,PLACEHOLDER,
  TOKEN_2022,TOKEN,DAMM,address(31),DAMM,JUPITER];
const raw = {
  inputMint:from,outputMint:to,inAmount:String(amount),outAmount:String(out),
  otherAmountThreshold:String(min),slippageBps:slip,priceImpactPct:"0.03712",tables:[],
  routePlan:[{bps:10000,swapInfo:{ammKey:key(pool),label:"Meteora DAMM v2",inputMint:from,outputMint:to,
    inAmount:String(amount),outAmount:String(out)}}],
  swapInstruction:{
    programId:key(JUPITER),
    data:Buffer.from("bb64facc31c4af1400e1f50500000000d4c98aba01000000320000000000010000006c10270001","hex").toString("base64"),
    accounts:keys.map((k,i)=>({pubkey:String(k),isSigner:i===0,isWritable:[1,2,12,13,14,15,16].includes(i)})),
  }
};
const request = {from,to,amount,slip};
const parse = (v,started=Date.now()) => jupiterRoute(v,request,pair,started);
const best = parse(raw);
assert.equal(best.min,min);
assert.equal(best.impact,.03712);
assert.equal(best.label,"Meteora DAMM v2");
assert.equal(best.via,null);
for (const change of [
  r => r.inputMint=to, r=>r.outputMint=from, r=>r.slippageBps++,
  r => r.inAmount="0", r=>r.outAmount="18446744073709551616", r=>r.otherAmountThreshold=String(min-1n),
  r => r.priceImpactPct="NaN", r=>r.swapInstruction.programId=key(TOKEN),
  r => r.routePlan[0].swapInfo.label="Something else",r=>r.routePlan[0].swapInfo.inAmount="1",
  r => r.routePlan[0].bps--,r=>r.swapInstruction.accounts[14].pubkey=key(payer),
  r => r.swapInstruction.accounts[12].isSigner=true,r=>r.swapInstruction.accounts[2].pubkey=key(payer),
  r => r.swapInstruction.accounts[10].pubkey=key(payer), r=>r.swapInstruction.accounts[9].pubkey=key(TOKEN),
  r => r.tables=[from,to,from,to,from],
  ...[0,8,16,24,26,28,30,34,35,38].map(i=>r=>{
    const d = Buffer.from(r.swapInstruction.data,"base64"); d[i] ^= 1;
    r.swapInstruction.data = d.toString("base64");
  }),
]) {
  const changed = structuredClone(raw);
  change(changed);
  assert.throws(()=>parse(changed));
}

const mint = (program,decimals) => {
  const data = Buffer.alloc(82);
  data[44]=decimals; data[45]=1;
  return {data,owner:program,executable:false};
};
const tokenAccount = (n) => {
  const d = Buffer.alloc(165);
  d.set(output.toBytes(),0); d.set(payer.toBytes(),32); d[108]=1; d.writeBigUInt64LE(n,64);
  return {lamports:2039280,owner:key(TOKEN_2022),executable:false,data:[d.toString("base64"),"base64"]};
};
const mints = [mint(TOKEN,9),mint(TOKEN_2022,6)];
const q = {best,amount,out,min,...pair};
const quoteAccount = {lamports:400000000};
let receipt = min;
let simulated, options;
const connection = {
  getGenesisHash:async()=>V2_GENESIS,
  getMultipleAccountsInfo:async keys => [...mints,quoteAccount,null,null].slice(0,keys.length),
  simulateTransaction:async (tx,c) => {
    simulated=tx;
    options={...c,encoding:"base64"};
    const balance=quoteAccount.lamports-Number(amount)-5000-13000-2039280;
    return {value:{err:null,accounts:[{lamports:balance},null,tokenAccount(receipt)]}};
  },
};
const closed={lamports:0,space:0,owner:"11111111111111111111111111111111",executable:false,data:["","base64"]};
const closeResult=(row,extra=0)=>({...connection,simulateTransaction:async (...args)=>{
  const result=await connection.simulateTransaction(...args);
  result.value.accounts[1]=row;
  result.value.accounts[0].lamports+=extra;
  return result;
}});
await buildJupiter(closeResult(closed),payer,q,20000);
for(const edit of [{space:1},{owner:from},{executable:true},{lamports:1},{data:["AA==","base64"]},{data:["","json"]}]){
  await assert.rejects(buildJupiter(closeResult({...closed,...edit}),payer,q,20000));
}
await assert.rejects(buildJupiter(closeResult(closed,-1),payer,q,20000));
// Treasury can raise the minimum, never lower it or extend the quote lifetime.
assert.throws(()=>tightenJupiterMinimum(best,min-1n));
assert.throws(()=>tightenJupiterMinimum(best,out+1n));
const stronger=tightenJupiterMinimum(best,min+1n);
assert.equal(stronger.expires,best.expires);
const strict={...q,best:stronger,min:stronger.min};
await assert.rejects(buildJupiter(connection,payer,strict,20000));
receipt=min+1n;
const constrained=await buildJupiter(connection,payer,strict,20000);
const order=TransactionMessage.decompile(constrained.tx.message).instructions.find(x=>x.programId.equals(JUPITER));
assert.equal(decodeRoute(order,payer).out,min+1n);
assert.equal(decodeRoute(order,payer).slip,0);
receipt=min;
const built=await buildJupiter(connection,payer,q,20000);
assert.equal(built.tx,simulated);
const bytes = tx => Buffer.from(tx.serialize()).toString("base64");
assert(await jupiterPacket([bytes(simulated),options],true));
assert(!await jupiterPacket([bytes(simulated),options],false));
assert(!await jupiterPacket([bytes(simulated),{...options,extra:true}],true));
assert(!await jupiterPacket([bytes(simulated),{...options,accounts:{...options.accounts,addresses:[from,to,to]}}],true));
const instructions = TransactionMessage.decompile(simulated.message).instructions;
const swap = instructions.find(ix=>ix.programId.equals(JUPITER));
const parsed = decodeRoute(swap,payer);
assert.equal(parsed.amount,amount);
assert.equal(parsed.out,min);
assert.equal(parsed.slip,0);
assert(parsed.input.account.equals(ataOf(payer,input,TOKEN)));
assert(parsed.output.account.equals(ataOf(payer,output,TOKEN_2022)));
assert(!swap.keys.some(k=>k.pubkey.equals(PLACEHOLDER)));
const withTransfer = packet(payer,[...instructions,SystemProgram.transfer({fromPubkey:payer,
  toPubkey:address(35),lamports:1})],[],PublicKey.default.toBase58());
assert(!await jupiterPacket([bytes(withTransfer),options],true));
// Simulate Vercel's independent lookup-table read. A substituted address,
// expired table, or a transaction with an extra instruction cannot pass.
const altId = address(71);
const loaded = [output, input, pool, address(29), address(30), parsed.output.account];
const tableData = Buffer.alloc(56+32*loaded.length);
tableData.writeUInt32LE(1,0);
tableData.writeBigUInt64LE((1n<<64n)-1n,4);
loaded.forEach((k,i)=>tableData.set(k.toBytes(),56+i*32));
const altOwner = AddressLookupTableProgram.programId;
const alt = readTables([altId],[{data:tableData,owner:altOwner,executable:false}]);
const versioned = packet(payer,instructions,alt,PublicKey.default.toBase58());
assert.equal(versioned.message.addressTableLookups.length,1);
const resolved=async keys=>{
  assert.deepEqual(keys,[key(altId)]);
  return [{data:[tableData.toString("base64"),"base64"],owner:key(altOwner),executable:false}];
};
assert(await jupiterPacket([bytes(versioned),options],true,resolved));
tableData.set(address(72).toBytes(),56+32*5);
assert(!await jupiterPacket([bytes(versioned),options],true,resolved));
tableData.set(parsed.output.account.toBytes(),56+32*5);
tableData.writeBigUInt64LE(0n,4);
assert(!await jupiterPacket([bytes(versioned),options],true,resolved));
const changed = simulated.serialize();
changed[90] ^= 1;
await assert.rejects(verifyJupiter(simulated,changed),/changed/);
await assert.rejects(verifyJupiter(simulated,simulated.serialize()));
receipt=min-1n;
await assert.rejects(buildJupiter(connection,payer,q,20000));
receipt=min;
await assert.rejects(buildJupiter(connection,payer,{...q,min:min-1n},20000));
await assert.rejects(buildJupiter(connection,payer,{...q,best:parse(raw,Date.now()-31000)},20000));
await assert.rejects(buildJupiter({...connection,getGenesisHash:async()=>"other"},payer,q,20000));

// Raydium constant product with a Token-2022 output. Check the exact
// vault and observation accounts on both sides of the public relay.
const cpProgram=new PublicKey("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
const pda=(seed,...ks)=>PublicKey.findProgramAddressSync([Buffer.from(seed),...ks.map(k=>k.toBuffer())],cpProgram)[0];
const cpRaw=structuredClone(raw);
cpRaw.routePlan[0].swapInfo.label="Raydium CP";
const cpBytes=Buffer.from(raw.swapInstruction.data,"base64");
cpBytes[34]=46;
cpRaw.swapInstruction.data=cpBytes.toString("base64");
cpRaw.swapInstruction.accounts=raw.swapInstruction.accounts.slice(0,10).concat([
  cpProgram,PLACEHOLDER,pda("vault_and_lp_mint_auth_seed"),address(51),pool,src,dest,
  pda("pool_vault",pool,input),pda("pool_vault",pool,output),TOKEN,TOKEN_2022,input,output,pda("observation",pool)
].map((k,i)=>({pubkey:key(k),isSigner:i===1,isWritable:[4,5,6,7,8,13].includes(i)})));
const cpRoute=parse(cpRaw);
assert.equal(cpRoute.label,"Raydium CP");
const cpBuilt=await buildJupiter(connection,payer,{...q,best:cpRoute},20000);
assert(await jupiterPacket([bytes(cpBuilt.tx),options],true));
// The client and relay should both preserve a wallet-added assertion.
// A failing output check must still prevent submission after the edit.
const phantom=Keypair.generate();
const walletConnection={...connection,simulateTransaction:async(...args)=>{
  const result=await connection.simulateTransaction(...args);
  const data=result.value.accounts[2].data;
  const d=Buffer.from(data[0],"base64");
  d.set(phantom.publicKey.toBytes(),32);
  data[0]=d.toString("base64");
  return result;
}};
const fresh=await buildJupiter(walletConnection,phantom.publicKey,{...q,best:parse(cpRaw)},20000);
fresh.tx.message.recentBlockhash=key(address(64));
const walletEdit=(tag,level=4)=>{
  const draft=TransactionMessage.decompile(fresh.tx.message);
  draft.instructions.push(new TransactionInstruction({programId:new PublicKey(LIGHTHOUSE),
    keys:[{pubkey:phantom.publicKey,isSigner:false,isWritable:false}],
    data:Buffer.from([tag,level,...Buffer.from("03009e18700f000000000403000001000000000000000000","hex")])}));
  const signed=new VersionedTransaction(draft.compileToV0Message());
  signed.sign([phantom]);
  return signed;
};
const signedSwap=walletEdit(6,5), submitOptions={encoding:"base64",skipPreflight:false};
const approved=await verifyJupiter(fresh.tx,signedSwap.serialize());
assert.deepEqual(approved,signedSwap.serialize());
const clock=Date.now;
try {
  Date.now=()=>clock()+31000;
  assert.throws(fresh.ensureCurrent,/fresh Jupiter/);
  await assert.rejects(verifyJupiter(fresh.tx,signedSwap.serialize()),/fresh Jupiter/);
} finally { Date.now=clock; }
assert.deepEqual(simulated.message.serialize(),signedSwap.message.serialize());
assert(await jupiterPacket([bytes(simulated),options],true));
assert(await jupiterPacket([bytes(signedSwap),submitOptions],false));
receipt=min-1n;
await assert.rejects(verifyJupiter(fresh.tx,signedSwap.serialize()));
receipt=min;
await assert.rejects(verifyJupiter(fresh.tx,walletEdit(0).serialize()),/Lighthouse/);
assert(!await jupiterPacket([bytes(walletEdit(0)),submitOptions],false));
// The same ALT slots can be ordered differently by the wallet. Re-index
// the compiled calls to retain their resolved accounts, including guards.
{
  tableData.writeBigUInt64LE((1n<<64n)-1n,4);
  const tables=[key(altId)];
  const connectionWithAlt={...walletConnection,getMultipleAccountsInfo:async ()=>
    [...mints,quoteAccount,null,null,{data:tableData,owner:altOwner,executable:false}]};
  const original=(await buildJupiter(connectionWithAlt,phantom.publicKey,
    {...q,best:parse({...raw,tables})},20000)).tx;
  original.message.recentBlockhash=key(address(64));
  const guard=TransactionMessage.decompile(signedSwap.message).instructions.at(-1);
  const rebuild=(remap=true)=>{
    const msg=TransactionMessage.decompile(original.message,{addressLookupTableAccounts:alt});
    msg.instructions.push(guard);
    const v0=msg.compileToV0Message(alt);
    const lookup=v0.addressTableLookups[0];
    const start=v0.staticAccountKeys.length, end=start+lookup.writableIndexes.length;
    assert(end-start>=2);
    lookup.writableIndexes.reverse();
    if(remap) for(const call of v0.compiledInstructions) {
      call.accountKeyIndexes=call.accountKeyIndexes.map(i=>i>=start&&i<end?start+end-1-i:i);
    }
    const tx=new VersionedTransaction(v0);
    tx.sign([phantom]);
    return tx;
  };
  const reordered=rebuild();
  assert.deepEqual(await verifyJupiter(original,reordered.serialize()),reordered.serialize());
  assert.deepEqual(simulated.message.serialize(),reordered.message.serialize());
  assert(await jupiterPacket([bytes(simulated),options],true,resolved));
  assert(await jupiterPacket([bytes(reordered),submitOptions],false,resolved));
  await assert.rejects(verifyJupiter(original,rebuild(false).serialize()));
  const changedSlot=rebuild();
  changedSlot.message.addressTableLookups[0].writableIndexes[0]=240;
  changedSlot.sign([phantom]);
  await assert.rejects(verifyJupiter(original,changedSlot.serialize()),/lookup tables/);
  assert(!await jupiterPacket([bytes(changedSlot),submitOptions],false,resolved));
  const changedRole=rebuild();
  const roles=changedRole.message.addressTableLookups[0];
  roles.readonlyIndexes.push(roles.writableIndexes.pop());
  changedRole.sign([phantom]);
  await assert.rejects(verifyJupiter(original,changedRole.serialize()),/lookup tables/);
}
for(const index of [0,1,2,4,5,6,7,8,9,10,11,12,13]){
  const bad=structuredClone(cpRaw);
  bad.swapInstruction.accounts[10+index].pubkey=key(address(57));
  assert.throws(()=>parse(bad));
}
const extra=structuredClone(cpRaw);
extra.swapInstruction.accounts.push(raw.swapInstruction.accounts[1]);
assert.throws(()=>parse(extra));

// SPL-only layouts omit the mints in their venue accounts. The payer's
// input and output ATAs must still correspond to the quoted endpoints.
const splDest=ataOf(PLACEHOLDER,output,TOKEN);
for(const [tag,label,accounts,writable] of [
  [105,"Raydium",["675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",TOKEN,pool,
    "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1",address(29),address(30),src,splDest,PLACEHOLDER],[2,4,5,6,7]],
  [26,"Raydium CLMM",["CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",PLACEHOLDER,address(27),
    pool,src,splDest,address(29),address(30),address(31),TOKEN,address(32),JUPITER],[3,4,5,6,7,8,10]],
]){
  const candidate=structuredClone(raw);
  candidate.routePlan[0].swapInfo.label=label;
  const ix=candidate.swapInstruction, bytes=Buffer.from(ix.data,"base64");
  bytes[34]=tag;
  ix.data=bytes.toString("base64");
  ix.accounts=ix.accounts.slice(0,10).concat(accounts.map((k,i)=>({
    pubkey:String(k),isSigner:k===PLACEHOLDER,isWritable:writable.includes(i)
  })));
  ix.accounts[2].pubkey=key(splDest);
  ix.accounts[6].pubkey=key(TOKEN);
  const read=()=>jupiterRoute(candidate,request,{...pair,progOut:TOKEN},Date.now());
  assert.equal(read().label,label);
  ix.accounts[10+accounts.indexOf(splDest)].pubkey=key(dest);
  assert.throws(read);
}

const fetchOriginal = globalThis.fetch;
try {
  let calls=0, dexes, directOnly;
  globalThis.fetch=async (url,opts)=>{
    calls++;
    const u=new URL(url);dexes=u.searchParams.get("dexes");
    directOnly=u.searchParams.get("onlyDirectRoutes");
    assert.equal(u.origin+u.pathname,"https://api.jup.ag/swap/v2/build");
    assert.equal(u.searchParams.get("taker"),key(PLACEHOLDER));
    assert.equal(opts.redirect,"error");
    return Response.json({...raw,transactionVersion:0,swapMode:"ExactIn",otherInstructions:[],
      addressesByLookupTableAddress:{},setupInstructions:[{data:"ignored"}]});
  };
  const post=async (body,query) => handler({query,method:"POST",headers:{"content-type":"application/json"},body},
    {setHeader(){},status(code){this.code=code;return this},json(value){return [this.code,value]}});
  const body={inputMint:from,outputMint:to,amount:String(amount),slippageBps:slip};
  for (const change of [{amount:"0"},{amount:"-1"},{amount:"18446744073709551616"},{outputMint:from},
    {taker:key(payer)},{url:"another"},{slippageBps:0},{slippageBps:5001},{slippageBps:2.7}])
    assert.equal((await post({...body,...change}))[0],400);
  assert.equal(calls,0);
  assert.deepEqual(await post(body),[200,raw]);
  assert.equal(directOnly,null);
  assert.equal(dexes,"Raydium CP,Raydium CLMM,Raydium,Meteora DAMM v2,Meteora DLMM,Whirlpool");
  assert.deepEqual(await post(body,{venue:"direct"}),[200,raw]);
  assert.equal(directOnly,"true");
  assert.equal(dexes,"Raydium CP,Raydium CLMM,Raydium,Meteora DAMM v2,Meteora DLMM");
  assert.equal((await post(body,{venue:"custom"}))[0],400);
  assert.deepEqual(await post(body,{venue:"damm"}),[200,raw]);
  assert.equal(dexes,"Meteora DAMM v2");
  globalThis.fetch=async()=>{throw Error("upstream details");};
  assert.deepEqual(await post(body),[502,{error:"Quote unavailable"}]);

  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
  let resolveFirst;
  globalThis.fetch=()=>new Promise(resolve=>{resolveFirst=resolve;});
  const routes = createJupiter(()=>{});
  const query={connection,...request,enabled:true,payer};
  assert.equal(routes.read(query).status,"loading");
  await wait(10);
  const active=routes.read(query);
  assert.equal(active.decOut,6);
  assert.equal(routes.peek(connection,from,to).decIn,9);
  assert.equal(routes.peek(connection,to,from).decIn,undefined);
  await wait(420);
  globalThis.fetch=async()=>Response.json(raw);
  routes.read({...query,amount:1n});
  resolveFirst(Response.json(raw));
  await wait(5);
  assert.equal(routes.read({...query,amount:1n}).status,"loading");
  routes.read(query);
  await wait(450);
  assert.equal(routes.read(query).route.out,out);
  assert.equal(routes.read({...query,enabled:false}).status,"idle");
  routes.reset();
  const attempts=[];
  globalThis.fetch=async url=>{
    attempts.push(url);
    return Response.json(url.endsWith("?venue=damm")?raw:{...raw,routePlan:[{swapInfo:{label:"Whirlpool"}}]});
  };
  routes.read(query);
  await wait(10);
  routes.read(query);
  await wait(500);
  assert.equal(routes.read(query).route.label,"Meteora DAMM v2");
  assert.deepEqual(attempts,["/api/jupiter","/api/jupiter?venue=damm"]);
  routes.reset();
} finally { globalThis.fetch=fetchOriginal; }

// SOL → lSOL → v2, with the existing stake-pool and v2 recheck paths.
const lsol=address(36);
const data = Buffer.alloc(512);
data[0]=1;
for (const [offset,k] of [[130,address(37)],[162,lsol],[194,address(38)],[226,TOKEN]]) data.set(k.toBytes(),offset);
data.writeBigUInt64LE(1000000n,258);
data.writeBigUInt64LE(1000000n,266);
const stake=sp.parseStakePool(address(39),data);
const leg = {
  kind:"v2",aToB:true,p:{mintA:lsol,mintB:output,resA:amount*10n,virtA:0n},
  decIn:9,decOut:6,progIn:TOKEN,progOut:TOKEN_2022,out,
  q:{inputFee:0n,onInput:false,total:0n},
};
const [route]=viaStakeV2(from,to,amount,stake,()=>[leg]);
assert.equal(route.mid,99900000n);
assert.equal(route.via,key(lsol));
assert.equal(viaStakeV2(from,to,amount,stake,()=>[{...leg,p:{...leg.p,hooks:true}}]).length,0);
const reader = {getMultipleAccountsInfo:async()=>[{owner:sp.STAKE_POOL_PROGRAM,data},{owner:sp.STAKE_PROGRAM}]};
const second=async (rpc,user,review,priority)=>{
  assert.equal(review.amount,route.mid);
  assert.equal(review.min,min);
  assert.equal(review.best,leg);
  const accounts=[user, ...Array.from({length:6},(_,i)=>address(i+45)),ataOf(user,lsol,TOKEN)];
  const ix=new TransactionInstruction({programId:new PublicKey(V2_PROGRAM),data:Buffer.from([3]),
    keys:accounts.map(pubkey=>({pubkey,isSigner:pubkey.equals(user),isWritable:true}))});
  const tx=new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:300000}),
    ComputeBudgetProgram.setComputeUnitPrice({microLamports:priority}),createAtaIx(user,user,output,TOKEN_2022),ix);
  return {tx,signers:[]};
};
const combined=await buildStakeV2(reader,payer,{best:route,amount,min},20000,stake,second);
assert.equal(combined.tx.instructions.length,6);
assert(combined.tx.instructions[3].programId.equals(sp.STAKE_POOL_PROGRAM));
assert.equal(combined.tx.instructions[3].data[0],25);
assert.equal(combined.tx.instructions[3].data.readBigUInt64LE(1),amount);
assert.equal(combined.tx.instructions[3].data.readBigUInt64LE(9),route.mid);
data.writeBigUInt64LE(1100000n,258);
await assert.rejects(buildStakeV2(reader,payer,{best:route,amount,min},20000,stake,second));

console.log("Jupiter amounts, venue accounts, v0 packet, quote races, simulation bounds and lSOL → v2 passed.");
