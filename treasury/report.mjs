// A separate process authenticates only public status. It receives no
// transaction credentials. No report or API response can trigger a trade.
import fs from "node:fs";
import {sign} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";

const read=name=>fs.readFileSync(name,"utf8");
async function post(){
  const d=JSON.parse(read("journal.json")),result=read("last-check.out");
  const last=fs.statSync("last-check.out").mtimeMs;
  if(Date.now()-last>280000)throw Error();
  let liquid=0n,funds=d.sales.reduce((n,s)=>n+BigInt(s.raw),0n);
  for(const e of d.events){
    funds+=BigInt(e.delta);
    if(e.ok && e.kind==="sweep")liquid+=(BigInt(e.raw)+1n)/2n;
  }
  const ledger=funds-liquid-20000000n;
  const recorded=[...result.matchAll(/^spendable-lamports (\d+)$/gm)].at(-1);
  const max=recorded && BigInt(recorded[1])<ledger?BigInt(recorded[1]):ledger;
  const action=d.pending || d.pause || /^(stopped|worker failed)/m.test(result)?"paused":
    /^finalized buy /m.test(result)?"bought":/^buy skipped impact/m.test(result)?"impact":
    /^buy skipped price/m.test(result)?"price":/^buy skipped /m.test(result)?"route":
    /^no eligible buy/m.test(result)?"cooldown":/^reserve floor/m.test(result)?"funds":"paused";
  const impact=Number(result.match(/^impact-pct (\d+\.\d+)$/m)?.[1]);
  const report={checkedAt:new Date(last).toISOString(),nextCheckAt:new Date(last+1500000).toISOString(),
    action,impactPct:Number.isFinite(impact)&&impact<=1000?impact:null,
    liquidityRaw:String(liquid),availableRaw:String(max>0n?max:0n)};
  const signature=sign(null,Buffer.from("lean-revenue/1\n"+JSON.stringify(report)),read("status.pem")).toString("base64");
  for(let i=0;i<3;i++){
    try{
      const r=await fetch("https://amm.leanclient.app/api/worker-status",{method:"POST",redirect:"error",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({report,signature}),signal:AbortSignal.timeout(8000)});
      if(r.status===204){console.log("status published",action);return}
    }catch{}
    await delay(1500*(i+1));
  }
  throw Error();
}
post().catch(()=>{console.log("status unavailable");process.exitCode=1});
