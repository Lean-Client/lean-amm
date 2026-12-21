import {PublicKey, SYSVAR_CLOCK_PUBKEY as clock, VersionedTransaction} from "@solana/web3.js";
import {ATA} from "./amm.js";
import {USDC, wsol, native2022, spl, extended, releases, saleAuthority, ownToken, receiptMessage} from "./presaleWire.js";
import {pumpRecord} from "./pump.js";
import {signSwap} from "./swapWallet.js";

// Only transactions assembled and simulated from a live receipt may take
// the receipt path. A version number alone cannot distinguish a swap.
const payments = new WeakSet();
export const isReceiptTransaction = tx => payments.has(tx);
const loader=new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const mainnet="5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const check=ok=>{if(!ok)throw Error("This presale or receipt changed. Refresh the portfolio and review it again.");};
const pk=(d,i)=>new PublicKey(d.subarray(i,i+32));
const word=(d,i)=>d.readBigUInt64LE(i);
const now=a=>{
  check(a?.data.length===40&&String(a.owner)==="Sysvar1111111111111111111111111111111111111");
  const t=a.data.readBigInt64LE(32);
  check(Math.abs(Number(t)-Date.now()/1000)<180);
  return t;
};
const data=(a,program,size,magic)=>{
  check(a?.owner.equals(program)&&!a.executable&&a.data.length===size&&word(a.data,0)===magic);
  return a.data;
};
function contribution(account,program,owner){
  const d=data(account,program,80,0x3130545043524c4cn);
  check(pk(d,40).equals(owner)&&word(d,72)>0n);
  return {sale:pk(d,8),amount:word(d,72)};
}
// Only the pinned extension release permits fees and hooks. Other
// Token-2022 quote mints can carry display metadata only.
function quoteMintLayout(bytes,program,mint,extendedQuote){
  if(bytes.length===82)return true;
  if(!program.equals(extended)||bytes.length<170||bytes.length===355||bytes[165]!==1||bytes.subarray(82,165).some(Boolean))return false;
  const seen=new Set();
  for(let pos=166;pos<bytes.length;){
    if(pos===355&&bytes.length===357)return bytes.readUInt16LE(pos)===0;
    if(pos+4>bytes.length)return false;
    const type=bytes.readUInt16LE(pos),size=bytes.readUInt16LE(pos+2);
    pos+=4;
    if(seen.has(type)||pos+size>bytes.length)return false;
    if(type===18){if(size!==64)return false;}
    else if(type===19){if(size<80||!pk(bytes,pos+32).equals(mint))return false;}
    else if(extendedQuote&&type===1){
      if(size!==108||bytes.readUInt16LE(pos+88)>10000||bytes.readUInt16LE(pos+106)>10000)return false;
    }
    else if(extendedQuote&&type===14){if(size!==64)return false;}
    else return false;
    seen.add(type);
    pos+=size;
  }
  return true;
}
function quoteAccountLayout(d,program,extendedQuote=false){
  if(extendedQuote&&!program.equals(extended))return false;
  if(d.length===165)return true;
  if(!program.equals(extended)||d[165]!==2)return false;
  if(!extendedQuote)return d.length===170&&d.readUInt32LE(166)===7;
  const seen=new Set();
  for(let pos=166;pos<d.length;){
    if(pos+4>d.length)return false;
    const type=d.readUInt16LE(pos),size=d.readUInt16LE(pos+2);
    pos+=4;
    if(seen.has(type)||pos+size>d.length||
      !(type===7&&size===0||type===2&&size===8||type===15&&size===1&&d[pos]===0))return false;
    seen.add(type);
    pos+=size;
  }
  return true;
}

