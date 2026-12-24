// Offline harness. Synthetic fixtures only. No wallet or external connection.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PublicKey,VersionedTransaction } from "@solana/web3.js";
import { ammTools } from "../src/mcp.js";
import { previous,router,observer,terms } from "../src/rebaseFarm.js";
import { readFarmForTools } from "../api/rpc.js";

const wallet="4Q48SakfFLW1uhkuDRBz1KQFa5oY18si7VXbJ9zm3Yxj";
const program=router.program;
const owner={program,wallet},input={...owner,amount_lamports:"1000000000"};
const sys="11111111111111111111111111111111", token="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const feeWallet="J4Yg7EzCHGca3wL2c6aadMXr61NeCzNTk1gCuEbW6GjV";
const loader="BPFLoaderUpgradeab1e11111111111111111111111";
const cluster="mainnet-beta",slot=500000000,scale=10n**18n;
const key=k=>new PublicKey(k);
const derive=(id,...seeds)=>PublicKey.findProgramAddressSync(seeds.map(x=>typeof x==="string"?Buffer.from(x):key(x).toBuffer()),key(id))[0].toBase58();
const stake=derive(program,"stake",key(wallet)),issuer=derive(program,"mint");
const ata=derive("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",key(wallet),key(token),key(terms.reward_mint));
assert.equal(terms.farm,"AaDNYuBBrDnRHTnDhAWPodyp6dhyhehYeHNzAAQit9GR");
assert.equal(issuer,"C4jVR8mWY2Fqvz59V9Qik4kDw8ziZwibW6ruqiN7T9d6");
const deposit=1000000000,balance=3000000000,rent=455775,ataRent=754475,fee=5000,principal=65000;
const account=(owner,b,lamports=900000,executable=false)=>({owner,lamports,executable,data:[b.toString("base64"),"base64"]});
const cash=n=>account(sys,Buffer.alloc(0),n);
const word=(b,o,x)=>b.writeBigUInt64LE(BigInt(x),o);
const address=(b,o,x)=>key(x).toBuffer().copy(b,o);
const digest=b=>createHash("sha256").update(b).digest("hex");
const hash=digest("fixture"),preflight=digest("preflight");
const pins=[router,observer,previous];
let fault,simulations;
const receipts=p=>p.statements.map(h=>digest("receipt"+h));
async function evidence(name,{address}) {
  const p=pins.find(x=>x.program===address)||router;
  const common={address,cluster};
  if(fault==="offline")throw Error("provider URL or credential");
  if(name==="get_program_proofs")return {...common,listed:true,adapters_differ:false,build_match:"none",
    counts:{flagged:0,model:p.statements.length,bytecode:0,source:0},name_untrusted:"reBase Router",
    facts:{frozen:"frozen",authority:null,code_sha256:p.code,last_deploy_slot:p.slot},
    free_proofs:p.statements.map((h,i)=>({id:receipts(p)[i],statement_hash:h,preflight_hash:preflight,
      record:fault==="record"?preflight:hash,program:address,build_hash:p.hash,subject:"model",state:"accepted",signature_reported:true}))};
  assert.equal(name,"evaluate_program");
  return {...common,checked_at:Math.floor(Date.now()/1000)-(fault==="expired"?181:0),status:"met",
    policy:{address,require_frozen:true,code_sha256:p.code,statement_hashes:p.statements},
    finalized:{frozen:true,authority:null,slot,code_sha256:p.code,deploy_slot:p.slot},
    checks:[{name:"immutable",status:"met"},{name:"code_sha256",status:"met"},...p.statements.map((h,i)=>({
      name:"statement",statement_hash:h,scope:"model",status:"met",build_sha256:fault==="proof"?hash:p.hash,
      sanity_discriminates:true,sanity_satisfiable:true,preflight,verdict_sha256:hash,
      receipt:"https://proofs.leanclient.app/proofs/"+receipts(p)[i]}))]};
}
function pair(p) {
  const a=Buffer.alloc(36),b=Buffer.alloc(p.size+45);
  a[0]=2;address(a,4,derive(loader,key(p.program)));b[0]=3;word(b,4,p.slot);
  if(fault==="deployment"&&p===router)b[100]=1;
  if(fault==="observer"&&p===observer)b[12]=1;
  return [account(loader,a,1000000,true),account(loader,b,9000000)];
}
function snapshot(mode) {
  const withdraw=mode==="exit"||mode==="both",depositing=mode==="both"||mode==="deposit";
  const farm=Buffer.alloc(73),p=Buffer.alloc(49),mint=Buffer.alloc(82),dst=Buffer.alloc(165);
  const net=withdraw?0:principal+(depositing?deposit:0);
  const reward=withdraw?(fault==="short"?2:3):0;
  farm[0]=fault==="inactive"?0:2;word(farm,1,900000+net);word(farm,17,1);word(farm,33,300);
  word(farm,49,100000000000);word(farm,57,100000000000);word(farm,65,reward);
  p[0]=2;word(p,1,net);word(p,9,1);word(p,25,withdraw?19n:3n*scale+19n);
  mint[0]=1;address(mint,4,issuer);word(mint,36,2000+reward);mint[44]=6;mint[45]=1;
  if(fault==="freeze")mint[46]=1;
  address(dst,0,terms.reward_mint);address(dst,32,fault==="redirect"?issuer:wallet);word(dst,64,reward);dst[108]=1;
  return [account(program,farm),account(token,mint),
    cash(balance+(withdraw?principal-ataRent:depositing?-deposit:0)-(mode?fee:0)-(mode&&fault==="overspend"?1:0)),
    account(program,p,rent+net-(fault==="rent"?1:0)),withdraw?account(token,dst,ataRent):null];
}
const reply=value=>({value,context:{slot}});
async function rpc(method,params){
  switch(method){
    case "getGenesisHash":return fault==="cluster"?"other":"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
    case "getMultipleAccounts":{
      const [keys,config]=params;
      assert.equal(config.commitment,"finalized");
      const map=new Map([[terms.farm,0],[terms.reward_mint,1],[wallet,2],[stake,3],[ata,4]]);
      const rows=snapshot();
      for(const p of [router,observer]){
        const pairRows=pair(p);
        map.set(p.program,rows.push(pairRows[0])-1);
        map.set(derive(loader,key(p.program)),rows.push(pairRows[1])-1);
      }
      return reply(keys.map(k=>k===feeWallet?cash(555555):rows[map.get(k)]));
    }
    case "getMinimumBalanceForRentExemption":return params[0]===49?rent:ataRent;
    case "getLatestBlockhash":return reply({lastValidBlockHeight:slot+145,blockhash:key(Buffer.alloc(32,8)).toBase58()});
    case "getFeeForMessage":return reply(fee);
    case "simulateTransaction":{
      const [raw,options]=params;
      assert.equal(options.sigVerify,false);assert.equal(options.commitment,"finalized");
      const tx=VersionedTransaction.deserialize(Buffer.from(raw,"base64")),m=tx.message;
      assert.equal(m.staticAccountKeys[0].toBase58(),wallet);assert.equal(tx.signatures.length,1);
      assert.ok(tx.signatures[0].every(n=>n===0));assert.equal(m.addressTableLookups.length,0);
      const ops=m.compiledInstructions.filter(x=>m.staticAccountKeys[x.programIdIndex].toBase58()===program);
      const mode=ops.length===2?"both":ops[0].data[0]===10?"deposit":"exit";
      simulations.push(mode);
      const accounts=snapshot(mode);
      if(mode!=="exit")accounts.push(cash(555555));
      if(fault==="exit"&&mode==="both")return reply({err:"blocked"});
      return reply({accounts,err:null});
    }
    default:throw Error("No additional RPC methods allowed");
  }
}
const api=ammTools(rpc,rpc,{farmRpc:rpc,farmEvidence:evidence});
const call=async(name,args,what)=>{
  fault=what;simulations=[];
  const r=await api.call(name,args);
  assert(!r.isError,r.content[0].text);
  return JSON.parse(r.content[0].text);
};
const build="prepare_farm_deposit",exit="prepare_farm_withdrawal";
for(const bad of [{...input,amount_lamports:1},{...input,amount_lamports:"0"},{...input,amount_lamports:"18446744073709551616"},
  {...input,destination:ata},{...input,fee_bps:5},{...input,instructions:[]}])assert((await api.call(build,bad)).isError);
