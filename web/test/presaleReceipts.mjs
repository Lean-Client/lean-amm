import {signSwap,LIGHTHOUSE} from "../src/swapWallet.js";
import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {ComputeBudgetProgram,Keypair,TransactionMessage,TransactionInstruction,PublicKey,VersionedTransaction} from "@solana/web3.js";
import {USDC,wsol,native2022,releases,splitPin,receiptPacket,receiptMessage,receiptScan,receiptSimulation,saleAuthority,ownToken} from "../src/presaleWire.js";
import {isReceiptTransaction,payment,presale,position,readPresales,verifyReceipt} from "../src/presaleReceipts.js";
import {portfolioExtras,proofTotals} from "../src/portfolioExtras.js";
import {TOKEN,TOKEN_2022} from "../src/amm.js";

const key=n=>new PublicKey(Buffer.alloc(32,n));
const wallet=Keypair.generate(),owner=wallet.publicKey,sale=key(4),mint=key(5),vault=key(6),receipt=key(7);
const blockhash=String(key(15)), genesis="5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const now=BigInt(Math.floor(Date.now()/1000));
const account=(owner,data,executable=false)=>({owner,data,executable});
const legacy=[...releases].filter(([,pin])=>!pin.quoteMint&&!pin.pump);
const clock=account(new PublicKey("Sysvar1111111111111111111111111111111111111"),Buffer.alloc(40));
clock.data.writeBigInt64LE(now,32);
async function fixture(address,state=2) {
  const program=new PublicKey(address),pin=releases.get(address);
  const [auth,bump]=saleAuthority(sale,program);
  const launch=Buffer.alloc(744),rc=Buffer.alloc(80);
  launch.write("LLAUNCH1");launch.set([bump,0,pin.venue,state,6,9],8);
  launch.set(mint.toBytes(),16);launch.set(vault.toBytes(),48);launch.set(owner.toBytes(),112);
  const start=now-(pin.instant?86420n:100n);
  for (const [i,w] of [[176,pin.instant?start:0n],[184,start],[192,now-20n],[200,now+300n],[208,10n],[216,40n],
    [224,800n],[256,state===2?50n:8n],[272,state===2?40n:0n]]) launch.writeBigUInt64LE(w,i);
  rc.write("LLRCPT01");rc.set(sale.toBytes(),8);rc.set(owner.toBytes(),40);rc.writeBigUInt64LE(5n,72);
  let id=receipt;
  if(pin.capped){
    launch.writeUInt32LE(20,356);
    const seed=String.fromCharCode(...sale.toBytes().map(x=>48+(x&63)));
    id=await PublicKey.createWithSeed(owner,seed,program);
  }
  return {program,auth,id,la:account(program,launch),rc:account(program,rc)};
}

test("only fixed mainnet programs and wallet account filters",()=>{
  const earlier=[...releases.values()].filter(r=>!r.customSplit&&!r.pump);
  const splits=[...releases.values()].filter(r=>r.customSplit&&!r.instant);
  const instant=[...releases.values()].filter(r=>r.instant&&!r.quoteMint&&!r.pump);
  const quotes=[...releases.values()].filter(r=>r.quoteMint);
  assert.equal(legacy.length,25);
  const curves=[...releases.entries()].filter(([,r])=>r.pump);
  assert.equal(curves.length,1);
  const [program,pin]=curves[0];
  assert.equal(program,"5VPphVmfguUSQP5qL3CWnxRZWmZZXxGw8ThZWgComMjX");
  assert.equal(pin.venue,6);
  assert.equal(pin.size,43608);
  assert.equal(pin.hash,"54d841b9823d034ea0e3c888efdb25ead3e09979a41993c17019dd5caf3c6ca6");
  assert(pin.scheduled&&pin.instant&&!pin.customSplit&&!pin.quoteMint);
  assert.deepEqual(quotes.filter(r=>!r.extendedQuote).map(r=>r.venue).sort(),[2,3,4,5]);
  assert.deepEqual(quotes.filter(r=>r.extendedQuote).map(r=>r.venue),[4]);
  assert(quotes.every(r=>r.instant&&r.customSplit&&r.scheduled&&r.capped===null&&r.creator===(r.venue===4)));
  assert.deepEqual(instant.map(r=>r.venue).sort(),[2,3,4,5]);
  assert(instant.every(r=>r.customSplit && r.scheduled && r.capped===null && r.creator===(r.venue===4)));
  assert.deepEqual(splits.map(r=>r.venue).sort(),[2,3,4,5]);
  assert(splits.every(r=>r.scheduled && r.capped===null && r.creator===(r.venue===4)));
  assert.equal(earlier.length,17);
  assert.equal(earlier.filter(r=>r.venue===4&&r.scheduled).length,4);
  assert.equal(earlier.filter(r=>r.creator).length,2);
  for(const address of releases.keys()){
    const params=[address,{encoding:"base64",commitment:"finalized",filters:[{dataSize:80},{memcmp:{offset:40,bytes:String(owner),encoding:"base58"}}]}];
    assert(receiptScan(params));assert(!receiptScan([String(key(2)),params[1]]));
    assert(!receiptScan([address,{...params[1],filters:[]}]));
    assert(!receiptScan([address,{...params[1],commitment:"processed"}]));
    params[1].filters[1].memcmp.offset=112;assert(!receiptScan(params));
    params[1].filters[0].dataSize=744;assert(receiptScan(params));
  }
});
test("claim, refund and optional ATA only, preserving fee payer and recipient",()=>{
  for(const [address] of legacy)for(const token of [TOKEN,TOKEN_2022])for(const kind of ["claim","refund"])for(const create of [false,true]){
    const program=new PublicKey(address);
    const m=receiptMessage({program,owner,mint,vault,receipt,sale,token,kind,create},blockhash);
    const encode=()=>Buffer.from(new VersionedTransaction(m).serialize()).toString("base64");
    const packet=encode();
    assert(receiptPacket(packet));
    const cfg={commitment:"confirmed",encoding:"base64",sigVerify:false,replaceRecentBlockhash:true};
    assert(receiptSimulation([packet,cfg]));
    assert(!receiptSimulation([packet,{...cfg,accounts:{}}]));
    assert(!receiptPacket(packet+"x"));
    const tail=m.compiledInstructions.at(-1);
    assert.equal(tail.data[0],kind==="claim"?5:7);
    const prev=tail.accountKeyIndexes[2];
    tail.accountKeyIndexes[2]=tail.accountKeyIndexes[1];
    assert(!receiptPacket(encode()));
    tail.accountKeyIndexes[2]=prev;
    if(kind==="claim"){
      assert(m.staticAccountKeys[tail.accountKeyIndexes[3]].equals(ownToken(owner,mint,token)));
      const idx=tail.accountKeyIndexes[3];
      const prior=m.staticAccountKeys[idx];
      m.staticAccountKeys[idx]=key(32);assert(!receiptPacket(encode()));m.staticAccountKeys[idx]=prior;
    }
    tail.data[0]=2;assert(!receiptPacket(encode()));
  }
});
test("claim and refund amounts use integer floors and a wallet-bound receipt",async()=>{
  for(const [address] of legacy)for(const state of [1,2,3]){
    const {la,rc,id,program}=await fixture(address,state);
    const launch=presale(la,program,sale,now);
    const p=await position(rc,id,launch,owner);
    assert.equal(p.phase,["","refund","claim","cancelled"][state]);
    assert.equal(p.back,state===2?1n:5n);assert.equal(p.tokens,state===2?80n:0n);
    await assert.rejects(position(rc,id,launch,key(40)));
    if(launch.limit)await assert.rejects(position(rc,key(41),launch,owner));
    la.data[9]=1;assert.throws(()=>presale(la,program,sale,now));
  }
});
test("creator receipts use the current wallet allowance and identify custom mints",async()=>{
  const address=[...releases].find(([,r])=>r.creator&&r.capped)[0];
  const {la,rc,id,program}=await fixture(address);
  la.data.writeUInt16LE(2000,14);
  la.data.writeUInt32LE(2,356);
  la.data[464]=2;
  la.data[465]=1;
  const read=()=>presale(la,program,sale,now);
  const row=await position(rc,id,read(),owner);
  assert.equal(row.limit,10n);
  assert.equal(row.capBps,2000);
  assert(row.customToken);
  la.data[465]=0;
  assert.throws(read);
  la.data[465]=1;
  la.data.writeUInt32LE(1,356);
  assert.throws(read);
});

