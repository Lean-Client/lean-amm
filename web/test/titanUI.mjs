// Run after the normal web build with node test/titanUI.mjs. Set BROWSER_DRIVER
// to playwright-core's ESM entry if needed. No network, wallet or transactions.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import { TOKEN, ataOf, authority, atLeast } from "../src/amm.js";
import { JUPITER, PLACEHOLDER } from "../src/routePacket.js";
import { parseUnits, plain } from "../src/trade.js";
import { TRUSTED } from "../src/tokens.js";
import { V2_PROGRAM, V2_BUILD_SHA256, V2_UPGRADE_AUTHORITY, V2_GENESIS } from "../src/v2deployment.js";
import { address, program } from "./accounts.mjs";
import { titanFixture } from "./titanFixture.mjs";
import { snapshot } from "./v2-fixture.mjs";

const { chromium } = await import(process.env.BROWSER_DRIVER || "playwright");
const base = "https://swap.test";
const config = { program:String(program), api:base+"/backend", rpc:base+"/api/rpc" };
const pub = k => new PublicKey(k);
const [from,to] = ["USDT","USDC"].map(symbol => pub(Object.keys(TRUSTED).find(k => TRUSTED[k] === symbol)));
const tokens = Object.fromEntries([from,to].map(mint => [String(mint), {
  mint:String(mint), symbol:TRUSTED[mint], name:TRUSTED[mint], verified:true, trusted:true, decimals:6, usd:1,
}]));

// Keep the LiteSVM pool's reserves and fees. Rebind it to a standard SPL
// pair and serve the same pinned executable used by the Jupiter parity tests.
const accounts = new Map();
function put(key, owner, length, executable=false) {
  const data = Buffer.alloc(length);
  accounts.set(String(key), {owner:String(owner), data, executable});
  return data;
}
const named = {};
for (const row of snapshot.accounts) {
  named[row.name] = pub(row.pubkey);
  Buffer.from(row.data,"base64").copy(put(row.pubkey,row.owner,row.length));
}
const elf = readFileSync(new URL("../../integrations/jupiter/tests/fixtures/lean_amm_v2.so",import.meta.url));
assert.equal(createHash("sha256").update(elf).digest("hex"),V2_BUILD_SHA256);
const v2 = pub(V2_PROGRAM), loader = pub("BPFLoaderUpgradeab1e11111111111111111111111");
const [pd] = PublicKey.findProgramAddressSync([v2.toBuffer()],loader);
const programAccount = put(v2,loader,36,true), programData = put(pd,loader,45+elf.length*2);
programAccount.writeUInt32LE(2); programAccount.set(pd.toBytes(),4);
programData.writeUInt32LE(3); programData.writeBigUInt64LE(480486410n,4); programData[12]=1;
programData.set(pub(V2_UPGRADE_AUTHORITY).toBytes(),13); programData.set(elf,45);
const [auth,bump] = authority(v2,named.pool);
const pool = accounts.get(String(named.pool));
pool.owner = V2_PROGRAM;
pool.data.set([bump,6,6],8); pool.data.set(auth.toBytes(),144);
pool.data.fill(0,376,384); pool.data.fill(0,424,680);
for (const [i,mint] of [from,to].entries()) {
  const data = put(mint,TOKEN,82);
  data.writeBigUInt64LE(1_000_000_000_000n,36); data.set([6,1],44);
  const vault = accounts.get(String(i ? named.vaultB : named.vaultA));
  vault.owner = String(TOKEN);
  vault.data = vault.data.subarray(0,165);
  vault.data.set(mint.toBytes()); vault.data.set(auth.toBytes(),32);
  pool.data.set(mint.toBytes(),16+i*32);
}
function account(k) {
  const item = accounts.get(String(k));
  return item ? {...item, data:[item.data.toString("base64"),"base64"], lamports:5000000, rentEpoch:1} : null;
}
function rpc(method,params) {
  const value = value => ({context:{slot:812},value});
  switch (method) {
    case "getGenesisHash": return V2_GENESIS;
    case "getAccountInfo": return value(account(params[0]));
    case "getMultipleAccounts": return value(params[0].map(account));
    case "getProgramAccounts": return params[0]===V2_PROGRAM && params[1].filters[0].dataSize===1024 ?
      [{pubkey:String(named.pool),account:account(named.pool)}] : [];
    case "getEpochInfo": return {absoluteSlot:812,blockHeight:500,epoch:1,slotIndex:20,slotsInEpoch:512};
    default: throw Error("Unexpected RPC method");
  }
}

