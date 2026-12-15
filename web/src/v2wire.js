// Solana transaction v1 (SIMD-0385). This version describes the wire format,
// independently of the AMM program version. Layout and canonical key ordering
// follow solana-message and solana-transaction 5.1.0 (wincode).
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";
import { LIGHTHOUSE, swapAssertion } from "./v2deployment.js";

export const V1_MAX_SIZE = 4096;
export const V1_LOADED_BYTES = 64*1024*1024;
const prefix=0x81, fixed=42, signatureSize=64;
const invalid="Invalid Solana v1 transaction";
const check=(ok,reason=invalid)=>{if (!ok) throw Error(reason);};
const pub=k=>new PublicKey(k);
const name=k=>k.toBase58();
const budget="ComputeBudget111111111111111111111111111111";

// Rust CompiledKeys uses a BTreeMap ordered by raw address bytes. The payer
// comes first, followed by writable signers, read-only signers, writable
// unsigned addresses, then read-only unsigned addresses.
function compile(payer,instructions) {
  const all=new Map();
  const add=(key,signer,writable)=>{
    const k=pub(key), id=name(k);
    const row=all.get(id) || {id,bytes:k.toBuffer(),signer:false,writable:false};
    row.signer ||= signer;
    row.writable ||= writable;
    all.set(id,row);
  };
  const wallet=name(pub(payer));
  add(payer,true,true);
  for (const ix of instructions) {
    check(name(pub(ix.programId))!==budget,"Set the v1 compute budget in its header");
    add(ix.programId,false,false);
    check(Array.isArray(ix.keys) && ix.keys.length<=255 && ix.data instanceof Uint8Array &&
      ix.data.length<=65535);
    for (const m of ix.keys) {
      check(typeof m.isSigner==="boolean" && typeof m.isWritable==="boolean");
      add(m.pubkey,m.isSigner,m.isWritable);
    }
  }
  const rank=k=>k.id===wallet ? -1 : (k.signer ? 0 : 2)+(k.writable ? 0 : 1);
  const rows=[...all.values()].sort((a,b)=>rank(a)-rank(b) || Buffer.compare(a.bytes,b.bytes));
  const signers=rows.filter(r=>r.signer).length;
  check(rows.length<=64 && signers<=12,"Too many Solana v1 accounts or signers");
  const index=new Map(rows.map((r,i)=>[r.id,i]));
  const headers=Buffer.alloc(instructions.length*4);
  const payloads=[];
  instructions.forEach((ix,i)=>{
    const pid=index.get(name(pub(ix.programId)));
    check(pid!==0,"A fee payer cannot be a program");
    headers[4*i]=pid;
    headers[4*i+1]=ix.keys.length;
    headers.writeUInt16LE(ix.data.length,4*i+2);
    payloads.push(Buffer.from(ix.keys.map(m=>index.get(name(pub(m.pubkey))))),Buffer.from(ix.data));
  });
  return {rows,signers,headers,payloads};
}

export function buildV1(payer,instructions,priorityMicroLamports=0,computeUnitLimit=600000) {
  check(Array.isArray(instructions) && instructions.length>0 && instructions.length<=64);
  check(Number.isSafeInteger(computeUnitLimit) && computeUnitLimit>0 && computeUnitLimit<=1400000,
    "Invalid v1 compute unit limit");
  check((typeof priorityMicroLamports==="bigint" || Number.isSafeInteger(priorityMicroLamports)) &&
    priorityMicroLamports>=0,"Invalid v1 priority price");
  const fee=(BigInt(priorityMicroLamports)*BigInt(computeUnitLimit)+999999n)/1000000n;
  check(fee<1n<<64n,"Invalid v1 priority fee");
  const {rows,signers,headers,payloads}=compile(payer,instructions);
  const header=Buffer.alloc(fixed);
  header[0]=prefix;
  header[1]=signers;
  header[2]=rows.filter(r=>r.signer && !r.writable).length;
  header[3]=rows.filter(r=>!r.signer && !r.writable).length;
  header.writeUInt32LE(15,4); // total priority in lamports + CU limit + loaded bytes
  header[40]=instructions.length;
  header[41]=rows.length;
  const config=Buffer.alloc(16);
  config.writeBigUInt64LE(fee);
  config.writeUInt32LE(computeUnitLimit,8);
  config.writeUInt32LE(V1_LOADED_BYTES,12);
  const size=fixed+32*rows.length+config.length+headers.length+
    payloads.reduce((n,b)=>n+b.length,0)+signatureSize*signers;
  check(size<=V1_MAX_SIZE,"Solana v1 transaction exceeds 4,096 bytes");
  // Signatures follow the message without any count prefix.
  return Uint8Array.from(Buffer.concat([header,...rows.map(r=>r.bytes),config,headers,
    ...payloads,Buffer.alloc(signatureSize*signers)]));
}