// Resolve a custom mint from the recorded vault. The public sales feed is
// display-only and is never a source of addresses for the wallet.
function quoteAssets(d,release,authority,assets) {
  const quoteDecimals=d[13];
  if(d[9]===0) {
    check(!release.quoteMint&&quoteDecimals===9);
    return {usdc:false,quoteDecimals,quoteMint:null,quoteVault:null};
  }
  check(release.scheduled&&d[9]===1);
  const quoteVault=pk(d,80);
  if(!release.quoteMint){
    check(quoteDecimals===6&&quoteVault.equals(ownToken(authority,USDC,spl)));
    return {usdc:true,quoteDecimals,quoteMint:USDC,quoteVault,quoteProgram:spl};
  }
  const source=assets?.get(String(quoteVault)),v=source?.data,quoteProgram=source?.owner;
  check(source&&!source.executable&&(quoteProgram.equals(spl)||release.creator&&quoteProgram.equals(extended))&&
    quoteAccountLayout(v,quoteProgram,release.extendedQuote)&&
    (v[108]===1||v[108]===2)&&pk(v,32).equals(authority)&&
    [72,109,129].every(offset=>v.readUInt32LE(offset)===0));
  const quoteMint=pk(v,0),mint=assets.get(String(quoteMint)),m=mint?.data;
  check(!quoteMint.equals(PublicKey.default)&&!quoteMint.equals(wsol)&&!quoteMint.equals(native2022)&&!quoteMint.equals(pk(d,16))&&
    mint&&!mint.executable&&mint.owner.equals(quoteProgram)&&
    quoteMintLayout(m,quoteProgram,quoteMint,release.extendedQuote)&&m[45]===1&&m[44]===quoteDecimals&&m.readUInt32LE(0)<=1&&m.readUInt32LE(46)<=1);
  const usdc=quoteMint.equals(USDC);
  check(!usdc||quoteDecimals===6&&quoteProgram.equals(spl));
  return {usdc,quoteDecimals,quoteMint,quoteVault,quoteProgram,quoteFrozen:v[108]===2,
    ...(release.extendedQuote?{extendedQuote:true}:{})};
}
export function presale(account,program,sale,time,assets) {
  const release=releases.get(String(program));
  const d=data(account,program,744,0x3148434e55414c4cn);
  // The extension release verifies the bump chosen at announcement.
  // Direct-payment releases still require the canonical PDA used by
  // receiptMessage. The shared launch review handles extension payouts.
  const [authority,bump]=release?.extendedQuote?
    [PublicKey.createProgramAddressSync([new TextEncoder().encode("auth"),sale.toBytes(),d.subarray(8,9)],program),d[8]]:
    saleAuthority(sale,program);
  const stored=BigInt(d.readUInt32LE(356))+(BigInt(d.readUInt32LE(372))<<32n);
  check(release&&release.venue===d[10]&&(release.capped===null||release.capped===!!stored)&&bump===d[8]&&d[9]<=1&&
        [1,2,3].includes(d[11])&&d[12]<=18&&d[600]<=1);
  const quote=quoteAssets(d,release,authority,assets);
  const start=word(d,184),end=word(d,192),deadline=word(d,200),soft=word(d,208),hard=word(d,216);
  const sold=word(d,224),raised=word(d,256),used=word(d,272);
  check(end>start&&deadline>=end&&hard>=soft&&soft>0n&&(sold>0n||release.pump));
  if(release.pump) pumpRecord(d,sale,program);
  const announced=word(d,176);
  if(release.instant){
    // Only the new family measures the window from a potentially immediate
    // start. The minimum duration applies to the sale, never to the notice.
    const day=86400n, notice=start-announced, duration=end-start;
    check(notice>=0n&&notice<=30n*day&&duration>=day&&duration<=30n*day);
  }
  const capBps=release.creator||release.venue===5||release.pump ? d.readUInt16LE(14) : 0;
  if(release.customSplit){
    check(capBps===d.readUInt16LE(14));
    const minimum=quote.usdc?1000000n:quote.quoteMint?1n:10000000n;
    if(!capBps&&stored)check(stored>=minimum&&stored<=hard);
  }
  if(capBps) check(capBps<=10000 && stored>0n && stored===soft*BigInt(capBps)/10000n);
  const limit=capBps ? (raised>soft?raised:soft)*BigInt(capBps)/10000n : stored;
  const customToken=release.creator && d[465]===1;
  if(release.creator) check(d[465]<=1 && d[464]<=2 && (d[464]!==2 || customToken));
  if(!release.pump&&d[11]===2)check(raised>=soft&&used===(raised>hard?hard:raised));
  const phase=d[11]===2?"claim":d[11]===3?"cancelled":time<start?"upcoming":
    time<end&&!(d[600]&&raised>=hard)?"open":time<end&&release.scheduled?"filled":(time>=end&&raised<soft)||time>=deadline?"refund":"finalize";
  const customSplit=!!release.customSplit && (!release.instant || word(d,232)!==sold*word(d,448)/10000n);
  return {sale,program,authority,owner:pk(d,112),mint:pk(d,16),vault:pk(d,48),decimals:d[12],
    phase,limit,capBps,customToken,customSplit,opensImmediately:!!release.instant&&start===announced,
    sold,raised,used,...quote};
}
export async function position(account,receipt,row,owner) {
  const {amount,sale}=contribution(account,row.program,owner);
  check(row.sale.equals(sale)&&amount<=row.raised);
  if(row.limit){
    const seed=String.fromCharCode(...sale.toBytes().map(x=>48+(x&63)));
    check(amount<=row.limit&&receipt.equals(await PublicKey.createWithSeed(owner,seed,row.program)));
  }
  const claim=row.phase==="claim";
  const back=claim?amount*(row.raised-row.used)/row.raised:
    ["cancelled","refund"].includes(row.phase)?amount:0n;
  // The quote family skips the quote transfer when this individual
  // receipt rounds to zero excess. Earlier USDC programs still require it.
  const tokenOnlyClaim=claim&&back===0n&&releases.get(String(row.program))?.quoteMint===true;
  return {...row,receipt,amount,tokens:claim?amount*row.sold/row.raised:0n,back,tokenOnlyClaim};
}

