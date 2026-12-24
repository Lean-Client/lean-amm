// Mainnet release and ABI at rebasedag/rebase-protocol, revision
// 21067e0c5433e5dcde1573f72913d26c8b1112b8, config/ and programs/farm/.
// No addresses, fees, instruction bytes or extra accounts from a listing.
import { createHash } from "node:crypto";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

const key = x => new PublicKey(x);
const pda = (id, ...seeds) => PublicKey.findProgramAddressSync(seeds.map(x =>
  typeof x === "string" ? Buffer.from(x) : x.toBuffer()), key(id))[0].toBase58();
const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
const sys = "11111111111111111111111111111111";
const token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const associated = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const mint = "5tConchMtiR35zP76Vbz1uv8xoG5APhwchX36Cj8base";
const recipient = "J4Yg7EzCHGca3wL2c6aadMXr61NeCzNTk1gCuEbW6GjV";
export const router = {
  program:"3KJ6NJxvb9oWT5xQ4XnNhnYfXVZ6QiMqztf1KV3nxfZN", slot:484347611, size:231864,
  hash:"b1f1d4a73818cefc3f3e37883ce57bebaf3a663b507b8603230fb86083da5a48",
  code:"e38516f74abaaf834f76c1771f170fe067ae629b28def1c5ff5fad86945b6365",
  statements:[
    "895d036ba95bffa20ee41cd41b362f4d4b18f0b2ab6de6ae531e331292164c0d",
    "11af44358b2440ccb820c45614a4dfb0ef3163659f82f5a211181b288dcae9ea",
    "30ba14e8cf64fdd3466d0c7bacae7ce3ce51200aa641a0050b6f8a3071fadd31"
  ]
};
export const observer = {
  program:"9r6KKsvm1iubwQgDKstKQqyZJxXr7KYA9MvAPBvAb1R", slot:484346565, size:94608,
  hash:"2acfcf8035ee2ba94db171f149a125d365e8810d7c229ca270ae13d6cd4c1ae6",
  code:"1a62db7fdccb000ee413ed6701ddbb38def17026aea4717e82aba796c0e50528",
  statements:["4837669c1869842cb56c66c2280ccd79150d4430a0dc41ab32a2fbb77c048779"]
};
export const previous = {
  program:"HxfTvwGHNXTeZL91YRoJ13LseDE5M4bHdxZSK7s7V2Ya", slot:484332183, size:231864,
  hash:"31b44792676757b718ce5644d5a30668eb42a3750eda071477617e6f80a0eebd",
  code:"084f2738f5eac0497e521059e53b326410e200494029f308f610b47e52535e87",
  statements:[
    "9fc92fa229bd2185d79658ca51336671e97f5ee2e3ae19cf5473cae6993b38e4",
    "f029cf3d30660fbdbb6862a776a031a098efc9a65107b393f267d713eb13317c",
    "d708378caf891446f43d0bbdb8465f08877a48434f2f8e7eab175caa7192ca5c"
  ]
};
const id = router.program, farm = pda(id,"farm"), issuer = pda(id,"mint");
const SCALE=10n**18n;
const u64 = (data,offset) => data.readBigUInt64LE(offset);
const u128 = (data,offset) => u64(data,offset) + (u64(data,offset+8)<<64n);
const at = (data,n) => key(data.subarray(n,n+32)).toBase58();
const funded = n => Number.isSafeInteger(n) && n >= 0;
const final = {commitment:"finalized"};
const stakeOf = wallet => pda(id,"stake",key(wallet));
const ataOf = wallet => pda(associated,key(wallet),key(token),key(mint));
const programData = pin => pda(loader,key(pin.program));
class Refusal extends Error {}
const check = (ok,m) => { if(!ok) throw new Refusal(m); };
export const diagnostic = err => err instanceof Refusal ? err.message :
  "A required mainnet read was unavailable. Refresh and retry.";
