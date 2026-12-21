// The browser rebinds the checked v3 instruction and measures wallet deltas.
// All accounts and blockhashes here are synthetic. No RPC or submission.
import assert from "node:assert/strict";
import { Keypair, TransactionMessage, VersionedTransaction, SystemProgram } from "@solana/web3.js";
import { address } from "./accounts.mjs";
import { TOKEN, WSOL, ataOf } from "../src/amm.js";
import { V2_GENESIS } from "../src/v2deployment.js";
import { buildExternal, buildJupiter, titanRoute, verifyExternal } from "../src/routes.js";
import { decodeTitan, TITAN } from "../src/titanPacket.js";
import { titanFixture } from "./titanFixture.mjs";

const signer=Keypair.generate(), wallet=signer.publicKey;
const mint=decimals=>{
  const data=Buffer.alloc(82);
  data[44]=decimals;data[45]=1;
  return {owner:TOKEN,data,executable:false};
};
const token=(m,n,sim=false)=>{
  const data=Buffer.alloc(165);
  data.set(m.toBuffer());data.set(wallet.toBuffer(),32);
  data.writeBigUInt64LE(n,64);data[108]=1;
  return {owner:String(TOKEN),data:sim?[data.toString("base64"),"base64"]:data,
    lamports:2039280+(m.equals(WSOL)?Number(n):0),executable:false};
};

for (const [input,output] of [[WSOL,address(25)],[address(25),WSOL],[address(25),address(26)]]) {
  const nativeIn=input.equals(WSOL),nativeOut=output.equals(WSOL);
  const terms={from:String(input),to:String(output),amount:1000000n,out:4100799n,slip:50};
  const pair={decIn:nativeIn?9:6,decOut:nativeOut?9:6,progIn:TOKEN,progOut:TOKEN};
  const sample=titanFixture(terms);
  const best=titanRoute(sample,terms,pair,Date.now());
  const q={best,...best};
  const prior=245n, start=300000000;
  const balanceIn=nativeIn?prior:prior+best.amount;
  const rows=[mint(pair.decIn),mint(pair.decOut),{lamports:start},token(input,balanceIn),
    nativeOut?token(WSOL,prior):null];
  let simulated=0,paid=best.amount,received=best.min,extra=0,fail=false;
  const connection={
    getGenesisHash:async()=>V2_GENESIS,
    getMultipleAccountsInfo:async keys=>{
      assert.deepEqual(keys.map(String),[input,output,wallet,ataOf(wallet,input,TOKEN),ataOf(wallet,output,TOKEN)].map(String));
      return rows;
    },
    simulateTransaction:async(tx,options)=>{
      simulated++;
      assert.equal(options.sigVerify,false);
      assert.equal(options.replaceRecentBlockhash,true);
      assert.equal(options.commitment,"confirmed");
      assert.deepEqual(options.accounts.addresses,[wallet,ataOf(wallet,input,TOKEN),ataOf(wallet,output,TOKEN)].map(String));
      const list=TransactionMessage.decompile(tx.message).instructions;
      const ix=list.find(i=>i.programId.equals(TITAN));
      const info=decodeTitan(ix,wallet);
      assert.equal(info.amount,terms.amount);
      assert.equal(info.out,best.min);
      assert.equal(info.slip,0);
      const lamports=start-5000-13000+extra-(nativeOut?0:2039280)-
        (nativeIn?Number(paid):0)+(nativeOut?Number(received):0)+
        (nativeIn||nativeOut?2039280+Number(prior):0);
      return {value:{err:fail?"failure":null,accounts:[{lamports},
        nativeIn?null:token(input,balanceIn-paid,true),nativeOut?null:token(output,received,true)]}};
    }
  };
  const build=()=>buildExternal(connection,wallet,q,20000);
  const built=await build();
  assert.equal(simulated,1);
  await assert.rejects(buildJupiter(connection,wallet,q,20000));
  await assert.rejects(buildExternal(connection,wallet,{...q,min:q.min-1n},20000));
  await assert.rejects(buildExternal({...connection,getGenesisHash:async()=>"wrong"},wallet,q,20000));
  extra=-1;
  await assert.rejects(build());
  extra=0; received--;
  await assert.rejects(build());
  received++; paid++;
  await assert.rejects(build());
  paid--;fail=true;
  await assert.rejects(build(),/Titan Exchange simulation failed/);
  fail=false;
  built.beforeSign();
  built.tx.message.recentBlockhash=String(address(70));
  const signed=new VersionedTransaction(built.tx.message);
  signed.sign([signer]);
  assert.deepEqual(await verifyExternal(built.tx,signed.serialize()),signed.serialize());
  const changed=TransactionMessage.decompile(built.tx.message);
  changed.instructions.push(SystemProgram.transfer({fromPubkey:wallet,toPubkey:address(71),lamports:1}));
  const edited=new VersionedTransaction(changed.compileToV0Message());
  edited.sign([signer]);
  await assert.rejects(verifyExternal(built.tx,edited.serialize()));
  const now=Date.now;
  try {
    Date.now=()=>best.expires+1;
    assert.throws(built.ensureCurrent,/fresh Titan Exchange/);
    await assert.rejects(verifyExternal(built.tx,signed.serialize()),/fresh Titan Exchange/);
    await assert.rejects(build(),/fresh Titan Exchange/);
  } finally { Date.now=now; }
}
console.log("Titan wallet, native SOL in/out, token deltas, stale quotes and instruction checks passed.");