// Same Jupiter RouteV2 DAMM layout as routes.mjs, with two classic SPL mints.
function jupiterFixture({amount,out,slip}) {
  const damm="cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", market=address(28);
  const src=ataOf(PLACEHOLDER,from,TOKEN), dest=ataOf(PLACEHOLDER,to,TOKEN);
  const keys=[PLACEHOLDER,src,dest,from,to,TOKEN,TOKEN,JUPITER,
    "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf",JUPITER,damm,address(27),market,
    src,dest,address(29),address(30),to,from,PLACEHOLDER,TOKEN,TOKEN,damm,address(31),damm,JUPITER];
  const bytes=Buffer.alloc(39);
  bytes.write("bb64facc31c4af14","hex");
  bytes.writeBigUInt64LE(amount,8); bytes.writeBigUInt64LE(out,16); bytes.writeUInt16LE(slip,24);
  bytes.writeUInt32LE(1,30); bytes.set([108,16,39,0,1],34);
  const swap={inputMint:String(from),outputMint:String(to),inAmount:String(amount),outAmount:String(out)};
  return {...swap,slippageBps:slip,otherAmountThreshold:String(out-out*BigInt(slip)/10000n),
    priceImpactPct:"0.001",tables:[],routePlan:[{bps:10000,swapInfo:{...swap,ammKey:String(market),label:"Meteora DAMM v2"}}],
    swapInstruction:{programId:String(JUPITER),data:bytes.toString("base64"),
      accounts:keys.map((k,i)=>({pubkey:String(k),isSigner:i===0,isWritable:[1,2,12,13,14,15,16].includes(i)}))}};
}