const malformed = "Unexpected account owner, encoding, size or balance.";
function read(row, owner, size, executable=false) {
  check(row?.owner===owner && row.executable===executable && funded(row.lamports) &&
    row.data?.[1]==="base64" && typeof row.data[0]==="string",malformed);
  const data=Buffer.from(row.data[0],"base64");
  check(data.length===size && data.toString("base64")===row.data[0],malformed);
  return data;
}
function release(pin, rows) {
  const program=read(rows[0],loader,36,true), code=read(rows[1],loader,pin.size+45);
  check(program.readUInt32LE()===2 && at(program,4)===programData(pin) &&
    code.readUInt32LE()===3 && u64(code,4)===BigInt(pin.slot) && code[12]===0 &&
    createHash("sha256").update(code.subarray(45)).digest("hex")===pin.hash,
    "Mainnet does not match the frozen program release.");
}
function accountState(rows,{wallet,stakeRent}) {
  const [pool,reward,user,position,destination]=rows;
  const b=read(pool,id,73), m=read(reward,token,82);
  check(b[0]===2 && u64(b,65)<=u64(b,33) && u64(b,49)<=u64(b,57),"Farm is inactive or inconsistent.");
  check(m.readUInt32LE()===1 && at(m,4)===issuer && m[44]===6 && m[45]===1 && m.readUInt32LE(46)===0,
    "Reward mint authority, decimals or freeze control differs from the release.");
  const s={total:u64(b,1),supply:u64(m,36),issued:u64(b,33),claimed:u64(b,65)};
  s.index=u128(b,17);
  const remaining=s.issued-s.claimed;
  check(u64(b,57)>=100000000000n && u64(b,41)<86400n && (s.total>0n||u64(b,41)===0n) &&
    s.supply+remaining<=u64(b,49) && s.index<=s.issued*SCALE,"Farm issuance does not reconcile with the reward mint.");
  if(!wallet) return s;
  read(user,sys,0);
  s.balance=BigInt(user.lamports);
  s.staked=s.checkpoint=s.unpaid=0n;
  s.positionBalance=BigInt(position?.lamports??0);
  if(position?.owner===sys) read(position,sys,0);
  else if(position!==null){
    const p=read(position,id,49);
    s.staked=u64(p,1);
    s.checkpoint=u128(p,9);
    s.unpaid=u128(p,25);
    check(p[0]===2 && u64(p,41)===0n && s.checkpoint<=s.index &&
      s.unpaid+s.staked*(s.index-s.checkpoint)<=remaining*SCALE &&
      s.staked<=s.total && s.positionBalance>=s.staked+stakeRent,"Stake account has invalid accounting or rent coverage.");
  }
  s.tokenBalance=0n;
  if(destination?.owner===sys) read(destination,sys,0);
  else if(destination!==null) {
    const d=read(destination,token,165);
    check(at(d,0)===mint && at(d,32)===wallet && d[108]===1 &&
      d.readUInt32LE(72)===0 && d.readUInt32LE(109)===0 && d.readUInt32LE(129)===0,
      "The reward account must be initialized, wallet-owned and free of delegates and close authority.");
    s.tokenBalance=u64(d,64);
  }
  return s;
}
export const terms={
  asset:"SOL",farm,reward_mint:mint,reward_decimals:6,deposit_fee_bps:0,
  rewards:"Net stake and time determine a share of reBase issuance. Emissions pause at zero stake and halve at supply milestones.",
  exit:"Full withdrawal only. Principal returns with whole reward units. Stake rent and fractional rewards remain in the position.",
  risks:["A failed reward mint blocks the entire exit, even though principal is held separately.",
    "Model proofs leave runtime behavior and equivalence to the executable open. Simulations describe one bank state.",
    "Rewards are paid in reBase. Price, Meteora liquidity and future emissions can change.",
    "This adapter selects 0% deposit fee. Other interfaces can charge up to 5%."],
  reference:"https://github.com/rebasedag/rebase-protocol/tree/21067e0c5433e5dcde1573f72913d26c8b1112b8/programs/farm"
};
const rentDue=(amount,account) => {
  const gap=amount-BigInt(account?.lamports??0);
  return gap>0n?gap:0n;
};
export async function loadState(rpc,wallet,withdraw=false,minContextSlot=0){
  const pins=withdraw?[router]:[router,observer];
  const addresses=[farm,mint,...(wallet?[wallet,stakeOf(wallet),ataOf(wallet)]:[])];
  const base=withdraw?addresses:[...addresses,recipient];
  const keys=[...base,...pins.flatMap(p=>[p.program,programData(p)])];
  check(new Set([...keys,sys,issuer,token,associated]).size===keys.length+4 &&
    (!wallet || PublicKey.isOnCurve(key(wallet).toBytes())),"Use a distinct on-curve system wallet.");
  const rent=async length=>{
    const amount=await rpc("getMinimumBalanceForRentExemption",[length,final]);
    check(funded(amount)&&amount>0,"Account rent unavailable.");
    return BigInt(amount);
  };
  const [genesis,batch,stakeRent,ataRent]=await Promise.all([
    rpc("getGenesisHash",[]),rpc("getMultipleAccounts",[keys,{...final,minContextSlot,encoding:"base64"}]),
    wallet?rent(49):null,wallet?rent(165):null
  ]);
  const rows=batch?.value,slot=batch?.context?.slot;
  check(genesis==="5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" && funded(slot) &&
    slot>=Math.max(minContextSlot,router.slot) && Array.isArray(rows) && rows.length===keys.length,
    "Mainnet snapshot is missing or stale.");
  pins.forEach((pin,i)=>release(pin,rows.slice(base.length+i*2)));
  const fee=withdraw?null:rows[addresses.length];
  if(!withdraw && fee!==null) read(fee,sys,0);
  const state=accountState(rows,{wallet,stakeRent});
  return {slot,addresses,wallet,stakeRent,state,feeBalance:BigInt(fee?.lamports??0),
    stakeCost:wallet?rentDue(stakeRent,rows[3]):null,ataCost:wallet?rentDue(ataRent,rows[4]):null,
    createAta:!!wallet && rows[4]?.owner!==token};
}

