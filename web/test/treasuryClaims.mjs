// Offline, unsigned. Use the same pinned executable as test/v2deployment.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PublicKey, SYSVAR_CLOCK_PUBKEY, SystemInstruction, SystemProgram } from "@solana/web3.js";
import { ATA, TOKEN, TOKEN_2022, ataOf, authority } from "../src/amm.js";
import { V2_PROGRAM, V2_GENESIS, V2_UPGRADE_AUTHORITY } from "../src/v2deployment.js";
import {
  BUYBACK_RESERVE, CLAIM_OWNER, LEAN, WSOL, USDC, inspectClaims,
  claimInstructions, buildClaimTransaction, buildReserveSweep,
} from "../treasury/claims.mjs";

const elf = readFileSync(process.env.LEAN_AMM_V2_TEST_ELF || new URL("../../build/lean_amm_v2.so", import.meta.url));
const pk = value => new PublicKey(value);
const pub = label => {
  for (let n = 0; ; n++) {
    const bytes = createHash("sha256").update(label + n).digest();
    if (PublicKey.isOnCurve(bytes)) return pk(bytes);
  }
};
const copy = (key,d,offset) => pk(key).toBuffer().copy(d,offset);
const program = pk(V2_PROGRAM), owner = pk(CLAIM_OWNER), blockhash = pub("blockhash").toBase58();
const reserve = pk(BUYBACK_RESERVE), temporary = pub("temporary"), payer = pub("payer");
const loader = pk("BPFLoaderUpgradeab1e11111111111111111111111");
const [programData] = PublicKey.findProgramAddressSync([program.toBuffer()],loader);
const unknown = pub("unknown mint").toBase58();
const spl = mint => mint === LEAN ? TOKEN_2022 : TOKEN;
const destination = mint => ataOf(owner,pk(mint),spl(mint));
const decimals = mint => mint === WSOL ? 9 : 6;
const minRent = 2039280;

function fixture() {
  const records = new Map(), discovery = [];
  const get = key => records.get(key.toBase58()) ?? null;
  function account(address,owner,size,executable=false) {
    const data = Buffer.alloc(size);
    records.set(address.toBase58(),{owner,data,executable});
    return data;
  }
  const p = account(program,loader,36,true);
  p.writeUInt32LE(2); copy(programData,p,4);
  const data = account(programData,loader,45+2*elf.length);
  data.writeUInt32LE(3); data.writeBigUInt64LE(100n,4);
  data[12] = 1; copy(V2_UPGRADE_AUTHORITY,data,13); elf.copy(data,45);
  const clock = account(SYSVAR_CLOCK_PUBKEY,pk("Sysvar1111111111111111111111111111111111111"),40);
  clock.writeBigUInt64LE(201n,0); clock.writeBigInt64LE(1000n,32);
  function token(address,mint,authority,balance) {
    const d = account(address,spl(mint),mint === LEAN ? 170 : 165);
    copy(mint,d,0); copy(authority,d,32); d.writeBigUInt64LE(balance,64);
    d[108] = 1;
    if (mint === WSOL) d.writeUInt32LE(1,109);
    if (mint === LEAN) d.set([2,7,0,0,0],165);
    return d;
  }
  for (const mint of [WSOL,USDC,LEAN,unknown]) {
    const d = account(pk(mint),spl(mint),mint === LEAN ? 170 : 82);
    d[44] = decimals(mint); d[45] = 1;
    if (mint === LEAN) d.set([1,18,0,0,0],165);
  }
  token(destination(LEAN),LEAN,owner,12n);
  function pool(mints,amounts,mode) {
    const name = "pool " + discovery.length, address = pub(name);
    const [auth,bump] = authority(program,address);
    const d = account(address,program,1024);
    d.write("LEANAMM2"); d[8] = bump; d[11] = mode; copy(auth,d,144);
    d.writeBigUInt64LE(1000n,208); d.writeBigUInt64LE(10_000_000n,288);
    const vaults = mints.map((mint,i) => {
      const vault = pub(name + " vault " + i);
      d[9+i] = decimals(mint); copy(mint,d,16+32*i); copy(vault,d,80+32*i);
      d.writeBigUInt64LE(500n,176+8*i); d.writeBigUInt64LE(20n,256+8*i);
      d.writeBigUInt64LE(amounts[i],272+8*i);
      token(vault,mint,auth,520n+amounts[i]);
      return vault;
    });
    // Discovery reports old protocol counters. The snapshot supersedes them.
    const discoveryData = Buffer.from(d);
    discoveryData.fill(0,272,288);
    discovery.push({pubkey:address,account:{...get(address),data:discoveryData}});
    return {address,auth,vaults,d};
  }
  const legacy = pool([WSOL,LEAN],[234n,99n],0);
  pool([unknown,USDC],[18n,1000n],0);
  pool([LEAN,WSOL],[0n,37n],1);
  const connection = {
    getGenesisHash: async () => V2_GENESIS,
    async getMultipleAccountsInfo(keys,commitment) {
      assert.equal(commitment,"finalized");
      assert.deepEqual(keys,[program,programData]);
      return keys.map(get);
    },
    async getProgramAccounts(id,options) {
      assert(id.equals(program));
      assert.deepEqual(options,{commitment:"finalized",minContextSlot:101,withContext:true,
        filters:[{dataSize:1024},{memcmp:{offset:0,bytes:"DkvLjahoKds"}}]});
      return {context:{slot:200},value:discovery};
    },
    async getMultipleAccountsInfoAndContext(keys,options) {
      assert.equal(options.commitment,"finalized");
      assert(options.minContextSlot >= 200 && keys.length <= 100);
      return {context:{slot:201},value:keys.map(get)};
    },
  };
  return {connection,legacy,pool,get,token,data,discovery};
}