// Deduplicate vaults and mints for receipts and created launches. Unavailable
// accounts affect only their own rows and are reported as incomplete below.
async function readAssets(c,records,signal) {
  const assets=new Map();
  async function read(keys){
    const unique=[...new Set(keys.map(String))].map(k=>new PublicKey(k));
    for(let i=0;i<unique.length;i+=80){
      signal.throwIfAborted();
      const batch=unique.slice(i,i+80);
      try{
        const accounts=await c.getMultipleAccountsInfo(batch,"finalized");
        batch.forEach((key,j)=>assets.set(String(key),accounts[j]));
      }catch{signal.throwIfAborted();}
    }
  }
  const vaults=[],extendedVaults=new Set();
  for(const {account,program} of records){
    const release=releases.get(String(program));
    if(!release?.quoteMint)continue;
    try{
      const vault=pk(data(account,program,744,0x3148434e55414c4cn),80);
      vaults.push(vault);
      if(release.extendedQuote)extendedVaults.add(String(vault));
    }catch{}
  }
  await read(vaults);
  const mints=[];
  for(const [key,asset] of assets){
    if(asset&&(asset.owner.equals(spl)||asset.owner.equals(extended))&&quoteAccountLayout(asset.data,asset.owner,extendedVaults.has(key)))
      mints.push(pk(asset.data,0));
  }
  await read(mints);
  return assets;
}

// Scan only the two account layouts for this wallet. Each result must match
// the discriminator, release, authority, exact wallet and funding record.
export async function readPresales(c,owner,signal,{receiptsOnly=false}={}) {
  check(await c.getGenesisHash()===mainnet);
  const rows=[],created=[],receipts=[];
  let incomplete=false;
  const filters=receiptsOnly?[[80,40]]:[[80,40],[744,112]];
  const scans=Array.from(releases.keys(),p=>new PublicKey(p)).flatMap(program=>filters.map(([size,offset])=>async()=>{
    signal.throwIfAborted();
    try{
      const items=await c.getProgramAccounts(program,{commitment:"finalized",filters:[{dataSize:size},{memcmp:{offset,bytes:String(owner)}}]});
      for(const {pubkey,account} of items){
        try{
          if(size===80)receipts.push({program,pubkey,account,...contribution(account,program,owner)});
          else created.push({account,program,pubkey});
        }catch{incomplete=true;}
      }
    }catch{incomplete=true;}
  }));
  const worker=async()=>{while(scans.length)await scans.shift()();};
  await Promise.all([worker(),worker(),worker()]);
  signal.throwIfAborted();
  const time=now(await c.getAccountInfo(clock,"finalized"));
  const funded=[];
  for(let i=0;i<receipts.length;i+=80){
    signal.throwIfAborted();
    const batch=receipts.slice(i,i+80);
    try{
      const sales=await c.getMultipleAccountsInfo(batch.map(r=>r.sale),"finalized");
      batch.forEach((r,j)=>funded.push({account:sales[j],program:r.program,r}));
    }catch{incomplete=true;}
  }
  const assets=await readAssets(c,[...funded,...created],signal);
  for(const {account,program,r} of funded)try{
    rows.push(await position(r.account,r.pubkey,presale(account,program,r.sale,time,assets),owner));
  }catch{incomplete=true;}
  for(const x of created)try{
    const r=presale(x.account,x.program,x.pubkey,time,assets);
    check(r.owner.equals(owner));
    rows.push(r);
  }catch{incomplete=true;}
  return {rows,incomplete};
}
const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),x=>x.toString(16).padStart(2,"0")).join("");
async function checkRelease(program,programData,executable,storage) {
  const pin=releases.get(String(program)),d=storage?.data;
  check(pin&&executable?.owner.equals(loader)&&executable.executable&&executable.data.length===36&&
    executable.data.readUInt32LE()===2&&pk(executable.data,4).equals(programData)&&
    storage?.owner.equals(loader)&&!storage.executable&&d.length>=45+pin.size&&d.readUInt32LE()===3&&d[12]===0&&
    !d.subarray(45+pin.size).some(Boolean)&&await hash(d.subarray(45,45+pin.size))===pin.hash);
}

