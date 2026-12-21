// Explicit, read-only pre-release check. Excluded from automatic test runs.
// No wallet file, signature or submit method. Do not print upstream errors.
import { Connection, PublicKey } from "@solana/web3.js";
import { ataOf } from "../src/amm.js";
import { SOL, LEAN } from "../src/dayPrices.js";
import { titanPacket } from "../src/titanRelay.js";
import { getTitanQuote, isTitanConfigured } from "../src/titanServer.js";
import { buildExternal, titanRoute } from "../src/routes.js";

async function review() {
  if (!isTitanConfigured()) {
    console.error("Portal check skipped. Configure a staging key and enable Titan for this process only.");
    return false;
  }
  const address=process.env.TITAN_REVIEW_ADDRESS;
  const rpc=process.env.MAINNET_RPC_URL;
  if (!address || !rpc || new URL(rpc).protocol!=="https:") {
    console.error("Set TITAN_REVIEW_ADDRESS to a funded public address and supply a private HTTPS mainnet reader.");
    return false;
  }
  const wallet=new PublicKey(address);
  if (!PublicKey.isOnCurve(wallet)) return false;
  const connection=new Connection(rpc,{commitment:"confirmed",disableRetryOnRateLimit:true,
    fetch:(url,options)=>fetch(url,{...options,redirect:"error",signal:AbortSignal.timeout(6500)})});
  const presets={
    SOL:[SOL,10000000n,9], USDC:["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",500000n,6],
    LEAN:[LEAN,1000000000n,6],
  };
  const pair=process.env.TITAN_REVIEW_PAIR??"SOL-USDC";
  if (!/^(SOL|USDC|LEAN)-(SOL|USDC|LEAN)$/.test(pair)) return false;
  const [sell,buy]=pair.split("-");
  if (sell===buy) return false;
  const [from,amount,decIn]=presets[sell], [to,,decOut]=presets[buy];
  const terms={from,to,amount,slip:50};
  const mints=[new PublicKey(from),new PublicKey(to)];
  const [a,b]=await connection.getMultipleAccountsInfo(mints,"confirmed");
  const start=Date.now();
  const result=await getTitanQuote({inputMint:terms.from,outputMint:terms.to,amount:String(terms.amount),slippageBps:terms.slip});
  if (result.status!==200) {
    console.error("No eligible Titan Exchange quote. Internal status",result.status);
    return false;
  }
  const best=titanRoute(result.quote,terms,{decIn,decOut,progIn:a.owner,progOut:b.owner},start);
  console.log("Decoded Titan Exchange quote. Checking the unsigned wallet simulation.");
  const built=await buildExternal(connection,wallet,{...best,best},20000);
  built.ensureCurrent();
  if (built.signers.length || built.tx.signatures.some(sig=>sig.some(Boolean))) return false;
  const options={encoding:"base64",commitment:"confirmed",replaceRecentBlockhash:true,sigVerify:false,
    accounts:{encoding:"base64",addresses:[wallet,ataOf(wallet,mints[0],a.owner),
      ataOf(wallet,mints[1],b.owner)].map(String)}};
  const read=async keys=>{
    const rows=await connection.getMultipleAccountsInfo(keys.map(k=>new PublicKey(k)),"confirmed");
    return rows.map(row=>({...row,owner:String(row.owner),data:[row.data.toString("base64"),"base64"]}));
  };
  const bytes=Buffer.from(built.tx.serialize()).toString("base64");
  if (!await titanPacket([bytes,options],true,read)) {
    console.error("The site relay rejected the simulation packet.");
    return false;
  }
  console.log("Unsigned "+pair+" simulation and relay checks passed. No submission.");
  return true;
}
try { if (!await review()) process.exitCode=1; }
catch {
  console.error("Portal check failed. Verify configuration, supported route, wallet balance and simulation before rollout.");
  process.exitCode=1;
}
