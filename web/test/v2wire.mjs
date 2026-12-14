// No provider or wallet extension. The input is a local unsigned v1 launch
// and its simulated state, also exercised against the Rust transaction SDK.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { TOKEN } from "../src/amm.js";
import { openLaunchPoolTx, readMint } from "../src/v2client.js";
import { buildV1, inspectV1, stampV1, partialSignV1, verifyV1, finishV1, base64V1 } from "../src/v2wire.js";
import { verifyLaunchSimulation } from "../src/v2simulation.js";
import { launchTerms, LSOL, SUPPLY } from "../src/v2launch.js";
import { V2_PROGRAM } from "../src/v2deployment.js";
import { wireFixture as fixture } from "./v2-wire-fixture.mjs";

const wire=Buffer.from(fixture.unsigned,"base64");
assert.equal(createHash("sha256").update(wire).digest("hex"),fixture.sha256);
const decoded=inspectV1(wire);
const payer=decoded.signerKeys[0], program=new PublicKey(V2_PROGRAM);
assert.equal(decoded.priorityFee,12000n);
assert.equal(decoded.loadedAccountsDataSizeLimit,64*1024*1024);
assert.equal(decoded.computeUnitLimit,600000);
assert.equal(decoded.signerKeys.length,4);
assert.equal(decoded.instructions.length,16);
assert.equal(decoded.message.length+256,wire.length);
assert(decoded.signatures.every(sig=>!sig.some(Boolean)));
assert.equal(base64V1(buildV1(payer,decoded.instructions,20000,600000)),fixture.unsigned);
assert.equal(inspectV1(buildV1(payer,decoded.instructions,1,600000)).priorityFee,1n);

const open=decoded.instructions[14], at=i=>open.keys[i].pubkey;
const complete={
  wire,lock:true,mint:at(3),
  pool:{program,address:at(1),auth:at(2),vaultA:at(5),vaultB:at(6)},
  position:{address:at(7),nft:at(8),nftAccount:at(9)},
  preview:{liquidity:decoded.instructions.at(-1).data.readBigUInt64LE(1),
    terms:launchTerms(open.data.readBigUInt64LE(56),open.data.readBigUInt64LE(8))},
};
function connection(mutate=()=>{}) {
  return {async simulateTransaction(tx,config) {
    assert.equal(base64V1(tx.serialize()),fixture.unsigned);
    assert.equal(config.replaceRecentBlockhash,true);
    assert.equal(config.sigVerify,false);
    assert.deepEqual(config.accounts.addresses,fixture.accounts.map(a=>a.key));
    const accounts=fixture.accounts.map(a=>{
      const data=Buffer.alloc(a.length);
      Buffer.from(a.data,"base64").copy(data);
      return {executable:false,owner:a.owner,data:[data.toString("base64"),"base64"]};
    });
    const result={context:{slot:fixture.slot},value:{err:null,unitsConsumed:fixture.units,accounts}};
    mutate(result);
    return result;
  }};
}
const verified=await verifyLaunchSimulation(connection(),complete,payer);
assert.deepEqual(verified,{slot:fixture.slot,units:fixture.units,supply:SUPPLY,
  liquidity:complete.preview.liquidity,locked:complete.preview.liquidity});
for (const change of [
  r=>r.value.err="refused",
  r=>r.value.accounts.pop(),
  r=>r.value.unitsConsumed=600001,
  r=>r.context.slot=-1,
  r=>r.value.accounts[1].owner=TOKEN.toBase58(),
  ...[0,176,64,64,80,36,64,64,65].map((offset,i)=>r=>{
    const a=r.value.accounts[i],bytes=Buffer.from(a.data[0],"base64");
    bytes[offset]^=1;
    a.data[0]=bytes.toString("base64");
  }),
]) await assert.rejects(()=>verifyLaunchSimulation(connection(change),complete,payer),/simulat/i);