test("a wallet read preserves partial results without mixing sales and receipts",async()=>{
  const address=Array.from(releases.keys())[3], {la,rc,id,program}=await fixture(address);
  const c={getGenesisHash:()=>genesis,getAccountInfo:()=>clock,getMultipleAccountsInfo:()=>[la],
    getProgramAccounts:p=>{if(!p.equals(program))throw Error();return [{pubkey:id,account:rc}]}};
  const {rows,incomplete}=await readPresales(c,owner,new AbortController().signal);
  assert(incomplete);assert.equal(rows.length,1);assert.equal(rows[0].tokens,80n);
  await assert.rejects(readPresales({...c,getGenesisHash:()=>"wrong"},owner,new AbortController().signal));
});
async function receiptFixture(address,pin,state,usdc,image){
    const {program,la,rc,id,auth}=await fixture(address,state);
    const loader=new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
    const p=account(loader,Buffer.alloc(36),true),d=account(loader,Buffer.alloc(45+2*pin.size));
    p.data.writeUInt32LE(2);p.data.set(PublicKey.findProgramAddressSync([program.toBytes()],loader)[0].toBytes(),4);
    d.data.writeUInt32LE(3);d.data.set(image,45);
    const ma=account(TOKEN,Buffer.alloc(82)),va=account(TOKEN,Buffer.alloc(165));
    ma.data.set([6,1],44);va.data.set(mint.toBytes());va.data.set(auth.toBytes(),32);va.data.writeBigUInt64LE(800n,64);
    const qa=account(TOKEN,Buffer.alloc(165));
    if(usdc){
      la.data[9]=1;la.data[13]=6;la.data.set(ownToken(auth,USDC,TOKEN).toBytes(),80);
      qa.data.set(USDC.toBytes(),0);qa.data.set(auth.toBytes(),32);qa.data[108]=1;
      qa.data.writeBigUInt64LE(50n,64);
    }
    const c={getGenesisHash:()=>genesis,getMultipleAccountsInfo:keys=>keys.length===2?[qa,null]:[p,d,la,rc,ma,va,clock],
      getAccountInfo:()=>null,getLatestBlockhash:()=>({blockhash})};
    const r=await position(rc,id,presale(la,program,sale,now),owner);
    return {c,r,qa,rc,id,la,program,d,p};
}
async function simulateReceipt(address,pin,state,usdc,image){
    const {c,r,qa,rc,id,la,program,d,p}=await receiptFixture(address,pin,state,usdc,image);
    let simulations=0;
    c.simulateTransaction=(tx,cfg)=>{
      simulations++;assert(receiptSimulation([Buffer.from(tx.serialize()).toString("base64"),{...cfg,encoding:"base64"}]));
      return {value:{err:null}};
    };
    let active=true;
    const prepare=()=>payment(c,owner,r,()=>active);
    const tx=await prepare();
    assert(isReceiptTransaction(tx.tx));
    assert(!isReceiptTransaction(VersionedTransaction.deserialize(tx.tx.serialize())));
    if(usdc){
      assert.equal(tx.tx.message.compiledInstructions.at(-1).data[0],state===1?8:6);
      qa.data[108]=2;await assert.rejects(prepare());
      if(state===2){
        la.data.writeBigUInt64LE(40n,256);
        const noExcess=await position(rc,id,presale(la,program,sale,now),owner);
        assert.equal(noExcess.back,0n);
        assert.equal(noExcess.tokenOnlyClaim,false);
        await assert.rejects(payment(c,owner,noExcess,()=>true));
        la.data.writeBigUInt64LE(50n,256);
      }
      qa.data[108]=1;
      const destination=ownToken(owner,USDC,TOKEN);
      const keys=tx.tx.message.staticAccountKeys;
      const i=keys.findIndex(p=>p.equals(destination));
      assert(i>=0);keys[i]=key(77);
      assert(!receiptPacket(Buffer.from(tx.tx.serialize()).toString("base64")));
      keys[i]=destination;
    }
    active=false;assert.throws(()=>tx.beforeSign());await assert.rejects(prepare());active=true;
    for(const [buf,offset] of [[rc.data,72],[d.data,12],[d.data,53],[d.data,d.data.length-1],[p.data,4]]){
      buf[offset]^=1;await assert.rejects(prepare());buf[offset]^=1;
    }
    assert.equal(simulations,1);
    return tx.tx;
}
test("only a frozen, byte-identical release can simulate a receipt, with no signing", {skip:!process.env.LEAN_LAUNCH_BUILDS},async()=>{
  for(const [address,pin] of legacy)for(const state of [1,2])for(const usdc of pin.scheduled?[false,true]:[false]){
    const filename=pin.customSplit ? (pin.instant?"lean_launch_instant_":"lean_launch_split_")+["","","cpmm","damm","creator","dlmm"][pin.venue]+".so" :
      pin.venue===5?"lean_launch_dlmm.so":"lean_launch_"+(pin.creator?"creator":["","amm","cpmm","damm","amm_v2"][pin.venue])+(pin.scheduled&&pin.venue!==4?"_scheduled":"")+(pin.capped?"_capped":"")+".so";
    await simulateReceipt(address,pin,state,usdc,readFileSync(process.env.LEAN_LAUNCH_BUILDS+"/"+filename));
  }
});