const meta=(pubkey,isWritable=false,isSigner=false)=>({pubkey:key(pubkey),isSigner,isWritable});
function instructions(wallet,amount,createAta) {
  const shared=[meta(wallet,true,true),meta(farm,true),meta(stakeOf(wallet),true)];
  const dst=meta(ataOf(wallet),true);
  const list=[];
  if(amount){
    const data=Buffer.alloc(11);
    data[0]=10;
    data.writeBigUInt64LE(amount,1); // fee u16 remains zero
    list.push(new TransactionInstruction({programId:key(id),data,keys:[...shared,meta(recipient,true),meta(sys)]}));
  }
  const deposit=list.slice();
  if(createAta) list.push(new TransactionInstruction({programId:key(associated),data:Buffer.of(1),
    keys:[shared[0],dst,meta(wallet),meta(mint),meta(sys),meta(token)]}));
  list.push(new TransactionInstruction({programId:key(id),data:Buffer.of(11),
    keys:[...shared,meta(mint,true),dst,meta(issuer),meta(token)]}));
  return {deposit,exit:list};
}
const asWire=ix=>({program_id:ix.programId.toBase58(),data_base64:ix.data.toString("base64"),
  accounts:ix.keys.map(k=>({pubkey:k.pubkey.toBase58(),is_signer:k.isSigner,is_writable:k.isWritable}))});