const {connection,legacy} = fixture();
const rows = await inspectClaims(connection);
const [sol,lean,other,usdc,empty,quote] = rows;
assert.equal(rows.length,6);
assert(rows.every(r => r.slot === 201 && Object.isFrozen(r)));
assert.deepEqual(rows.map(r => r.amount),[234n,99n,18n,1000n,0n,37n]);
assert.deepEqual(rows.map(r => r.symbol),["WSOL","LEAN",null,"USDC","LEAN","WSOL"]);
assert.deepEqual(rows.map(r => r.supported),[true,true,false,true,true,true]);
assert.equal(sol.destination,"4myDUhBroDUW25hsqXamWCayY1C7pyBBdgCN3dqX9ojt");
assert.equal(lean.destination,"2FKVjxGi65e1ii6XsNz3fHqgVbfrERpaizX5SGmNZtdx");
assert.match(other.reason,/Unsupported/);
assert.throws(() => claimInstructions(other,payer),/supported/);
assert.throws(() => claimInstructions(empty,payer),/No protocol fees/);
assert.throws(() => claimInstructions({...sol,destination:payer.toBase58()},payer),/supported/);
assert.throws(() => claimInstructions({...sol},payer),/supported/);
for (const row of [sol,lean,usdc,quote]) {
  const ixs = claimInstructions(row,payer);
  assert.equal(ixs.length,row === lean ? 1 : 2);
  if (ixs.length === 2) {
    const [create] = ixs;
    assert(create.programId.equals(ATA));
    assert.deepEqual([...create.data],[1]);
    assert.deepEqual(create.keys.map(k => k.pubkey),
      [payer,destination(row.mint),owner,pk(row.mint),SystemProgram.programId,spl(row.mint)]);
  }
  const ix = ixs.at(-1);
  assert(ix.programId.equals(program));
  assert.deepEqual([...ix.data],[6,row.side,0]);
  assert(ix.keys.every(k => !k.isSigner));
  assert.deepEqual(ix.keys.map(k => k.isWritable),[true,false,false,true,true,false]);
  assert.deepEqual(ix.keys.map(k => k.pubkey),
    [pk(row.pool),pk(row.authority),pk(row.mint),pk(row.vault),destination(row.mint),spl(row.mint)]);
  const tx = buildClaimTransaction(row,payer,blockhash);
  assert.equal(tx.version,0);
  assert.deepEqual(tx.message.staticAccountKeys.slice(0,tx.message.header.numRequiredSignatures),[payer]);
  assert(tx.signatures.every(s => s.every(b => b === 0)));
}