test("receipt simulations distinguish token account rent, network fees and invalid fee payers",async()=>{
  const image=Buffer.alloc(80,55),hash=createHash("sha256").update(image).digest("hex");
  const [address,pin]=splitPin(String(key(68)),4,hash,image.length);
  releases.set(address,pin);
  try{
    const {c,r}=await receiptFixture(address,pin,2,false,image);
    c.simulateTransaction=()=>({value:{err:null}});
    const {tx}=await payment(c,owner,r,()=>true);
    const draft=TransactionMessage.decompile(tx.message);
    draft.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:300000}));
    const edited=new VersionedTransaction(draft.compileToV0Message());
    edited.sign([wallet]);
    const low=["Transfer: insufficient lamports 1000, need 2039280"], generic=/Receipt simulation failed/;
    for(const [error,logs,reason] of [
      ["InsufficientFundsForFee",null,/more SOL for the network fee\./],
      ["InvalidAccountForFee",null,/connected account as the fee payer/],
      [{InsufficientFundsForRent:{account_index:0}},null,/minimum SOL balance for rent/],
      [i=>({InstructionError:[i,{Custom:1}]}),low,/rent to create a token account/],
      [i=>({InstructionError:[i+1,{Custom:1}]}),low,generic],
      [i=>({InstructionError:[i,{Custom:1}]}),["unrelated log"],generic],
      [i=>({InstructionError:[i,{Custom:2}]}),low,generic],
      [undefined,null,generic],["provider error",null,generic],
    ]){
      const calls=[], messages=[];
      c.simulateTransaction=(unsigned,opts)=>{
        calls.push({unsigned,opts});
        if(error==="provider error")throw Error("raw provider response");
        return {value:{err:typeof error==="function"?error(opts.replaceRecentBlockhash?0:1):error,logs}};
      };
      const matches=e=>{
        assert.match(e.message,reason);assert.match(e.message,/Nothing was sent/);
        assert.doesNotMatch(e.message,/2039280|raw provider|unrelated log|more SOL.*fee payer/);
        messages.push(e.message);return true;
      };
      await assert.rejects(payment(c,owner,r,()=>true),matches);
      await assert.rejects(verifyReceipt(c,tx,edited.serialize(),{current:()=>{}}),matches);
      assert.equal(messages[0],messages[1]);
      assert.deepEqual(calls.map(x=>x.opts.replaceRecentBlockhash),[true,false]);
      assert(!isReceiptTransaction(calls[0].unsigned));
      assert(calls.every(x=>x.unsigned.signatures.every(s=>!s.some(Boolean))));
      assert.deepEqual(calls[1].unsigned.message.serialize(),edited.message.serialize());
    }
    let active=true;
    c.simulateTransaction=()=>{active=false;return {value:{err:"InsufficientFundsForFee"}}};
    await assert.rejects(payment(c,owner,r,()=>active),/receipt changed/);
    active=true;
    await assert.rejects(verifyReceipt(c,tx,edited.serialize(),{current:()=>{if(!active)throw Error("wallet switched")}}),/wallet switched/);
  }finally{releases.delete(address);}
});