const simError="Simulation failed or the expected balance changes did not match. Refresh and inspect the exit.";
async function simulate(rpc,s,block,ixs,amount,exit) {
  const {wallet,slot,addresses,state:before}=s;
  const message=new TransactionMessage({payerKey:key(wallet),recentBlockhash:block.blockhash,
    instructions:ixs}).compileToV0Message();
  const tx=new VersionedTransaction(message);
  const unsigned=Buffer.from(tx.serialize()).toString("base64");
  const observed=amount?[...addresses,recipient]:addresses;
  const [fee,simulation]=await Promise.all([
    rpc("getFeeForMessage",[Buffer.from(message.serialize()).toString("base64"),{...final,minContextSlot:slot}]),
    rpc("simulateTransaction",[unsigned,{...final,minContextSlot:slot,sigVerify:false,encoding:"base64",
      accounts:{encoding:"base64",addresses:observed}}])
  ]);
  const result=simulation?.value,atSlot=simulation?.context?.slot;
  check(funded(fee?.value) && fee.value>0 && fee.value<=100000 && fee.context?.slot>=slot &&
    funded(atSlot) && atSlot>=slot && atSlot-slot<=150 && result?.err===null &&
    Array.isArray(result.accounts) && result.accounts.length===observed.length,simError);
  const network=BigInt(fee.value), rent=(amount?s.stakeCost:0n)+(exit?s.ataCost:0n);
  const after=accountState(result.accounts,s);
  const principal=amount+before.staked;
  const rewards=after.tokenBalance-before.tokenBalance;
  const earned=before.unpaid+before.staked*(after.index-before.checkpoint);
  check(after.index>=before.index && after.checkpoint===after.index && after.issued>=before.issued &&
    rewards===(exit?earned/SCALE:0n) && after.unpaid===(exit?earned%SCALE:earned),simError);
  if(amount) {
    const payee=result.accounts.at(-1);
    if(payee)read(payee,sys,0);
    check(BigInt(payee?.lamports??0)===s.feeBalance,simError);
  }
  check(after.staked===(exit?0n:principal) && after.total===before.total+amount-(exit?principal:0n) &&
    after.positionBalance===before.positionBalance+amount+(amount?s.stakeCost:0n)-(exit?principal:0n) &&
    after.balance===before.balance-network-rent-amount+(exit?principal:0n) &&
    (!exit || result.accounts[4]?.owner===token) &&
    rewards>=0n && (exit || rewards===0n) &&
    after.supply===before.supply+rewards && after.claimed===before.claimed+rewards,simError);
  return {slot:atSlot,network_fee_lamports:String(network),rent_lamports:String(rent),
    reward_base_units:String(rewards),instructions:ixs.map(asWire),transaction_base64:unsigned};
}
export async function prepare(rpc,s,amount) {
  check(amount>0n||s.state.staked>0n,"No active position to withdraw.");
  const latest=await rpc("getLatestBlockhash",[{...final,minContextSlot:s.slot}]);
  const block=latest?.value;
  check(latest?.context?.slot>=s.slot && funded(block?.lastValidBlockHeight) &&
    typeof block.blockhash==="string" && key(block.blockhash).toBase58()===block.blockhash,
    "A current blockhash could not be obtained.");
  const {deposit,exit}=instructions(s.wallet,amount,s.createAta);
  // The diagnostic packet never leaves the server. Its wallet and stake
  // deltas must show a full exit, including any pre-existing position.
  const trial=await simulate(rpc,s,block,exit,amount,true);
  const preview=amount?await simulate(rpc,s,block,deposit,amount,false):trial;
  return {...preview,status:"simulated",program:id,wallet:s.wallet,cluster:"mainnet-beta",
    action:amount?"deposit":"withdraw_all",last_valid_block_height:block.lastValidBlockHeight,
    amount_lamports:String(amount||s.state.staked),stake:s.addresses[3],destination:s.addresses[4],
    ...(amount?{credited_lamports:String(amount),fee_lamports:"0",exit_simulation:{
      slot:trial.slot,principal_lamports:String(amount+s.state.staked),reward_base_units:trial.reward_base_units,
      extra_ata_rent_lamports:String(s.ataCost),scope:"Same-transaction deposit and full exit only. Future exits can differ."}}:{}),
    blockers:[],unsigned:true,review:"Recheck the program, signer, accounts, fees and amounts. Simulate again before separate wallet approval. No signature or broadcast."};
}