const old=await call("inspect_farm",{program:previous.program});
assert.equal(old.status,"blocked");assert.equal(old.current_release,program);
assert.equal((await call(build,{...input,program:previous.program})).status,"blocked");
assert.equal((await call(build,{...input,program:wallet})).status,"blocked");
assert.equal((await call("inspect_farm",{program:wallet})).adapter,"review-only");
assert.equal((await call(build,input)).status,"blocked"); // real hashes reject fixtures
const saved=pins.map(p=>p.hash);
try {
  // Only this isolated test process substitutes an all-zero fixture digest.
  for(const p of pins)p.hash=digest(Buffer.alloc(p.size));
  const ok=await call(build,input);
  assert.equal(ok.status,"simulated");assert.deepEqual(simulations,["both","deposit"]);
  assert.equal(ok.instructions.length,1);assert.equal(ok.fee_lamports,"0");
  assert.equal(ok.exit_simulation.principal_lamports,"1000065000");
  assert.equal(ok.exit_simulation.reward_base_units,"3");
  const ix=ok.instructions[0];assert.equal(ix.program_id,program);
  assert.deepEqual(ix.accounts.map(x=>x.pubkey),[wallet,terms.farm,stake,feeWallet,sys]);
  assert.deepEqual([...Buffer.from(ix.data_base64,"base64")],[10,0,202,154,59,0,0,0,0,0,0]);
  assert.equal((await call("inspect_farm",owner)).position_lamports,String(principal));
  for(const bad of ["cluster","proof","record","expired","offline","observer","deployment","freeze","inactive","short","rent","overspend","exit","redirect"]){
    const result=await call(build,input,bad);
    assert.equal(result.status,"blocked",bad);
    assert(!result.instructions&&!result.transaction_base64&&!JSON.stringify(result).includes("credential"));
  }
  const out=await call(exit,owner,"offline");
  assert.equal(out.status,"simulated");assert.deepEqual(simulations,["exit"]);
  assert.deepEqual(out.instructions.at(-1).accounts.map(x=>x.pubkey),[wallet,terms.farm,stake,terms.reward_mint,ata,issuer,token]);
  assert.equal(out.reward_base_units,"3");
  assert.equal((await call(exit,owner,"observer")).status,"simulated");
  assert.equal((await call(exit,owner,"short")).status,"blocked");
} finally {pins.forEach((p,i)=>p.hash=saved[i]);}
await assert.rejects(readFarmForTools({headers:{}},"sendTransaction",["secret",{}]));
console.log("Farm MCP passed pinned evidence, stake and exit accounting, instruction scope, 14 refusal cases and withdrawal independence.");