export function inspectV1(wire) {
  check(wire instanceof Uint8Array && wire.length>=fixed && wire.length<=V1_MAX_SIZE);
  const b=Buffer.from(wire);
  const count=b[1], signedRO=b[2], unsignedRO=b[3], mask=b.readUInt32LE(4);
  const ni=b[40], nk=b[41], end=b.length-signatureSize*count;
  check(b[0]===prefix && count>0 && count<=12 && signedRO<count && ni<=64 &&
    nk<=64 && nk>=count+unsignedRO && !(mask&~31) && ((mask&3)===0 || (mask&3)===3));
  let at=fixed;
  const take=n=>{
    check(at+n<=end);
    at+=n;
    return b.subarray(at-n,at);
  };
  const accountKeys=Array.from({length:nk},()=>pub(take(32)));
  check(new Set(accountKeys.map(name)).size===nk);
  const priorityFee=mask&3 ? take(8).readBigUInt64LE() : 0n;
  const computeUnitLimit=mask&4 ? take(4).readUInt32LE() : 0;
  const loadedAccountsDataSizeLimit=mask&8 ? take(4).readUInt32LE() : 0;
  const heapSize=mask&16 ? take(4).readUInt32LE() : 32768;
  check(heapSize>=32768 && heapSize<=262144 && heapSize%1024===0);
  const headers=Array.from({length:ni},()=>take(4));
  const instructions=headers.map(h=>{
    check(h[0]>0 && h[0]<nk);
    const accounts=take(h[1]);
    const keys=[...accounts].map(i=>{
      check(i<nk);
      return {pubkey:accountKeys[i],isSigner:i<count,isWritable:i<count ? i<count-signedRO : i<nk-unsignedRO};
    });
    return new TransactionInstruction({programId:accountKeys[h[0]],keys,data:take(h.readUInt16LE(2))});
  });
  check(at===end);
  return {message:b.subarray(0,end),signerKeys:accountKeys.slice(0,count),accountKeys,instructions,
    signatures:Array.from({length:count},(_,i)=>b.subarray(end+i*signatureSize,end+(i+1)*signatureSize)),
    blockhash:name(pub(b.subarray(8,40))),priorityFee,computeUnitLimit,loadedAccountsDataSizeLimit,heapSize};
}

export function stampV1(wire,blockhash) {
  const {signatures}=inspectV1(wire);
  check(signatures.every(s=>!s.some(Boolean)),"Cannot change a signed transaction");
  const hash=pub(blockhash).toBytes();
  check(hash.some(Boolean),"A recent blockhash is required");
  const result=Uint8Array.from(wire);
  result.set(hash,8);
  return result;
}

function subtle() {
  check(globalThis.crypto?.subtle,"This browser cannot check Solana v1 signatures");
  return globalThis.crypto.subtle;
}

async function signedBy(key,message,signature) {
  if (!signature.some(Boolean)) return false;
  const api=subtle();
  try {
    const publicKey=await api.importKey("raw",key.toBytes(),"Ed25519",false,["verify"]);
    return await api.verify("Ed25519",publicKey,signature,message);
  } catch { return false; }
}