test("instant programs measure the 1 to 30 day window from the actual opening",async()=>{
  const day=86400n, image=Buffer.alloc(96,34), hash=createHash("sha256").update(image).digest("hex");
  for(const venue of [2,3,4,5]){
    const [address,pin]=splitPin(String(key(30+venue)),venue,hash,image.length,true);
    assert(!releases.has(address));
    releases.set(address,pin);
    try{
      for(const usdc of [false,true])for(const state of [1,2])await simulateReceipt(address,pin,state,usdc,image);
      const {la,program}=await fixture(address,1);
      const read=t=>presale(la,program,sale,t);
      function window(delay,duration){
        la.data.writeBigUInt64LE(now,176);
        la.data.writeBigUInt64LE(now+delay,184);
        la.data.writeBigUInt64LE(now+delay+duration,192);
        la.data.writeBigUInt64LE(now+delay+duration+2n*day,200);
      }
      for(const [delay,duration] of [[-1n,day],[30n*day+1n,day],[0n,day-1n],[1n,30n*day+1n]]){
        window(delay,duration);
        assert.throws(()=>read(now));
      }
      for(const [delay,duration] of [[0n,day],[1n,day],[day-1n,3n*day],[30n*day,30n*day]]){
        window(delay,duration);
        assert.equal(read(now).opensImmediately,delay===0n);
        assert.equal(read(now).phase,delay?"upcoming":"open");
        assert.equal(read(now+delay).phase,"open");
        assert.equal(read(now+delay+duration-1n).phase,"open");
        assert.equal(read(now+delay+duration).phase,"refund");
      }
      window(0n,day);
      la.data[600]=1;
      la.data.writeBigUInt64LE(40n,256);
      la.data.writeBigUInt64LE(9500n,448);
      la.data.writeBigUInt64LE(760n,232);
      assert.equal(read(now).customSplit,false);
      la.data.writeBigUInt64LE(400n,232);
      assert.equal(read(now).customSplit,true);
      assert.equal(read(now).phase,"filled");
      assert.equal(read(now+day-1n).phase,"filled");
      assert.equal(read(now+day).phase,"finalize");
      assert.equal(read(now+3n*day).phase,"refund");
    }finally{releases.delete(address);}
  }
});

test("split releases support both wallet modes and bind payouts to the contributor allocation",async()=>{
  const seed=String.fromCharCode(...sale.toBytes().map(x=>48+(x&63)));
  const image=Buffer.alloc(80,28), hash=createHash("sha256").update(image).digest("hex");
  for(const [venue,h,size] of [[1,hash,80],[4,"",80],[3,hash,0]])assert.throws(()=>splitPin(String(key(20)),venue,h,size));
  for(const venue of [2,3,4,5]){
    const [address,pin]=splitPin(String(key(20+venue)),venue,hash,image.length);
    assert(!releases.has(address));
    releases.set(address,pin);
    try{
      for(const usdc of [false,true])for(const state of [1,2])await simulateReceipt(address,pin,state,usdc,image);
      const {la,rc,program}=await fixture(address);
      const read=()=>presale(la,program,sale,now);
      const seeded=await PublicKey.createWithSeed(owner,seed,program);
      // 60/40 supply split, 50 SOL contributed, 40 accepted. The quote
      // portion of the pool has no bearing on a receipt's claim.
      for(const [i,value] of [[208,10n],[216,40n],[224,600n],[232,400n],[256,50n],[272,40n]])
        la.data.writeBigUInt64LE(value*1_000_000_000n,i);
      la.data.writeBigUInt64LE(9500n,448);
      rc.data.writeBigUInt64LE(5_000_000_000n,72);
      const row=await position(rc,receipt,read(),owner);
      assert(row.customSplit);
      assert.equal(row.limit,0n);
      assert.equal(row.tokens,60_000_000_000n);
      assert.equal(row.back,1_000_000_000n);
      la.data.writeUInt32LE(1,356);
      assert.throws(read);
      const limit=5_000_000_000n;
      la.data.writeUInt32LE(Number(limit&0xffffffffn),356);
      la.data.writeUInt32LE(Number(limit>>32n),372);
      assert.equal(read().limit,5_000_000_000n);
      await assert.rejects(position(rc,receipt,read(),owner));
      assert.equal((await position(rc,seeded,read(),owner)).tokens,row.tokens);
      la.data.writeUInt32LE(0,372);
      la.data.writeUInt32LE(1_000_000_000,356);
      la.data.writeUInt16LE(1000,14);
      if(venue===4||venue===5){
        assert.equal(read().limit,5_000_000_000n);
        assert.equal((await position(rc,seeded,read(),owner)).tokens,row.tokens);
      }else assert.throws(read);
      la.data[10]=1;
      assert.throws(read);
    }finally{releases.delete(address);}
  }
});
test("only indexed net payments count once",()=>{
  const data={market:"AE7m5Xh5aSFEBLsxV2Jukm87yswsC7QnNAt8iSvLkJEj",cluster:"mainnet-beta",partial:false,
    items:[{prover:String(owner),kind:"vault",id:String(sale),index:0,status:"paid",
      payout:{signature:"B".repeat(86),to:String(owner),lamports:"950000000"}},
      {prover:String(owner),kind:"free",id:"0".repeat(64),status:"accepted"},
      {prover:String(owner),kind:"vault",id:String(sale),index:1,status:"accepted"}]};
  data.items.push(data.items[0]);
  const x=proofTotals(data,String(owner));assert.equal(x.sum,950000000n);assert.equal(x.rows.length,3);
  assert.equal(proofTotals(data,String(receipt)).sum,0n);
  assert.throws(()=>proofTotals({...data,cluster:"devnet"},String(owner)));
});