async function simulateReceipt(connection,tx,replaceRecentBlockhash,ensureCurrent) {
  let result;
  try {
    result=await connection.simulateTransaction(tx,{commitment:"confirmed",sigVerify:false,replaceRecentBlockhash});
  } catch { /* Keep provider errors and logs out of the wallet message. */ }
  ensureCurrent?.();
  const value=result?.value, err=value?.err;
  if(err===null)return;
  if(err==="BlockhashNotFound")throw Error("This transaction expired. Refresh your receipt and try again. Nothing was sent.");
  if(err==="InsufficientFundsForFee")throw Error("This wallet needs more SOL for the network fee. Nothing was sent.");
  if(err==="InvalidAccountForFee")throw Error("Solana couldn’t use the connected account as the fee payer. Check the wallet’s SOL account. Nothing was sent.");
  if(err?.InsufficientFundsForRent)throw Error("This transaction would leave an account below the minimum SOL balance for rent. Nothing was sent.");
  // Custom error 1 is program-specific. Attribute it to token account
  // rent only when the failed creation also reports a SOL shortfall.
  const failed=err?.InstructionError;
  if(Array.isArray(failed)&&Number.isSafeInteger(failed[0])&&failed[1]?.Custom===1){
    const ix=tx.message.compiledInstructions[failed[0]];
    if(ix?.data[0]===1&&ATA.equals(tx.message.staticAccountKeys[ix.programIdIndex])&&
      Array.isArray(value.logs)&&value.logs.some(line=>typeof line==="string"&&/\binsufficient lamports\b/i.test(line)))
      throw Error("This wallet needs more SOL for the network fee and rent to create a token account. Nothing was sent.");
  }
  throw Error("Receipt simulation failed. Refresh the portfolio and review your receipt. Nothing was sent.");
}

