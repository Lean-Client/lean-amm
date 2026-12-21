// This lazy module is given one public address. It never connects to a
// wallet provider and has no signing callback.
import { Connection, PublicKey } from "@solana/web3.js";
import { readPresales } from "./presaleReceipts.js";

export async function checkWallet(address, signal) {
  const connection=new Connection(location.origin+"/api/rpc",{
    commitment:"finalized",disableRetryOnRateLimit:true,
    fetch:(url,opts)=>fetch(url,{...opts,signal,credentials:"omit",redirect:"error"})
  });
  return readPresales(connection,new PublicKey(address),signal,{receiptsOnly:true});
}
