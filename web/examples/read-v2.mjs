// Optional read-only Solana adapter. Keep RPC calls outside the router's
// quote implementation. Call this with a connection to a trusted provider.
import { PublicKey } from "@solana/web3.js";
import { verifyDeployment } from "../src/v2client.js";
import { POOL_MAGIC, POOL_SIZE } from "../src/v2deployment.js";
import { accountPlan, updateClassic } from "./route-v2.mjs";

export async function discover(connection) {
  const {program,slot} = await verifyDeployment(connection);
  const scan = await connection.getProgramAccounts(program, {
    commitment:"finalized", withContext:true, minContextSlot:Number(slot),
    filters:[{dataSize:POOL_SIZE}, {memcmp:{offset:0,bytes:POOL_MAGIC}}],
  });
  const markets = [];
  for (const {pubkey,account} of scan.value) {
    try {
      markets.push({address:pubkey, accounts:accountPlan(pubkey,account), slot:scan.context.slot});
    } catch { /* Skip a malformed header without losing other pools. */ }
  }
  return markets;
}

export async function refresh(connection, market) {
  // For a long-running service monitor the executable separately and
  // invalidate cached quotes on any deployment change.
  const {program,slot} = await verifyDeployment(connection);
  const batch = await connection.getMultipleAccountsInfoAndContext(market.accounts, {
    commitment:"finalized", minContextSlot:Math.max(market.slot, Number(slot))
  });
  const rows = market.accounts.map((pubkey,i) => ({pubkey,account:batch.value[i]}));
  const pool = updateClassic(rows);
  if (!pool.address.equals(new PublicKey(market.address)) || !pool.program.equals(program) ||
      pool.clock.slot !== BigInt(batch.context.slot)) throw Error("Snapshot does not match the requested market");
  return {pool,slot:batch.context.slot};
}