test("only scheduled sales wait at full capacity, with exact currency validation",async()=>{
  for(const [address,pin] of legacy){
    const {program,la,auth}=await fixture(address,1);
    la.data.writeBigUInt64LE(now+1n,192);
    la.data.writeBigUInt64LE(40n,256);
    la.data[600]=1;
    const view=()=>presale(la,program,sale,now);
    assert.equal(view().phase,pin.scheduled?"filled":"finalize");
    la.data[9]=1;la.data[13]=6;
    assert.throws(view);
    la.data.set(ownToken(auth,USDC,TOKEN).toBytes(),80);
    if(!pin.scheduled)assert.throws(view);
    else {
      assert(view().usdc);
      assert.equal(presale(la,program,sale,now+1n).phase,"finalize");
    }
  }
});

test("portfolio payments retain supported wallet checks and exclude unrelated actions",async()=>{
  const signer=Keypair.generate(), owner=signer.publicKey;
  const program=new PublicKey([...releases.keys()][0]);
  for(const kind of ["claim","refund"]){
    const message=receiptMessage({program,owner,sale,receipt,mint,vault,token:TOKEN,kind,create:true},blockhash);
    const edit=(target,tag)=>{
      const t=TransactionMessage.decompile(message);
      t.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({microLamports:12}));
      t.instructions.push(new TransactionInstruction({programId:new PublicKey(LIGHTHOUSE),
        keys:[{pubkey:target,isSigner:false,isWritable:false}],data:Buffer.from([tag,6,0,0])}));
      const tx=new VersionedTransaction(t.compileToV0Message());
      tx.sign([signer]);
      return tx.serialize();
    };
    let checked=0;
    const wire=await signSwap(message,edit(owner,6),[],{
      simulate:async packet=>{
        assert(packet.signatures.every(sig=>!sig.some(Boolean)));
        assert(receiptSimulation([Buffer.from(packet.serialize()).toString("base64"),
          {encoding:"base64",sigVerify:false,commitment:"confirmed",replaceRecentBlockhash:true}]));
        checked++;
      },reviewFee:()=>true});
    assert.equal(checked,1);
    assert(receiptPacket(Buffer.from(wire).toString("base64")));
    assert(!receiptPacket(Buffer.from(edit(owner,1)).toString("base64")));
    assert(!receiptPacket(Buffer.from(edit(key(80),6)).toString("base64")));
  }
});

test("only a prepared receipt can refresh its blockhash, with an exact unsigned recheck",async()=>{
  const image=Buffer.alloc(80,45), hash=createHash("sha256").update(image).digest("hex");
  const [address,pin]=splitPin(String(key(65)),4,hash,image.length);
  releases.set(address,pin);
  try{
    for(const state of [1,2]){
      const tx=await simulateReceipt(address,pin,state,state===2,image);
      const edited=mutate=>{
        const t=TransactionMessage.decompile(VersionedTransaction.deserialize(tx.serialize()).message);
        t.recentBlockhash=String(key(55));
        mutate?.(t.instructions);
        const out=new VersionedTransaction(t.compileToV0Message());
        out.sign([wallet]);
        return out.serialize();
      };
      const fresh=edited(), events=[];
      let expected=fresh, err=null;
      const connection={simulateTransaction(unsigned,cfg){
        events.push("simulation");
        assert.deepEqual(cfg,{commitment:"confirmed",sigVerify:false,replaceRecentBlockhash:false});
        assert(unsigned.signatures.every(s=>!s.some(Boolean)));
        assert.deepEqual(unsigned.message.serialize(),expected.slice(65));
        const opt={...cfg,encoding:"base64"}, raw=Buffer.from(unsigned.serialize()).toString("base64");
        assert(receiptSimulation([raw,opt]));
        for(const extra of [{replaceRecentBlockhash:0},{replaceRecentBlockhash:undefined},{accounts:{}},
          {sigVerify:true},{commitment:"processed"},{encoding:"base58"}])
          assert(!receiptSimulation([raw,{...opt,...extra}]));
        for(const replaceRecentBlockhash of [true,false])
          assert(!receiptSimulation([Buffer.from(expected).toString("base64"),{...opt,replaceRecentBlockhash}]));
        return {value:{err}};
      }};
      const check=(bytes,opts={})=>verifyReceipt(connection,tx,bytes,{current:()=>{},...opts});
      const unchanged=VersionedTransaction.deserialize(tx.serialize());
      unchanged.sign([wallet]);
      assert.deepEqual(await check(unchanged.serialize()),unchanged.serialize());
      await assert.rejects(signSwap(tx.message,fresh,[],{simulate:()=>assert.fail()}),/blockhash/);
      await assert.rejects(verifyReceipt(connection,VersionedTransaction.deserialize(tx.serialize()),fresh,{}),/receipt changed/);
      await assert.rejects(check(fresh,{current:()=>{throw Error("wallet switched")}}),/wallet switched/);
      const bad=fresh.slice();bad[1]^=1;
      await assert.rejects(check(bad),/signature/);
      await assert.rejects(check(edited(ixs=>ixs.at(-1).data[0]^=1)),/instructions/);
      await assert.rejects(check(edited(ixs=>ixs.at(-1).keys[0].isWritable=false)),/permissions/);
      await assert.rejects(check(edited(ixs=>ixs.at(-1).keys[state===2?3:1].pubkey=key(98))),/instructions/);
      assert.deepEqual(events,[]);
      assert.deepEqual(await check(fresh),fresh);
      assert.deepEqual(events,["simulation"]);
      err="BlockhashNotFound";
      await assert.rejects(check(fresh),/expired/);
      err=null;
      expected=edited(ixs=>{
        ixs.unshift(ComputeBudgetProgram.setComputeUnitPrice({microLamports:12}));
        ixs.push(new TransactionInstruction({programId:new PublicKey(LIGHTHOUSE),
          keys:[{pubkey:owner,isSigner:false,isWritable:false}],data:Buffer.from([6,6,0,0])}));
      });
      await assert.rejects(check(expected,{reviewFee:()=>false}),/not approved/);
      assert.deepEqual(await check(expected,{reviewFee:()=>{events.push("fee");return true}}),expected);
      assert.deepEqual(events,["simulation","simulation","simulation","simulation","fee"]);
      assert.equal(tx.message.recentBlockhash,blockhash);
    }
  }finally{releases.delete(address);}
});