const offers = [
  {titan:5, jupiter:4.5, winner:"Titan Exchange"},
  {titan:9, jupiter:10, winner:"Jupiter"},
  {titan:9, jupiter:10, winner:"Lean v2"},
  {titan:null, jupiter:20, winner:"Jupiter"},
  {titan:null, jupiter:null, winner:"Lean v2"},
  {titan:"disabled", jupiter:30, winner:"Jupiter"},
  {titan:"skipped", jupiter:null, winner:"Lean v2"},
];
const requests=[], errors=[];
async function intercept(route) {
  const req=route.request(), url=new URL(req.url()), path=url.pathname;
  if (url.origin!==base) return route.abort();
  const json=(json,status=200)=>route.fulfill({status,json});
  if (req.method()==="POST") {
    const body=req.postDataJSON();
    if (path==="/api/rpc") return json({jsonrpc:"2.0",id:body.id,result:rpc(body.method,body.params)});
    assert(["/api/jupiter","/api/titan"].includes(path));
    const amount=BigInt(body.amount), n=Number(amount/1000000n), provider=path.slice(5);
    assert.deepEqual(body,{inputMint:String(from),outputMint:String(to),amount:String(n*1000000),slippageBps:50});
    requests.push({provider,n});
    const offer=offers[n-1][provider];
    if (offer==="disabled") return json({enabled:false});
    if (offer===null) return json({},provider==="titan"?503:404);
    const args={from,to,amount,out:BigInt(offer*1000000),slip:body.slippageBps};
    return json(provider==="titan"?titanFixture(args):jupiterFixture(args));
  }
  assert.equal(req.method(),"GET");
  if (path==="/config.js") return route.fulfill({contentType:"application/javascript",body:"window.LEAN_AMM="+JSON.stringify(config)});
  if (path==="/backend/pools") return json({tokens,pools:[]});
  if (path==="/backend/token-info") return json(tokens);
  if (path==="/backend/tokens") return json(Object.values(tokens));
  if (path==="/api/market") return json({observed:Date.now(),quotes:{}});
  if (path==="/" || /^\/(app\.js|theme\.js|[a-z-]+\.css)$/.test(path))
    return route.fulfill({path:fileURLToPath(new URL("../dist"+(path==="/"?"/index.html":path),import.meta.url))});
  return route.abort();
}
const browser=await chromium.launch({args:["--disable-dev-shm-usage","--disable-background-networking","--disk-cache-size=0"]});
try {
  const context=await browser.newContext({offline:true,serviceWorkers:"block",reducedMotion:"reduce",viewport:{width:390,height:844}});
  await context.route("**/*",async route=>{
    try { await intercept(route); }
    catch (e) { errors.push(e.name); await route.abort().catch(()=>{}); }
  });
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror",e=>errors.push(e.name));
  await page.goto(base+"/#pools");
  await page.locator("[data-vswap]").click();
  const line=page.locator("#routeLine"), input=page.locator("#swapIn"), output=page.locator("#swapOut");
  async function checkQuote(n) {
    const offer=offers[n-1];
    await input.fill(String(n));
    await page.waitForFunction(winner=>{
      const line=document.querySelector("#routeLine");
      return line.querySelector("b")?.innerText.includes(winner) && !/Checking|Comparing/.test(line.innerText);
    },offer.winner);
    const expected=offer.titan==="skipped"?["jupiter"]:["jupiter","titan"];
    assert.deepEqual(requests.filter(r=>r.n===n).map(r=>r.provider).sort(),expected);
    const shown=parseUnits(await output.inputValue(),6);
    const titan=typeof offer.titan==="number";
    const bestExternal=BigInt(Math.max(titan?offer.titan:0,offer.jupiter)*1e6);
    if (offer.winner==="Lean v2") assert(shown>bestExternal && shown>BigInt(n*3800000) && shown<BigInt(n*4100000));
    else assert.equal(shown,bestExternal);
    const text=await line.innerText();
    assert.equal(text.includes("Titan Exchange"),titan);
    assert.equal(text.includes("Jupiter"),offer.jupiter!==null);
    if (offer.winner==="Titan Exchange") assert.equal(await page.locator("#impactLine").innerText(),"");
    assert.match(text,/Minimum received/);
    assert(text.includes(plain(atLeast(shown,50),6)+" USDC"));
  }
  for (const n of [1,2,3,4,5]) await checkQuote(n);
  // Pin the market before entering an amount. No external quote should be
  // scheduled even after the normal input debounce expires.
  const count=requests.length;
  await page.evaluate(({mint,pool})=>{
    history.replaceState(null,"","/?t="+mint+"&pool="+pool+"#swap");
    location.hash="token";
  },{mint:String(from),pool:String(named.pool)});
  await page.locator("#view-token").waitFor({state:"visible"});
  await input.fill("1");
  await line.locator("b").first().filter({hasText:"Lean v2"}).waitFor({state:"visible"});
  await page.waitForTimeout(800);
  assert.equal(requests.length,count);
  // A disabled integration should be quiet on subsequent swaps. A transient
  // outage above should still let the next comparison ask both providers.
  await page.goto(base+"/?phase=disabled#pools");
  await page.locator("[data-vswap]").click();
  await checkQuote(6);
  await checkQuote(7);
  assert.deepEqual(errors,[]);
  console.log("Offline swap UI passed for Titan Exchange, Jupiter, Lean v2, outages, disabled routing and a pinned pool.");
} finally { await browser.close(); }
