// Read-only discovery and unsigned ClaimProtocol messages for the pinned V2
// build. The payer only funds network fees and, when needed, one token account.
import {
  PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { TOKEN, TOKEN_2022, WSOL as native, ataOf, createAtaIx } from "../src/amm.js";
import { LEAN } from "../src/dayPrices.js";
import { readPool } from "../src/v2.js";
import { inspectPoolSnapshot, USDC as usd } from "../src/v2accounts.js";
import { POOL_MAGIC, POOL_SIZE, V2_ENABLED, V2_PROGRAM } from "../src/v2deployment.js";
import { readDeployment } from "../src/v2verify.js";

// LeanAmmV2/Entry.lean pins the owner of the receiving token account. This
// remains true even if the deployment's upgrade authority is later revoked.
export const CLAIM_OWNER = "FPgQsNzM9kyPYP9bVM5513mDJNbqKGLkAtirSGC9h37F";
export const BUYBACK_RESERVE = "5PHS2HPbzMHQ5PVWMJMdABqhUNoZdKvLjqDfybHdySk8";
export const WSOL = native.toBase58(), USDC = usd.toBase58();
export { LEAN };
// Existing base-denominated fees are collected to the fee owner only.
export const RTM="GSCcgumuunx1zS6MyGANdspuq2mMKjouZvo3oP6PQV8R";
export const FEELESS="7HaEjhEbuwvtFmXMQCPAFzUDztnGkRkA3GLpapTYf2Ti";
const owner = new PublicKey(CLAIM_OWNER), program = new PublicKey(V2_PROGRAM);
const assets = new Map([
  [WSOL, { symbol: "WSOL", decimals: 9, program: TOKEN }],
  [USDC, { symbol: "USDC", decimals: 6, program: TOKEN }],
  [RTM, { symbol: "RTM", decimals: 6, program: TOKEN }],
  [FEELESS, { symbol: "FEELESS", decimals: 6, program: TOKEN_2022 }],
  [LEAN, { symbol: "LEAN", decimals: 6, program: TOKEN_2022 }],
]);
const checked = new WeakSet();
const key = value => new PublicKey(value);
const check = (condition, message) => { if (!condition) throw Error(message); };

// The destination can only be the owner's associated account. For Token-2022
// allow the ATA's ImmutableOwner extension and no other account extensions.
function validDestination(account, mint, tokenProgram) {
  if (!account || account.executable || !account.owner.equals(tokenProgram)) return false;
  const d = Buffer.from(account.data);
  const validSize = tokenProgram.equals(TOKEN)
    ? d.length === 165
    : d.length === 170 && d.subarray(165).equals(Buffer.from([2,7,0,0,0]));
  return validSize && key(d.subarray(0,32)).equals(mint) && key(d.subarray(32,64)).equals(owner) &&
    d[108] === 1 && d.readUInt32LE(72) === 0 && d.readUInt32LE(129) === 0 &&
    d.readUInt32LE(109) === Number(mint.equals(native));
}

function inspectSide(pool, side, slot, snapshot) {
  const state = side === 0 ? pool.a : pool.b;
  const info = side === 0 ? pool.infoA : pool.infoB;
  const mint = state.mint.toBase58(), asset = assets.get(mint);
  const destination = ataOf(owner, state.mint, info.program).toBase58();
  const account = snapshot.get(destination);
  let reason = null;
  if (!asset) reason = "Unsupported fee mint";
  else if (pool.impaired || pool.blocked) reason = "Pool or vault checks failed";
  else if (!asset.program.equals(info.program) || asset.decimals !== info.decimals)
    reason = "Unexpected fee mint program or decimals";
  // LEAN has a metadata pointer and token metadata. Never forward a hook,
  // transfer fee, permanent delegate or other unreviewed extension.
  else if (asset.program.equals(TOKEN_2022) && (info.flags & ~((1 << 18) | (1 << 19))))
    reason = "Unsupported token mint controls";
  else if (account !== null && !validDestination(account, state.mint, info.program))
    reason = "Invalid or restricted protocol destination";
  const row = Object.freeze({
    slot, pool: pool.address.toBase58(), mode: pool.mode, side, authority: pool.auth.toBase58(),
    mint, vault: state.vault.toBase58(), tokenProgram: info.program.toBase58(),
    destination, owner: CLAIM_OWNER, decimals: state.decimals, symbol: asset?.symbol ?? null,
    amount: state.protocol, supported: reason === null, reason, needsAta: account === null,
  });
  if (row.supported) checked.add(row);
  return row;
}

// Both sides are inspected, including legacy pools with WSOL on side A.
// Read the pool again alongside the vaults, mints, Clock and destinations
// at one finalized bank per batch. Discovery amounts never drive a claim.
export async function inspectClaims(connection) {
  check(V2_ENABLED, "AMM v2 is disabled");
  const deployment = await readDeployment(connection);
  const floor = Number(deployment.slot) + 1;
  const discovery = await connection.getProgramAccounts(program, {
    commitment: "finalized", minContextSlot: floor, withContext: true,
    filters: [{dataSize: POOL_SIZE}, {memcmp: {offset: 0, bytes: POOL_MAGIC}}],
  });
  let minContextSlot = discovery.context.slot;
  check(Number.isSafeInteger(minContextSlot) && minContextSlot >= floor, "Stale pool discovery");
  const pools = discovery.value.map(({pubkey: address, account}) => {
    check(account.owner.equals(program) && !account.executable, "Wrong pool owner");
    const {a,b} = readPool(account.data, key);
    return {program, address, mintA:a.mint, mintB:b.mint, vaultA:a.vault, vaultB:b.vault};
  });
  check(new Set(pools.map(p => p.address.toBase58())).size === pools.length, "Duplicate pool");
  const rows = [];
  // At most 18 * 5 pool accounts, five destinations and one clock.
  const destinations = [...assets].map(([mint,a]) => ataOf(owner, key(mint), a.program));
  for (let start = 0; start < pools.length; start += 18) {
    const batch = pools.slice(start, start + 18);
    const keys = [SYSVAR_CLOCK_PUBKEY, ...destinations,
      ...batch.flatMap(p => [p.address,p.mintA,p.mintB,p.vaultA,p.vaultB])];
    const unique = [...new Set(keys.map(k => k.toBase58()))];
    const {context, value} = await connection.getMultipleAccountsInfoAndContext(unique.map(key),
      {commitment: "finalized", minContextSlot});
    check(Number.isSafeInteger(context.slot) && context.slot >= minContextSlot &&
      value.length === unique.length, "Incomplete or stale claim snapshot");
    minContextSlot = context.slot;
    const snapshot = new Map(unique.map((k,i) => [k,value[i]]));
    for (const p of batch) {
      const accounts = [p.address,p.mintA,p.mintB,p.vaultA,p.vaultB,SYSVAR_CLOCK_PUBKEY];
      const pool = inspectPoolSnapshot(p, accounts.map(k => snapshot.get(k.toBase58())));
      for (const side of [0,1]) rows.push(inspectSide(pool, side, context.slot, snapshot));
    }
  }
  return rows;
}

const meta = (address, isWritable = false, isSigner = false) => ({pubkey: key(address), isWritable, isSigner});
const signer = address => {
  const k = key(address);
  check(PublicKey.isOnCurve(k.toBytes()) && !k.equals(PublicKey.default), "Invalid claim signer");
  return k;
};

// A claim drains the selected protocol counter as of execution. The AMM
// requires the destination's mint and owner, but does not require an ATA.
function claimIx(row, destination) {
  check(checked.has(row), "Expected a supported row from inspectClaims");
  check(row.amount > 0n, "No protocol fees accrued");
  return new TransactionInstruction({
    programId: program,
    keys: [meta(row.pool,true), meta(row.authority), meta(row.mint), meta(row.vault,true),
      meta(destination,true), meta(row.tokenProgram)],
    data: Buffer.from([6,row.side,0]),
  });
}

export function claimInstructions(row, payer) {
  const claim = claimIx(row, row?.destination);
  const feePayer = signer(payer);
  return row.needsAta ? [createAtaIx(feePayer,owner,key(row.mint),key(row.tokenProgram)), claim] : [claim];
}

export function buildClaimTransaction(row, payer, blockhash) {
  const instructions = claimInstructions(row,payer);
  const message = new TransactionMessage({payerKey:key(payer), recentBlockhash:blockhash, instructions});
  return new VersionedTransaction(message.compileToV0Message());
}

// Optional atomic SOL route. Unlike a plain claim, closing the temporary
// native account requires the fee owner's signature. Its rent returns to
// the same reserve that funded it. Never close or spend an existing ATA.
export function buildReserveSweep(row, reserve, temporaryPublicKey, rentLamports, blockhash) {
  const payerKey = signer(reserve), temporary = signer(temporaryPublicKey);
  check(payerKey.toBase58() === BUYBACK_RESERVE, "Unexpected buyback reserve");
  check(row?.mint === WSOL, "Reserve sweep requires wrapped SOL");
  const claim = claimIx(row, temporary);
  check(![CLAIM_OWNER,BUYBACK_RESERVE,row.destination,row.pool,row.authority,row.vault,
    WSOL,V2_PROGRAM,TOKEN.toBase58()].includes(temporary.toBase58()), "Use a fresh temporary account");
  check(Number.isSafeInteger(rentLamports) && rentLamports > 0, "Invalid native account rent");
  const instructions = [
    SystemProgram.createAccount({
      fromPubkey:payerKey, newAccountPubkey:temporary, lamports:rentLamports, space:165, programId:TOKEN,
    }),
    new TransactionInstruction({
      programId:TOKEN, data:Buffer.concat([Buffer.from([18]),owner.toBuffer()]),
      keys:[meta(temporary,true),meta(native)],
    }),
    claim,
    new TransactionInstruction({
      programId:TOKEN, data:Buffer.from([9]),
      keys:[meta(temporary,true),meta(payerKey,true),meta(owner,false,true)],
    }),
  ];
  const message = new TransactionMessage({payerKey,recentBlockhash:blockhash,instructions});
  return new VersionedTransaction(message.compileToV0Message());
}