export async function payment(c,owner,r,current) {
  if(releases.get(String(r.program))?.extendedQuote)throw Error("Review raise token fees and transfer hooks on the Fair Launch page.");
  check(current()&&r.receipt&&["claim","refund","cancelled"].includes(r.phase)&&await c.getGenesisHash()===mainnet);
  const {sale,receipt,program,mint,vault}=r;
  const [pd]=PublicKey.findProgramAddressSync([program.toBytes()],loader);
  const keys=[program,pd,sale,receipt,mint,vault,clock];
  if(releases.get(String(program))?.quoteMint){
    check(r.quoteVault&&r.quoteMint&&r.quoteProgram);
    keys.push(r.quoteVault,r.quoteMint,ownToken(owner,r.quoteMint,r.quoteProgram));
  }
  const accounts=await c.getMultipleAccountsInfo(keys,"finalized");
  const [p,d,s,a,ma,va,time]=accounts;
  await checkRelease(program,pd,p,d);
  const assets=new Map(keys.map((k,i)=>[String(k),accounts[i]]));
  const fresh=await position(a,receipt,presale(s,program,sale,now(time),assets),owner);
  check(current()&&fresh.mint.equals(mint)&&fresh.vault.equals(vault)&&fresh.phase===r.phase&&fresh.usdc===r.usdc&&fresh.amount===r.amount&&
    fresh.quoteDecimals===r.quoteDecimals&&String(fresh.quoteProgram)===String(r.quoteProgram)&&
    String(fresh.quoteMint)===String(r.quoteMint)&&String(fresh.quoteVault)===String(r.quoteVault)&&
    fresh.tokens===r.tokens&&fresh.back===r.back&&fresh.decimals===r.decimals);
  if(fresh.quoteFrozen&&!fresh.tokenOnlyClaim)throw Error("The raise token issuer has frozen this vault. A payment requires the issuer to thaw it.");
  // Custom mints may require hook accounts and deduct a transfer tax.
  // Their full launch page checks both before asking the wallet to sign.
  if(fresh.customToken && fresh.phase==="claim") throw Error("Review token controls and claim from the Fair Launch page.");
  const kind=r.phase==="claim"?"claim":"refund",token=ma?.owner;
  let create=false;
  if(kind==="claim"){
    check(ma&&!ma.executable&&ma.data.length>=82&&ma.data[44]===r.decimals&&ma.data[45]===1&&
      va&&!va.executable&&va.owner.equals(token)&&va.data.length>=165&&pk(va.data,0).equals(mint)&&
      pk(va.data,32).equals(fresh.authority)&&word(va.data,64)>=fresh.tokens);
    const to=await c.getAccountInfo(ownToken(owner,mint,token),"finalized");
    create=to===null;
    if(!create)check(to.owner.equals(token)&&!to.executable&&to.data.length>=165&&pk(to.data,0).equals(mint)&&pk(to.data,32).equals(owner));
  }
  if(fresh.quoteMint){
    const [source,to]=releases.get(String(program)).quoteMint?[accounts[7],accounts[9]]:
      await c.getMultipleAccountsInfo([fresh.quoteVault,ownToken(owner,USDC,spl)],"finalized");
    const valid=(a,wallet)=>a&&!a.executable&&a.owner.equals(fresh.quoteProgram)&&quoteAccountLayout(a.data,a.owner)&&
      (a.data[108]===1||fresh.tokenOnlyClaim&&a.data[108]===2)&&a.data.readUInt32LE(109)===0&&
      pk(a.data,0).equals(fresh.quoteMint)&&pk(a.data,32).equals(wallet);
    check(valid(source,fresh.authority)&&word(source.data,64)>=fresh.back&&(to===null||valid(to,owner)));
  }
  const {blockhash}=await c.getLatestBlockhash("confirmed");
  const tx=new VersionedTransaction(receiptMessage({owner,sale,receipt,program,kind,token,mint,vault,create,
    quoteMint:fresh.quoteMint,quoteVault:fresh.quoteVault,quoteProgram:fresh.quoteProgram},blockhash));
  const ensureCurrent=()=>check(current());
  await simulateReceipt(c,tx,true,ensureCurrent);
  payments.add(tx);
  return {tx,signers:[],beforeSign:ensureCurrent,ensureCurrent};
}

export async function verifyReceipt(connection,tx,signed,{current,reviewFee}) {
  check(isReceiptTransaction(tx)&&tx.version===0&&tx.message.header.numRequiredSignatures===1&&
    !tx.message.addressTableLookups.length);
  if(signed.length>1232)throw Error("Wallet checks made this transaction too large. Nothing was sent.");
  // Copy only the blockhash onto a private copy of the approved receipt.
  // Keep signSwap strict and force a recheck even for a blockhash-only edit.
  const expected=VersionedTransaction.deserialize(tx.serialize()).message;
  const {recentBlockhash}=VersionedTransaction.deserialize(signed).message;
  const requireSimulation=expected.recentBlockhash!==recentBlockhash;
  expected.recentBlockhash=recentBlockhash;
  // Keep the wallet's exact blockhash for the unsigned recheck.
  return signSwap(expected,signed,[],{current,reviewFee,requireSimulation,
    simulate:unsigned=>simulateReceipt(connection,unsigned,false,current)});
}