async function simulateQuote(address,pin,image,state,quote,dec,quoteProgram=TOKEN,extensions=[]){
  const {program,la,rc,id,auth}=await fixture(address,state);
  const loader=new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
  const pd=PublicKey.findProgramAddressSync([program.toBytes()],loader)[0];
  const p=account(loader,Buffer.alloc(36),true),d=account(loader,Buffer.alloc(45+pin.size));
  p.data.writeUInt32LE(2);p.data.set(pd.toBytes(),4);
  d.data.writeUInt32LE(3);d.data.set(image,45);
  const ma=account(TOKEN,Buffer.alloc(82)),va=account(TOKEN,Buffer.alloc(165));
  ma.data.set([6,1],44);va.data.set(mint.toBytes());va.data.set(auth.toBytes(),32);va.data.writeBigUInt64LE(800n,64);
  const extended=quoteProgram.equals(TOKEN_2022);
  const qm=account(quoteProgram,Buffer.alloc(82)),qa=account(quoteProgram,Buffer.alloc(extended&&state!==3?170:165));
  qm.data.set([dec,1],44);qm.data[0]=1;qm.data[46]=1;
  if(extensions.length){
    qm.data=Buffer.concat([qm.data,Buffer.alloc(83),Buffer.from([1])]);
    for(const type of extensions){
      const payload=Buffer.alloc(type===1?108:type===19?80:64);
      if(type===1){payload.writeUInt16LE(250,88);payload.writeUInt16LE(100,106);}
      if(type===14)payload.set(key(75).toBytes(),32);
      if(type===19)payload.set(quote.toBytes(),32);
      qm.data=Buffer.concat([qm.data,Buffer.from([type,0,payload.length,0]),payload]);
    }
  }
  if(qa.data.length===170)qa.data.set([2,7,0,0,0],165);
  if(pin.extendedQuote&&extensions.length){
    qa.data=Buffer.concat([qa.data.subarray(0,165),Buffer.from([2,7,0,0,0]),
      ...(extensions.includes(1)?[Buffer.from([2,0,8,0]),Buffer.alloc(8,1)]:[]),
      ...(extensions.includes(14)?[Buffer.from([15,0,1,0,0])]:[])]);
  }
  qa.data.set(quote.toBytes());qa.data.set(auth.toBytes(),32);qa.data[108]=1;qa.data.writeBigUInt64LE(50n,64);
  const source=state===3?key(64):ownToken(auth,quote,quoteProgram);
  const dest=ownToken(owner,quote,quoteProgram);
  la.data[9]=1;la.data[13]=dec;la.data.set(source.toBytes(),80);
  const accounts=new Map([[program,p],[pd,d],[sale,la],[receipt,rc],[mint,ma],[vault,va],[quote,qm],[source,qa]]
    .map(([key,data])=>[String(key),data]));
  let simulations=0;
  const c={getGenesisHash:()=>genesis,
    getProgramAccounts:(k,opts)=>!k.equals(program)?[]:opts.filters[0].dataSize===80?
      [{pubkey:id,account:rc}]:[{pubkey:sale,account:la}],
    getMultipleAccountsInfo(keys,commitment){
      assert.equal(commitment,"finalized");
      return keys.map(k=>String(k)==="SysvarC1ock11111111111111111111111111111111"?clock:accounts.get(String(k))??null);
    },
    getAccountInfo:k=>String(k)==="SysvarC1ock11111111111111111111111111111111"?clock:null,
    getLatestBlockhash:()=>({blockhash}),
    simulateTransaction(tx,cfg){
      simulations++;
      assert(receiptSimulation([Buffer.from(tx.serialize()).toString("base64"),{...cfg,encoding:"base64"}]));
      return {value:{err:null}};
    }};
  const scan=()=>readPresales(c,owner,new AbortController().signal);
  const {rows,incomplete}=await scan();
  assert.equal(incomplete,false);
  assert.equal(rows.length,2);
  for(const row of rows){
    assert.equal(row.quoteDecimals,dec);
    assert.equal(row.usdc,quote.equals(USDC));
    assert(row.quoteMint.equals(quote)&&row.quoteVault.equals(source)&&row.quoteProgram.equals(quoteProgram));
  }
  const r=rows.find(row=>row.receipt);
  assert.equal(r.tokens,state===2?80n:0n);
  assert.equal(r.back,state===2?1n:5n);
  const prepare=(row=r)=>payment(c,owner,row,()=>true);
  if(pin.extendedQuote){
    assert(rows.every(row=>row.extendedQuote===true));
    await assert.rejects(prepare(),/transfer hooks/);
    await assert.rejects(prepare({...r,extendedQuote:false}),/transfer hooks/);
    assert.equal(simulations,0);
    return {c,scan,qa,qm,la,program,source};
  }
  const {tx}=await prepare();
  const tail=tx.message.compiledInstructions.at(-1);
  assert.equal(tail.data[0],state===2?6:8);
  const keys=tail.accountKeyIndexes.map(i=>tx.message.staticAccountKeys[i]);
  const offset=state===2?8:3;
  assert(keys[offset].equals(dest)&&keys[offset+1].equals(source)&&keys[offset+2].equals(quote));
  assert(keys.at(-1).equals(quoteProgram));
  for(const slot of [offset,offset+2]){
    const i=tail.accountKeyIndexes[slot],prior=tx.message.staticAccountKeys[i];
    tx.message.staticAccountKeys[i]=key(66);
    assert(!receiptPacket(Buffer.from(tx.serialize()).toString("base64")));
    tx.message.staticAccountKeys[i]=prior;
  }
  for(const changes of [{quoteVault:key(78)},{quoteMint:key(72)},{quoteDecimals:dec+1},{back:0n}])
    await assert.rejects(prepare({...r,...changes}));
  const forged=account(quoteProgram,Buffer.from(qa.data));
  accounts.set(String(dest),forged);
  await assert.rejects(prepare());
  accounts.delete(String(dest));
  for(const [buf,i] of [[qa.data,0],[qa.data,32],[qa.data,72],[qa.data,129],[qa.data,109],
    [qm.data,44],[qm.data,45],[la.data,13],[la.data,80],[d.data,45],[d.data,12]]){
    buf[i]^=1;await assert.rejects(prepare());buf[i]^=1;
  }
  const target=account(quoteProgram,Buffer.from(qa.data));
  target.data.set(owner.toBytes(),32);
  target.data[108]=2;
  accounts.set(String(dest),target);
  await assert.rejects(prepare({...r,tokenOnlyClaim:true}));
  qa.data[108]=2;
  assert((await scan()).rows.every(row=>row.quoteFrozen));
  await assert.rejects(prepare(),/frozen/);
  let expected=1;
  if(state===2){
    // Both an exactly filled sale and a pro rata receipt with less than
    // one unit of excess dispense only sale tokens. Keep every other check.
    for(const raised of [40n,41n]){
      la.data.writeBigUInt64LE(raised,256);
      const row=(await scan()).rows.find(row=>row.receipt);
      assert.equal(row.back,0n);
      assert.equal(row.tokenOnlyClaim,true);
      for(const [sourceState,destState] of [[2,2],[2,1],[1,2]]){
        qa.data[108]=sourceState;
        target.data[108]=destState;
        await prepare(row);
        expected++;
      }
      qa.data[108]=2;
      for(const [bytes,i] of [[qa.data,0],[qa.data,32],[qa.data,72],[qa.data,129],[qa.data,108],
        [target.data,0],[target.data,32],[target.data,108],[qm.data,44]]){
        bytes[i]^=1;await assert.rejects(prepare(row));bytes[i]^=1;
      }
    }
    la.data.writeBigUInt64LE(50n,256);
  }
  accounts.delete(String(dest));
  qa.data[108]=1;
  if(qa.data.length===170){
    qa.data[166]=2;await assert.rejects(prepare());qa.data[166]=7;
  }
  if(extensions.length){
    const original=Buffer.from(qm.data);
    for(const type of [1,12,14,20]){
      qm.data[166]=type;await assert.rejects(prepare());
    }
    qm.data=Buffer.from(original);
    qm.data[168]++;await assert.rejects(prepare());
    qm.data=Buffer.from(original);
    if(extensions.includes(19)){
      const start=extensions[0]===19?166:234;
      qm.data[start+4+32]^=1;await assert.rejects(prepare());
      qm.data=Buffer.from(original);
    }
    qm.data=Buffer.concat([original,original.subarray(166)]);
    await assert.rejects(prepare());
    qm.data=original;
  }
  qm.owner=extended?TOKEN:TOKEN_2022;
  const bad=await scan();
  assert(bad.incomplete&&!bad.rows.length);
  await assert.rejects(prepare());
  assert.equal(simulations,expected);
}