const sweep = buildReserveSweep(sol,reserve,temporary,minRent,blockhash);
const {message} = sweep;
assert.equal(sweep.version,0);
assert.equal(sweep.serialize().length,666);
assert.equal(sweep.signatures.length,3);
assert(sweep.signatures.every(s => s.every(b => b === 0)));
assert.deepEqual(message.header,{numRequiredSignatures:3,numReadonlySignedAccounts:1,numReadonlyUnsignedAccounts:5});
assert.deepEqual(message.addressTableLookups,[]);
assert.deepEqual(message.staticAccountKeys,[reserve,temporary,owner,legacy.address,legacy.vaults[0],
  SystemProgram.programId,TOKEN,pk(WSOL),program,legacy.auth]);
const [create,init,claim,close] = message.compiledInstructions;
assert.deepEqual(message.compiledInstructions.map(ix => [ix.programIdIndex,...ix.accountKeyIndexes]),
  [[5,0,1],[6,1,7],[8,3,9,7,4,1,6],[6,1,0,2]]);
const decoded = SystemInstruction.decodeCreateAccount({programId:SystemProgram.programId,
  keys:[{pubkey:reserve},{pubkey:temporary}],data:Buffer.from(create.data)});
assert.deepEqual(decoded,{fromPubkey:reserve,newAccountPubkey:temporary,lamports:minRent,space:165,programId:TOKEN});
assert.deepEqual([...init.data],[18,...owner.toBytes()]);
assert.deepEqual([...claim.data],[6,0,0]);
assert.deepEqual([...close.data],[9]);
assert.deepEqual([...buildReserveSweep(quote,BUYBACK_RESERVE,temporary,minRent,blockhash)
  .message.compiledInstructions[2].data],[6,1,0]);
for (const invalid of [owner,reserve,legacy.address,destination(WSOL),PublicKey.default])
  assert.throws(() => buildReserveSweep(sol,reserve,invalid,minRent,blockhash));
for (const invalid of [lean,other,usdc,{...sol}])
  assert.throws(() => buildReserveSweep(invalid,reserve,temporary,minRent,blockhash));
assert.throws(() => buildReserveSweep(sol,payer,temporary,minRent,blockhash),/reserve/);
for (const rent of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1])
  assert.throws(() => buildReserveSweep(sol,reserve,temporary,rent,blockhash),/rent/);

for (const [mutate,error] of [
  [f => f.connection.getGenesisHash = async () => "wrong",/mainnet/],
  [f => f.data[46] ^= 1,/pinned build/],
  [f => f.discovery.push(f.discovery[0]),/Duplicate/],
  [f => f.legacy.d[144] ^= 1,/authority/],
  [f => f.legacy.d[80] ^= 1,/identities/],
  [f => f.get(f.legacy.vaults[0]).data[32] ^= 1,/vault/],
  [f => f.connection.getMultipleAccountsInfoAndContext = async () => ({context:{slot:199},value:[]}),/stale/],
]) {
  const f = fixture();
  mutate(f);
  await assert.rejects(inspectClaims(f.connection),error);
}
for (const mutate of [
  d => d[32] ^= 1, d => d[0] ^= 1, d => d[108] = 2,
  d => d[72] = 1, d => d[129] = 1, d => d[109] = 0,
]) {
  const f = fixture();
  mutate(f.token(destination(WSOL),WSOL,owner,1n));
  const [blocked] = await inspectClaims(f.connection);
  assert.match(blocked.reason,/destination/);
  assert.throws(() => claimInstructions(blocked,payer));
}
const impaired = fixture();
impaired.get(impaired.legacy.vaults[1]).data.writeBigUInt64LE(618n,64);
assert.equal((await inspectClaims(impaired.connection))[0].supported,false);
const extension = fixture();
const changedMint = extension.get(pk(LEAN));
changedMint.data = Buffer.concat([changedMint.data.subarray(0,166),Buffer.from([3,0,32,0]),payer.toBuffer()]);
assert.match((await inspectClaims(extension.connection))[1].reason,/mint controls/);
const many = fixture();
for (let i=0; i<20; i++) many.pool([WSOL,USDC],[100n,0n],0);
assert.equal((await inspectClaims(many.connection)).length,46);
console.log("Treasury claims: pinned snapshots, asset restrictions, ATA claims and atomic WSOL reserve sweeps passed");
