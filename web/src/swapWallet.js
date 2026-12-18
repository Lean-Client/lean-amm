// Compare resolved privileges, instructions and account positions. Phantom
// can recompile the message and add assertions. Never strip those from the
// transaction we simulate, co-sign and send.
import { Buffer } from "buffer";
import { VersionedTransaction } from "@solana/web3.js";
import { LIGHTHOUSE, swapAssertion } from "./v2deployment.js";

export { LIGHTHOUSE };
const BUDGET="ComputeBudget111111111111111111111111111111";
const check=(ok,message="The wallet changed the instructions or account permissions. Nothing was sent.")=>{
  if(!ok)throw Error(message);
};

function describe(m,tables) {
  const keys=m.getAccountKeys({addressLookupTableAccounts:tables});
  const resolve=i=>{
    check(Number.isInteger(i) && i>=0 && i<keys.length);
    return keys.get(i).toBase58();
  };
  const names=Array.from({length:keys.length},(_,i)=>resolve(i));
  check(new Set(names).size===names.length);
  const roles=[], calls=[], seen=new Set();
  let price=0n, units, assertions=0;
  for(const ix of m.compiledInstructions) {
    const program=resolve(ix.programIdIndex), accounts=ix.accountKeyIndexes.map(resolve);
    const data=Buffer.from(ix.data);
    if(program===LIGHTHOUSE){
      // Packet size bounds the guard count. A wallet may check several
      // fields of each account separately, including temporary WSOL.
      assertions++;
      check(swapAssertion(data,accounts) &&
        !accounts.some(k=>k===LIGHTHOUSE||k===BUDGET),
        `Unsupported Lighthouse instruction (type ${data[0]??"?"}, log ${data[1]??"?"}, ${accounts.length} accounts, ${data.length} bytes). Nothing was sent.`);
    }else if(program===BUDGET){
      const tag=data[0];
      check(!accounts.length && !seen.has(tag) && [2,3,4].includes(tag) && data.length===(tag===3?9:5));
      seen.add(tag);
      if(tag===2){units=data.readUInt32LE(1); check(units>0 && units<=1400000);}
      if(tag===3)price=data.readBigUInt64LE(1);
      if(tag===4)check(data.readUInt32LE(1)>0 && data.readUInt32LE(1)<=67108864);
    }else calls.push([program,accounts,data.toString("hex")]);
  }
  for(const [i,k] of names.entries()){
    const signer=m.isAccountSigner(i),writable=m.isAccountWritable(i);
    if(k===LIGHTHOUSE || k===BUDGET) {
      check(!signer && !writable && (k===LIGHTHOUSE?assertions:seen.size));
    }else roles.push([k,signer,writable]);
  }
  const signers=names.slice(0,m.header.numRequiredSignatures);
  const fee=(price*BigInt(units??1400000)+999999n)/1000000n;
  return {terms:JSON.stringify([signers,roles.sort(),calls]),fee,price,units,assertions};
}

// Wallets may renumber the slots when recompiling a v0 message. Match
// each table and access class independently. describe() still checks
// the resolved account at every instruction position in the original order.
function lookupSlots(message) {
  const sorted=indices=>Array.from(indices).sort((a,b)=>a-b);
  return JSON.stringify(message.addressTableLookups.map(row=>[
    row.accountKey.toBase58(),sorted(row.writableIndexes),sorted(row.readonlyIndexes)
  ]));
}

export function compareSwap(original,returned,tables=[]) {
  check((original.version===returned.version || (original.version==="legacy" && returned.version===0)) &&
    lookupSlots(original)===lookupSlots(returned),
    "The wallet changed the transaction format or lookup tables. Nothing was sent.");
  check(original.recentBlockhash===returned.recentBlockhash,
    "The wallet changed the blockhash. Refresh and review again. Nothing was sent.");
  const was=describe(original,tables), now=describe(returned,tables);
  check(!was.assertions && now.terms===was.terms);
  return {...now,previousFee:was.fee};
}

export async function signSwap(original,bytes,signers,{tables=[],simulate,requireSimulation=false,reviewFee,current=()=>{}}={}) {
  const wire=Buffer.from(bytes);
  check(wire.length<=1232,"Wallet checks made this transaction too large. Nothing was sent.");
  const tx=VersionedTransaction.deserialize(wire),m=tx.message;
  check(wire.equals(Buffer.from(tx.serialize())) && tx.signatures.length===1+signers.length &&
    m.header.numRequiredSignatures===tx.signatures.length && tx.signatures.slice(1).every(sig=>!sig.some(Boolean)));
  const reviewed=Buffer.from(original.serialize()), message=Buffer.from(m.serialize());
  const details=compareSwap(original,m,tables);
  const api=globalThis.crypto?.subtle;
  check(api,"This browser cannot verify the wallet signature.");
  const pk=await api.importKey("raw",original.staticAccountKeys[0].toBytes(),"Ed25519",false,["verify"]);
  check(await api.verify("Ed25519",pk,tx.signatures[0],message),
    "The signature does not match the connected wallet. Nothing was sent.");
  current();
  if(requireSimulation || !message.equals(reviewed)){
    check(simulate,"The wallet changed the reviewed transaction. Nothing was sent.");
    await simulate(new VersionedTransaction(m),details);
    current();
    if(details.fee>details.previousFee){
      check(reviewFee && await reviewFee(details.fee,details.previousFee,details.units===undefined),
        "The priority fee was not approved. Nothing was sent.");
    }
  }
  current();
  check(message.equals(Buffer.from(m.serialize())));
  if(signers.length)tx.sign(signers);
  check(tx.signatures.every(s=>s.some(Boolean)) && message.equals(Buffer.from(tx.message.serialize())));
  return tx.serialize();
}