test("new quote release reads the recorded vault and simulates claims and refunds only for the original account",async()=>{
  for(const venue of [2,3,4,5]){
    const filename="lean_launch_quote_"+["","","cpmm","damm","creator","dlmm"][venue]+".so";
    const image=process.env.LEAN_LAUNCH_BUILDS?readFileSync(process.env.LEAN_LAUNCH_BUILDS+"/"+filename):Buffer.alloc(80,venue);
    const hash=createHash("sha256").update(image).digest("hex");
    const pinned=[...releases].find(([,pin])=>pin.venue===venue&&pin.quoteMint&&!pin.extendedQuote);
    if(process.env.LEAN_LAUNCH_BUILDS){
      assert.equal(pinned[1].size,image.length);
      assert.equal(pinned[1].hash,hash);
    }
    const [address,pin]=process.env.LEAN_LAUNCH_BUILDS?pinned:
      splitPin(String(key(80+venue)),venue,hash,image.length,true,true);
    const temporary=!releases.has(address);
    if(temporary)releases.set(address,pin);
    try{
      for(const [state,quote,dec] of [[1,key(70),8],[2,key(70),8],[3,key(71),0],[2,USDC,6]]){
        await simulateQuote(address,pin,image,state,quote,dec);
      }
      const program=new PublicKey(address);
      if(venue===4){
        for(const [state,types] of [[1,[]],[2,[18]],[3,[19]],[2,[18,19]],[1,[19,18]]]){
          await simulateQuote(address,pin,image,state,key(74),8,TOKEN_2022,types);
        }
      }else assert.throws(()=>receiptMessage({program,owner,sale,receipt,kind:"refund",
        quoteMint:key(74),quoteProgram:TOKEN_2022},blockhash));
      for(const quoteMint of [null,mint,wsol,native2022]){
        assert.throws(()=>receiptMessage({program,owner,sale,receipt,mint,vault,token:TOKEN,kind:"claim",quoteMint},blockhash));
      }
    }finally{if(temporary)releases.delete(address);}
  }
  const program=new PublicKey(legacy.find(([,pin])=>pin.instant)[0]);
  assert.throws(()=>receiptMessage({program,owner,sale,receipt,kind:"refund",quoteMint:key(70)},blockhash));
});