for (const mutate of [
  b=>b[0]=128,b=>b[1]=13,b=>b[2]=4,b=>b[3]=20,b=>b[4]=1,b=>b[4]=2,b=>b[4]=32,
  b=>b[40]=65,b=>b[41]=65,b=>b.copy(b,74,42,74),
  b=>b[634]=0,b=>b[634]=18,b=>b[637]=255,b=>b[698]=18,
]) {
  const bad=Buffer.from(wire);
  mutate(bad);
  assert.throws(()=>inspectV1(bad),/Invalid/);
}
assert.throws(()=>inspectV1(wire.subarray(0,-1)),/Invalid/);
assert.throws(()=>inspectV1(Buffer.concat([wire,Buffer.alloc(1)])),/Invalid/);
const large=n=>new TransactionInstruction({programId:PublicKey.default,keys:[],data:Buffer.alloc(n)});
assert.equal(buildV1(payer,[large(3906)]).length,4096);
assert.throws(()=>buildV1(payer,[large(3907)]),/4,096/);
assert.throws(()=>buildV1(payer,Array(65).fill(large(1))),/Invalid/);
assert.throws(()=>buildV1(payer,[large(1)],-1),/priority/);
assert.throws(()=>buildV1(payer,[large(1)],1,1400001),/compute/);
assert.throws(()=>buildV1(payer,[ComputeBudgetProgram.setComputeUnitLimit({units:1000})]),/budget/);
assert.throws(()=>stampV1(wire,PublicKey.default),/blockhash/);

// The builder reads the pinned quote mint and clock. The new mint does not
// exist yet and must never cause an account read.
const lsol=Buffer.alloc(82), clock=Buffer.alloc(40);
lsol[44]=9;
lsol[45]=1;
lsol.writeBigUInt64LE(456n,36);
const quote={owner:TOKEN,data:lsol};
const chain={
  getMinimumBalanceForRentExemption:async()=>3000000,
  getMultipleAccountsInfo:async keys=>{
    assert.equal(keys.length,2);
    assert(keys[0].equals(LSOL));
    return [quote,{owner:new PublicKey("Sysvar1111111111111111111111111111111111111"),data:clock}];
  },
};
assert.equal(readMint(LSOL,quote,0n).supply,456n);
const terms=complete.preview.terms;
const built=await openLaunchPoolTx(chain,program,payer,at(3),LSOL,terms);
assert.equal(built.preview.reserveA,SUPPLY);
assert.equal(built.preview.reserveB,0n);
await assert.rejects(()=>openLaunchPoolTx(chain,program,payer,at(3),payer,terms),/pinned/);
await assert.rejects(()=>openLaunchPoolTx(chain,program,payer,at(3),LSOL,{...terms,sendB:1n}),/terms/);
lsol[46]=1;
await assert.rejects(()=>openLaunchPoolTx(chain,program,payer,at(3),LSOL,terms),/settings/);
lsol[46]=0;

// Independent, ephemeral wallet. Reject unstamped, reshaped, partially
// signed and mutated packets without logging any signer material.
const wallet=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
const user=new PublicKey(new Uint8Array(await crypto.subtle.exportKey("raw",wallet.publicKey)));
const extra=Keypair.generate();
const ix=new TransactionInstruction({programId:program,keys:[
  {pubkey:extra.publicKey,isSigner:true,isWritable:false},
  {pubkey:LSOL,isSigner:false,isWritable:false},
  {pubkey:LSOL,isSigner:false,isWritable:true},
],data:Buffer.from([2,7])});
const raw=buildV1(user,[ix],0,100000);
assert.equal(raw[2],1);
assert(inspectV1(raw).instructions[0].keys[1].isWritable);
await assert.rejects(()=>partialSignV1(raw,[extra]),/blockhash/);
const stamped=stampV1(raw,LSOL.toBase58());
assert.equal(inspectV1(raw).blockhash,PublicKey.default.toBase58());
await assert.rejects(()=>partialSignV1(stamped,[{publicKey:user}]),/signer/);
await assert.rejects(()=>partialSignV1(stamped,[extra,extra]),/signer/);
const partial=await partialSignV1(stamped,[extra]);
assert.throws(()=>stampV1(partial,LSOL),/signed/);
await assert.rejects(()=>verifyV1(partial,partial),/signature/);
const {message}=inspectV1(partial), signed=Uint8Array.from(partial);
signed.set(new Uint8Array(await crypto.subtle.sign("Ed25519",wallet.privateKey,message)),message.length);
const verifiedBytes=await verifyV1(partial,signed);
const payerFirst=Uint8Array.from(stamped);
payerFirst.set(signed.slice(message.length,message.length+64),message.length);
assert.deepEqual(await finishV1(stamped,payerFirst,[extra]),verifiedBytes);
await assert.rejects(()=>finishV1(stamped,signed,[extra]),/changed|invalid/);
await assert.rejects(()=>finishV1(stamped,stamped,[extra]),/changed|invalid/);
assert(Buffer.from(verifiedBytes).equals(Buffer.from(signed)));
for (const offset of [8,message.length,message.length+64]) {
  const bad=Uint8Array.from(signed);
  bad[offset]^=1;
  await assert.rejects(()=>verifyV1(partial,bad),/message|signature/);
}
console.log("Solana v1 Rust fixture, launch simulation, signature and wire bounds checks passed");