// Only generated non-payer accounts sign locally. The wallet signs the exact
// version-prefixed message. No signer material is serialized into the packet.
export async function partialSignV1(wire,signers) {
  const result=Uint8Array.from(wire);
  const {message,signatures,signerKeys}=inspectV1(result);
  check(message.subarray(8,40).some(Boolean),"Stamp a recent blockhash first");
  check(Array.isArray(signers));
  const api=subtle(), used=new Set();
  for (const signer of signers) {
    const index=signerKeys.findIndex(k=>k.equals(signer.publicKey));
    check(index>0 && !used.has(index) && !signatures[index].some(Boolean),"Unexpected v1 signer");
    used.add(index);
    // Standard Ed25519 PrivateKeyInfo around the ephemeral 32-byte seed.
    const der=Buffer.alloc(48);
    der.set(Buffer.from("302e020100300506032b657004220420","hex"));
    let signature;
    try {
      const secret=signer.secretKey;
      check(secret instanceof Uint8Array && secret.length===64);
      der.set(secret.subarray(0,32),16);
      const key=await api.importKey("pkcs8",der,"Ed25519",false,["sign"]);
      signature=new Uint8Array(await api.sign("Ed25519",key,message));
    } catch { throw Error("Cannot sign the temporary v1 accounts on this device"); }
    finally { der.fill(0); }
    check(await signedBy(signerKeys[index],message,signature),"Temporary v1 signer mismatch");
    result.set(signature,message.length+index*signatureSize);
  }
  return result;
}

export async function verifyV1(expectedPartialWire,walletSignedWire) {
  const expected=inspectV1(expectedPartialWire), actual=inspectV1(walletSignedWire);
  check(expected.message.subarray(8,40).some(Boolean) && expected.message.equals(actual.message),
    "Wallet changed the reviewed Solana v1 message");
  for (const [i,sig] of actual.signatures.entries()) {
    check(!expected.signatures[i].some(Boolean) || expected.signatures[i].equals(sig),
      "Wallet changed a previous signature");
    check(await signedBy(actual.signerKeys[i],actual.message,sig),"Missing or invalid Solana v1 signature");
  }
  return Uint8Array.from(Buffer.concat([actual.message,...actual.signatures]));
}

// Compare account roles, not compiled indexes. An inserted Lighthouse
// program can move the other readonly keys without changing their meaning.
function launchIntent(info) {
  const {message,accountKeys,signerKeys,instructions}=info;
  const terms=[],roles=[];
  let guards=0;
  for(const ix of instructions){
    const accounts=ix.keys.map(k=>name(k.pubkey));
    if(name(ix.programId)===LIGHTHOUSE){
      check(swapAssertion(ix.data,accounts) && !accounts.includes(LIGHTHOUSE),
        "Unsupported Lighthouse check. Nothing was sent.");
      guards++;
    } else terms.push([name(ix.programId),accounts,ix.data.toString("hex")]);
  }
  for(const [i,key] of accountKeys.entries()){
    const signer=i<signerKeys.length;
    const writable=signer ? i<signerKeys.length-message[2] : i<accountKeys.length-message[3];
    if(name(key)===LIGHTHOUSE)check(guards && !signer && !writable);
    else roles.push([name(key),signer,writable]);
  }
  return JSON.stringify([info.blockhash,signerKeys.map(name),roles.sort(),terms,
    info.heapSize,info.loadedAccountsDataSizeLimit,message.readUInt32LE(4)]);
}

// The payer signs first. Revalidate wallet changes before any local signer.
export async function finishV1(expected,returned,signers,{simulate,current=()=>{},reviewFee}={}) {
  const wire=Uint8Array.from(returned);
  const a=inspectV1(expected), b=inspectV1(wire);
  check(a.signatures.every(s=>!s.some(Boolean)) && b.signatures.slice(1).every(s=>!s.some(Boolean)) &&
    a.signerKeys[0].equals(b.signerKeys[0]) && await signedBy(a.signerKeys[0],b.message,b.signatures[0]),
    "Wallet changed the signer or returned an invalid signature. Nothing was sent.");
  current();
  if(!a.message.equals(b.message)){
    check(simulate && launchIntent(a)===launchIntent(b) && b.computeUnitLimit>0 && b.computeUnitLimit<=1400000,
      "The wallet changed the launch instructions. Nothing was sent.");
    const unsigned=wire.slice();
    unsigned.fill(0,b.message.length);
    await simulate({message:b.message.slice(),serialize:()=>unsigned});
    current();
    if(b.priorityFee>a.priorityFee){
      check(reviewFee && await reviewFee(b.priorityFee,a.priorityFee,false),
        "The priority fee was not approved. Nothing was sent.");
      current();
    }
  }
  const complete=await partialSignV1(wire,signers);
  current();
  return verifyV1(wire,complete);
}

export function base64V1(wire) {
  inspectV1(wire);
  return Buffer.from(wire).toString("base64");
}