test("Token-2022 fee and hook raises use a separate pin and shared claim or refund review",async t=>{
  const address="3c9LT6hB32ddjXBZTsYM5rRKK2A3s7YCTCz8VtDYYtKU";
  const pin=releases.get(address),quote=key(74);
  assert(pin.extendedQuote&&pin.quoteMint&&pin.creator&&pin.venue===4);
  assert.equal(pin.size,79960);
  assert.equal(pin.hash,"d0c0f8e2a937703f5e1c68cf9cdc689ad15446193b297606da568227333aa70f");
  const image=process.env.LEAN_LAUNCH_BUILDS?
    readFileSync(process.env.LEAN_LAUNCH_BUILDS+"/lean_launch_extended_quote_creator.so"):Buffer.alloc(pin.size);
  if(process.env.LEAN_LAUNCH_BUILDS){
    assert.equal(pin.size,image.length);
    assert.equal(pin.hash,createHash("sha256").update(image).digest("hex"));
  }
  const prior=[...releases].find(([,r])=>r.venue===4&&r.quoteMint&&!r.extendedQuote)[0];
  for(const kind of ["claim","refund"]){
    const args={owner,sale,receipt,mint,vault,token:TOKEN,kind,quoteMint:quote,quoteProgram:TOKEN_2022};
    const program=new PublicKey(address);
    assert.throws(()=>receiptMessage({...args,program},blockhash));
    const m=receiptMessage({...args,program:new PublicKey(prior)},blockhash);
    m.staticAccountKeys[m.compiledInstructions.at(-1).programIdIndex]=program;
    assert(!receiptPacket(Buffer.from(new VersionedTransaction(m).serialize()).toString("base64")));
  }
  // No remote price or proof calls in this portfolio rendering test.
  t.mock.method(globalThis,"fetch",async()=>({ok:false}));
  const element=tag=>({tag,children:[],append(...entries){this.children.push(...entries);},
    replaceChildren(...entries){this.children=entries;}});
  const document=globalThis.document;
  globalThis.document={createElement:element};
  t.after(()=>{if(document)globalThis.document=document;else delete globalThis.document;});
  for(const [state,types] of [[1,[1]],[2,[14]],[3,[]],[2,[18,1,14,19]]]){
    const {c,scan,qa,qm,la,program,source}=await simulateQuote(address,pin,image,state,quote,8,TOKEN_2022,types);
    const root=element("section");
    await portfolioExtras({owner,connection:c,presales:root,proofs:element("section"),signal:new AbortController().signal});
    const [caption,action]=root.children[0].children;
    assert.equal(action.tag,"a");
    assert(action.href.endsWith("/"+sale+"?collect=1"));
    assert.equal(action.textContent,state===2?"Review claim ↗":"Review refund ↗");
    assert.match(caption.children[1].textContent,/before transfer fees/);
    if(types.length!==4)continue;
    const invalid=async()=>{
      const {rows,incomplete}=await scan();
      assert(incomplete&&!rows.length);
    };
    const accountData=qa.data, mintData=qm.data;
    for(const [entry,bytes] of [[qa,accountData],[qm,mintData]]){
      for(const broken of [bytes.subarray(0,-1),Buffer.concat([bytes,Buffer.alloc(1)]),
          Buffer.concat([bytes,bytes.subarray(166)]),Buffer.from(bytes)]){
        entry.data=broken;
        if(broken.length===bytes.length)entry.data[166]=12;
        await invalid();
      }
      entry.data=bytes;
    }
    for(const offset of [72,109,129,186]){
      qa.data[offset]=1;
      await invalid();
      qa.data[offset]=0;
    }
    for(const offset of [88,106]){
      qm.data=Buffer.from(mintData);
      qm.data.writeUInt16LE(10001,238+offset);
      await invalid();
    }
    qm.data=mintData;
    // A frozen quote vault stays visible. The shared review checks what
    // can actually move at signing time.
    qa.data[108]=2;
    assert((await scan()).rows.every(r=>r.quoteFrozen));
    qa.data[108]=1;
    const [canonical,bump]=saleAuthority(sale,program);
    let alternate;
    for(let i=bump-1;i>=0;i--){
      try{alternate=PublicKey.createProgramAddressSync([Buffer.from("auth"),sale.toBytes(),Buffer.from([i])],program);}
      catch{continue;}
      la.data[8]=i;
      break;
    }
    assert(alternate&&!alternate.equals(canonical));
    await invalid();
    qa.data.set(alternate.toBytes(),32);
    assert.equal((await scan()).rows.length,2);
    la.data[8]=bump;
    const old=await fixture(prior,state);
    old.la.data[9]=1;old.la.data[13]=8;old.la.data.set(source.toBytes(),80);
    qa.data.set(old.auth.toBytes(),32);
    const assets=new Map([[String(source),qa],[String(quote),qm]]);
    assert.throws(()=>presale(old.la,old.program,sale,now,assets));
    qa.data=accountData.subarray(0,170);
    assert.throws(()=>presale(old.la,old.program,sale,now,assets));
    qa.data=accountData.subarray(0,165);
    qa.data.set(saleAuthority(sale,program)[0].toBytes(),32);
    qm.data=mintData.subarray(0,82);
    qa.owner=qm.owner=TOKEN;
    assert.throws(()=>presale(la,program,sale,now,assets));
    await invalid();
  }
});
