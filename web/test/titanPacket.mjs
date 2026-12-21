// Deterministic instructions and a disposable in-memory signer only.
import assert from "node:assert/strict";
import { AddressLookupTableProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { ataOf, TOKEN, TOKEN_2022, WSOL } from "../src/amm.js";
import { LIGHTHOUSE } from "../src/swapWallet.js";
import { PLACEHOLDER, packet, readTables } from "../src/routePacket.js";
import { jupiterPacket } from "../src/routeRelay.js";
import { readQuote } from "../src/quotePacket.js";
import { bindTitan, decodeTitan, TITAN, titanInstructions } from "../src/titanPacket.js";
import { titanPacket } from "../src/titanRelay.js";
import rpc from "../api/rpc.js";
import { address } from "./accounts.mjs";
import { titanFixture } from "./titanFixture.mjs";

const from=String(WSOL), to=String(address(22)), amount=2000000n, out=2500001n, slip=50;
const args={from,to,amount,slip};
function fixture() { return readQuote(titanFixture({...args,out}),args,decodeTitan); }
const {ix,min,info}=fixture();
const meta=(pubkey,isWritable=false)=>({pubkey,isWritable,isSigner:false});
const pda=(program,seed,...keys)=>PublicKey.findProgramAddressSync(
  [Buffer.from(seed),...keys.map(k=>k.toBuffer())],program)[0];
const payer=address(1);
const decode=entry=>decodeTitan(entry,PLACEHOLDER);

assert.equal(info.version,3);
assert.equal(info.min,2487501n);
assert.equal(info.steps[0].label,"Raydium");
assert.equal(info.steps[0].inputMint,from);
assert.equal(info.steps[0].outputMint,to);
assert.equal(info.steps[0].pool,String(ix.keys[17].pubkey));
assert.throws(()=>bindTitan(ix,payer,min-1n));
assert.throws(()=>bindTitan(ix,payer,out+1n));
assert.throws(()=>titanInstructions(PLACEHOLDER,ix,1));
const bound=bindTitan(ix,payer,min);
assert.equal(decodeTitan(bound,payer).out,min);
assert.equal(decodeTitan(bound,payer).slip,0);
assert.equal(decode(ix).out,out);
assert(!bound.keys.some(k=>k.pubkey.equals(PLACEHOLDER)));
assert.throws(()=>titanInstructions(payer,bound,1000001));
assert.throws(()=>titanInstructions(payer,bound,-1));
for(const mutate of [
  x=>x.programId=address(42), x=>x.keys.pop(), x=>x.keys.push(meta(address(41))),
  x=>x.keys[0].isSigner=false, x=>x.keys[1].isSigner=false, x=>x.keys[2].isSigner=true,
  x=>x.keys[3].isWritable=false, x=>x.keys[14].isWritable=true, x=>x.keys[17].isWritable=false,
  x=>x.keys[17].pubkey=payer, x=>x.keys[19].pubkey=x.keys[3].pubkey,
  x=>x.keys[20].pubkey=PLACEHOLDER, x=>x.keys[24].isWritable=true,
  x=>x.data=x.data.subarray(0,35), x=>x.data=Buffer.concat([x.data,Buffer.alloc(1)]),
  x=>x.data.fill(0,2,10), x=>x.data.fill(0,10,18), x=>x.data.writeUInt16LE(5001,18),
  x=>x.data[1]=16, x=>x.data[1]=3, x=>x.data.writeUInt32LE(999999999,31),
  ...[0,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35].map(i=>x=>x.data[i]^=1),
  ...[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,18,21,22,23,24].map(i=>x=>x.keys[i].pubkey=address(70)),
]) {
  const copy=fixture().ix;
  mutate(copy);
  assert.throws(()=>bindTitan(copy,payer,min),String(mutate));
}
const guard=fixture().ix;
guard.keys.push(meta(new PublicKey("jitodontfronttitansLifi11111111111111111111")));
decode(guard);
guard.keys.at(-1).isWritable=true;
assert.throws(()=>decode(guard));

// Raydium CP has a distinct program for each token and PDA-bound vaults.
const cp=fixture().ix;
const cpProgram=new PublicKey("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
const clProgram=new PublicKey("CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK");
const whirl=new PublicKey("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
const dlmm=new PublicKey("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo");
const pro=new PublicKey("dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n");
const proAuth=new PublicKey("FSUXyUKbTJ4A5Ccz5M6Uo4J2myc3RsDKTPU9vZwyeXru");
const memo=meta(new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"));
const pool=address(23), mint=new PublicKey(to);
const atlas=cp.keys[2], src=cp.keys[12];
cp.keys[4]=meta(ataOf(PLACEHOLDER,mint,TOKEN_2022),true);
const dest=cp.keys[13]=meta(ataOf(atlas.pubkey,mint,TOKEN_2022),true);
cp.data[28]=10; cp.data[35]=14;
cp.keys.splice(16,9,atlas,meta(pda(cpProgram,"vault_and_lp_mint_auth_seed")),meta(address(24)),
  meta(pool,true),src,dest,meta(pda(cpProgram,"pool_vault",pool,WSOL),true),
  meta(pda(cpProgram,"pool_vault",pool,mint),true),meta(TOKEN),meta(TOKEN_2022),
  meta(WSOL),meta(mint),meta(pda(cpProgram,"observation",pool),true),meta(cpProgram));
assert.equal(decode(cp).steps[0].label,"Raydium CP");
assert(decode(cp).output.program.equals(TOKEN_2022));
cp.keys[22].pubkey=address(25);
assert.throws(()=>decode(cp));

const write=n=>meta(address(n),true);
for(const [tag,direction,label,leg] of [
  [1,0,"Raydium CLMM",[atlas,meta(address(24)),write(25),src,dest,write(26),write(27),write(28),
    meta(TOKEN),meta(TOKEN_2022),memo,meta(WSOL),meta(mint),write(29),write(30),meta(clProgram)]],
  [2,1,"Whirlpool",[meta(TOKEN),meta(TOKEN_2022),memo,atlas,write(25),meta(WSOL),meta(mint),
    src,write(26),dest,write(27),write(28),write(29),write(30),write(31),meta(whirl)]],
  [104,null,"Meteora DLMM Pro",[write(25),meta(proAuth),meta(pro),write(26),write(27),src,dest,meta(pro),
    meta(WSOL),meta(mint),write(28),atlas,meta(TOKEN),meta(TOKEN_2022),memo,
    meta(pda(pro,"__event_authority")),meta(pro),write(29),meta(pro)]],
  [3,null,"Meteora DLMM",[write(25),meta(dlmm),write(26),write(27),src,dest,meta(WSOL),meta(mint),
    write(28),meta(dlmm),atlas,meta(TOKEN),meta(TOKEN_2022),memo,meta(pda(dlmm,"__event_authority")),
    meta(dlmm),write(29),write(30),meta(dlmm)]],
]) {
  const x=fixture().ix;
  x.keys=[...cp.keys.slice(0,16),...leg];
  x.data=Buffer.concat([x.data.subarray(0,28),Buffer.from(direction===null?[tag]:[tag,direction]),x.data.subarray(29)]);
  x.data[x.data.length-1]=leg.length;
  assert.equal(decode(x).steps[0].label,label);
  if(direction!==null) {
    x.data[29]^=1;
    assert.throws(()=>decode(x));
    x.data[29]^=1;
  }
  x.keys.at(-1).pubkey=address(62);
  assert.throws(()=>decode(x));
}

// Split amounts are fractions of the available amount, not total bps.
const split=fixture().ix;
split.data=Buffer.concat([split.data,split.data.subarray(28)]);
split.data[24]=2;
split.data.writeUInt32LE(450000000,31);
split.keys.push(...split.keys.slice(16));
assert.throws(()=>decode(split)); // same pool repeated
split.keys[26]=write(26);
assert.equal(decode(split).steps.length,2);
split.data.writeUInt32LE(1000000000,31);
assert.throws(()=>decode(split)); // full source already consumed

const two=fixture().ix;
const middle=new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const transit=meta(ataOf(atlas.pubkey,middle,TOKEN),true);
two.data=Buffer.concat([two.data,two.data.subarray(28)]);
two.data[20]=3; two.data[24]=2; two.data[30]=2; two.data[37]=2;
two.keys.splice(14,2,transit,meta(WSOL),meta(mint),meta(middle));
two.keys.push(...two.keys.slice(18));
two.keys[24]=transit; two.keys[28]=write(26); two.keys[32]=transit;
assert.equal(decode(two).via,String(middle));
two.keys[14]=meta(ataOf(atlas.pubkey,address(58),TOKEN),true);
two.keys[17]=meta(address(58)); two.keys[24]=two.keys[32]=two.keys[14];
assert.throws(()=>decode(two)); // unapproved bridge

// Independent server validation after v0 table resolution and wallet edits.
const signer=Keypair.generate(), wallet=signer.publicKey, blockhash=String(address(34));
const order=bindTitan(ix,wallet,min), instructions=titanInstructions(wallet,order,5000);
const opts={encoding:"base64",commitment:"confirmed",replaceRecentBlockhash:true,sigVerify:false,
  accounts:{encoding:"base64",addresses:[wallet,order.keys[3].pubkey,order.keys[4].pubkey].map(String)}};
const bytes=(list,tables=[],signed=false)=>{
  const tx=packet(wallet,list,tables,blockhash);
  if(signed) tx.sign([signer]);
  return Buffer.from(tx.serialize()).toString("base64");
};
const tx=bytes(instructions);
assert(await titanPacket([tx,opts],true));
assert(!await jupiterPacket([tx,opts],true));
assert(!await titanPacket([tx,opts],false));
assert(!await titanPacket([tx,{...opts,sigVerify:true}],true));
assert(!await titanPacket([tx,{...opts,accounts:{...opts.accounts,addresses:[from,to,String(wallet)]}}],true));
const extra=SystemProgram.transfer({fromPubkey:wallet,toPubkey:address(65),lamports:1});
assert(!await titanPacket([bytes([...instructions,extra]),opts],true));
assert(!await titanPacket([bytes([...instructions,order]),opts],true));
const phantom=new TransactionInstruction({programId:new PublicKey(LIGHTHOUSE),keys:[meta(wallet)],
  data:Buffer.from("060503009e18700f000000000403000001000000000000000000","hex")});
assert(await titanPacket([bytes([...instructions,phantom]),opts],true));
const signed=bytes([...instructions,phantom],[],true);
assert(await titanPacket([signed,{encoding:"base64"}],false));
assert(!await titanPacket([signed,opts],true));
const corrupt=Buffer.from(signed,"base64"); corrupt[40]^=1;
assert(!await titanPacket([corrupt.toString("base64"),{encoding:"base64"}],false));
phantom.data[0]=255;
assert(!await titanPacket([bytes([...instructions,phantom]),opts],true));

const tableId=address(72), tableOwner=AddressLookupTableProgram.programId;
const rows=[order.keys[4].pubkey,order.keys[15].pubkey,order.keys[17].pubkey];
const data=Buffer.alloc(56+rows.length*32);
data.writeUInt32LE(1,0); data.writeBigUInt64LE((1n<<64n)-1n,4);
rows.forEach((key,i)=>data.set(key.toBytes(),56+32*i));
const tables=readTables([tableId],[{data,owner:tableOwner,executable:false}]);
const read=async keys=>{
  assert.deepEqual(keys,[String(tableId)]);
  return [{data:[data.toString("base64"),"base64"],owner:String(tableOwner),executable:false}];
};
const compressed=bytes(instructions,tables);
assert(await titanPacket([compressed,opts],true,read));
data.set(address(57).toBytes(),56);
assert(!await titanPacket([compressed,opts],true,read));
data.set(rows[0].toBytes(),56); data.writeBigUInt64LE(0n,4);
assert(!await titanPacket([compressed,opts],true,read));
// With no configured provider the public relay refuses Titan packets
// without even making an RPC call. Never issue a network request in tests.
const savedFetch=globalThis.fetch;
let calls=0;
globalThis.fetch=async (_url,{body})=>{
  calls++;
  const {id,method,params}=JSON.parse(body);
  if(method==="sendTransaction") assert.equal(params[1].skipPreflight,false);
  return new Response(JSON.stringify({jsonrpc:"2.0",id,result:"accepted"}));
};
const request=async (method,params)=>{
  let result;
  await rpc({method:"POST",headers:{"content-type":"application/json"},body:{id:1,method,params}},{
    setHeader(){return this;},status(){return this;},json(v){result=v;},send(v){result=JSON.parse(v);}
  });
  return result;
};
const sim=()=>request("simulateTransaction",[tx,opts]);
const submit=()=>request("sendTransaction",[signed,{encoding:"base64",skipPreflight:true}]);
try {
  delete process.env.TITAN_ENABLED;
  delete process.env.TITAN_API_KEY;
  assert.equal((await sim()).error.code,-32601);
  process.env.TITAN_ENABLED="true";
  assert.equal((await submit()).error.code,-32601);
  process.env.TITAN_ENABLED="false";
  process.env.TITAN_API_KEY="offline-fixture";
  assert.equal((await sim()).error.code,-32601);
  assert.equal(calls,0);
  process.env.TITAN_ENABLED="true";
  assert.equal((await sim()).result,"accepted");
  assert.equal((await submit()).result,"accepted");
  assert.equal(calls,2);
} finally {
  globalThis.fetch=savedFetch;
  delete process.env.TITAN_ENABLED;
  delete process.env.TITAN_API_KEY;
}
console.log("Titan v3 exact-in, venues, split, bridge, wallet, relay, configuration and ALT checks passed");
