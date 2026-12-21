// Offline production-bundle test. No RPC, wallet, price provider or external assets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LEAN, SOL } from "../src/dayPrices.js";

const { chromium } = await import(process.env.BROWSER_DRIVER || "playwright");
const web = fileURLToPath(new URL("../", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "lean-revenue-"));
const time = "2026-12-18T12:00:00Z";
const signature = "3".repeat(88), wallet = "5".repeat(44);
const daily = [0,12,5,20,65,6,32].map((ammUsd,i) => {
  const launchUsd = [0,5,18,0,35,0,0][i];
  return { date:"2026-12-" + (i+12), ammUsd, launchUsd, totalUsd:ammUsd + launchUsd };
});
const asset = { mint:SOL, symbol:"SOL", decimals:9, ammRaw:"1400000000", launchRaw:"580000000",
  totalRaw:"1980000000", priceUsd:100, usd:198, claimableRaw:"1100000000" };
const automation = {checkedAt:time,nextCheckAt:"2026-12-18T12:15:00Z",action:"impact",
  impactPct:10.86,availableRaw:"5225100001",liquidityRaw:"150000000"};
const data = { asOf:time, pricedAt:time, totalUsd:198, ammUsd:140, launchUsd:58, claimableUsd:110,
  daily, automation, coverage:{from:daily[0].date,swaps:1000,settled:1}, unpricedMints:[LEAN],
  tokens:[asset, {...asset,mint:LEAN,priceUsd:null,usd:null,decimals:6,claimableRaw:null}],
  launches:[{sale:wallet,settledAt:time,mint:SOL,acceptedRaw:"11600000000",
    treasuryRaw:"290000000",buybackRaw:"290000000",buybackPaidRaw:"280000000",signature,verified:true}],
  buybacks:{wallet, leanMint:LEAN, decimals:6, boughtRaw:"100250000", heldRaw:"110250000",
    trades:[{signature, at:time, mint:SOL, symbol:"SOL", decimals:9, spentRaw:"290000000",
      leanRaw:"100250000",venue:"Meteora"}],since:time} };
let browser, snapshot = data, reads = 0;
try {
  for (const entry of ["src","build.mjs","build-v2.mjs","package.json","index.html","guide-body.html",
    "agents-body.html","v2-agents.html","v2-body.html","v2-create.html","v2-dialogs.html","v2-launch.html",
    "guide.css","agents.css","v2.css","style.css","markets.css","discover.css","trading.css","navigation.css",
    "portfolio.css","verification.css","updates.css","theme.js","logo.svg","lsol.json","lsol.png","shore.svg","revenue.html","revenue.css"])
    cpSync(join(web, entry), join(tmp, entry), {recursive:true});
  writeFileSync(join(tmp, "config.js"), "");
  symlinkSync(join(web, "node_modules"), join(tmp, "node_modules"), "dir");
  execFileSync(process.execPath, ["build.mjs"], {cwd:tmp});
  browser = await chromium.launch({args:["--disable-dev-shm-usage","--disable-background-networking"]});
  const page = await browser.newPage({viewport:{width:1360,height:940}});
  await page.clock.setFixedTime(new Date("2026-12-18T12:01:00Z"));
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "fixture.invalid") return route.abort();
    if (url.pathname === "/api/revenue") {
      reads++;
      return route.fulfill(snapshot ? {json:snapshot} : {status:503,body:""});
    }
    const name = url.pathname === "/revenue" ? "/revenue.html" : url.pathname;
    if (!/^\/(revenue\.html|s\/[\w-]+\.(css|svg|js|png))$/.test(name)) return route.abort();
    return route.fulfill({path:join(tmp,"dist",name)});
  });
  const show = async () => {
    await page.goto("https://fixture.invalid/revenue");
    await page.waitForFunction(() => !document.getElementById("rvRefresh").disabled &&
      !document.getElementById("rvTime").textContent.startsWith("Reading"));
  };
  const text = id => page.locator("#" + id).textContent();
  const screen = async (name, width) => {
    await page.setViewportSize({width,height:940});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Overflow on " + name);
    if (process.env.REVENUE_SCREENSHOTS) {
      await page.screenshot({path:join(process.env.REVENUE_SCREENSHOTS,name+".png"), fullPage:true});
    }
  };
  await show();
  assert.equal(await text("rvTotal"), "$198.00");
  assert.equal(await text("rvClaim"), "$110.00");
  assert.equal(await text("rvBought"), "100.25");
  assert.equal(await text("rvHeld"), "110.25");
  assert.equal(await text("rvAutoState"), "Skipped");
  assert.match(await text("rvAutoResult"), /impact or slippage.*10\.86%/);
  assert.match(await text("rvAutoTimes"), /Last check Dec 18, 12:00 UTC/);
  assert.match(await text("rvAutoTimes"), /Next check around 12:15 UTC/);
  assert.equal(await text("rvAvailable"), "5.2251 SOL");
  assert.equal(await page.locator("#rvAvailable").getAttribute("title"),"5.225100001 SOL");
  assert.equal(await text("rvReserved"), "0.15 SOL");
  const rules = await page.locator(".rv-rules").textContent();
  assert.match(rules, /more than 5 SOL.*operating buffer.*one order.*full budget less fees/);
  assert.match(rules, /impact and slippage combined.*at most 10%.*SOL\/LEAN reference/);
  assert.doesNotMatch(rules, /hour|daily|per trade|0\.1 SOL|0\.5%|3%/);
  assert.match(await text("rvPricing"), /1 unpriced mint/);
  assert.equal(await page.locator("#rvChart button").count(), 7);
  assert.equal(await page.locator("#rvWallet").getAttribute("href"), "https://solscan.io/account/"+wallet);
  await screen("revenue-desktop",1360);
  await page.locator("#rvCumulative").click();
  await page.locator("#rvChart button").last().focus();
  assert.match(await text("rvChart"), /\$198\.00/);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  assert(await page.locator(".rv-tip").isHidden());
  await page.locator("#rvPeriodic").click();
  await screen("revenue-mobile",390);
  await screen("revenue-narrow",320);
  await page.locator("#theme").click();
  await screen("revenue-night",1024);
  await page.locator(".rv-jump[data-ledger=trades]").click();
  assert.equal(await page.locator("#rvRecords a").getAttribute("href"), "https://solscan.io/tx/"+signature);
  assert.match(await text("rvRecords"),/Meteora/);
  await page.locator("[data-ledger=launches]").click();
  assert.match(await text("rvRecords"),/11\.6 SOL/);
  assert.match(await text("rvRecords"),/Received 0\.28 SOL/);
  assert.equal(await page.locator("#rvRecords a").first().getAttribute("href"), "/presales/"+wallet);

  assert.equal(await page.locator('#rvRecords a[href*="solscan.io/tx/"]').getAttribute("href"), "https://solscan.io/tx/"+signature);
  snapshot = {...data,launches:[{...data.launches[0],verified:false}]};
  await show();
  await page.locator("[data-ledger=launches]").click();
  assert.match(await text("rvRecords"),/Receipt pending/);
  assert.equal(await page.locator('#rvRecords a[href*="solscan.io/tx/"]').count(),0);

  for (const [action,expected] of Object.entries({bought:/LEAN purchase/,price:/market prices/,
    cooldown:/previous buyback policy/,route:/swap route/,paused:/paused/,funds:/exceed 5 SOL/,checking:/no result/})) {
    snapshot = {...data, automation:{...automation,action,impactPct:null,availableRaw:"0"}};
    await show();
    assert.match(await text("rvAutoResult"), expected);
    assert.equal(await text("rvAvailable"), "0 SOL");
    if (action === "bought") assert.equal(await text("rvAutoState"),"Bought");
  }
  snapshot = {...data,automation:{...automation,action:"funds",availableRaw:"5000000000"}};
  await show();
  assert.equal(await text("rvAvailable"),"5 SOL");
  assert.equal(await text("rvAutoState"),"Waiting");
  assert.match(await text("rvAutoResult"),/exceed 5 SOL/);
  snapshot = {...data,automation:{...automation,impactPct:3.86,availableRaw:"5000000001"}};
  await show();
  assert.equal(await text("rvAvailable"),"5.000000001 SOL");
  assert.match(await text("rvAutoResult"),/3\.86%/);
  assert.doesNotMatch(await text("rvAutoResult"),/above|3% limit/);
  snapshot = {...data,automation:{...automation,checkedAt:"2026-12-18T11:16:00Z",nextCheckAt:time}};
  await show();
  assert.equal(await text("rvAutoState"),"Skipped");
  assert.match(await text("rvAutoTimes"),/Next check pending/);
  snapshot = {...data,automation:{...automation,checkedAt:"2026-12-18T11:15:59Z"}};
  await show();
  assert.equal(await text("rvAutoState"),"Stale");
  assert.match(await text("rvAutoTimes"), /45 minutes/);
  assert.doesNotMatch(await text("rvAutoTimes"), /Next check/);
  assert.match(await text("rvAutoResult"), /skipped.*10\.86%/);
  await screen("revenue-stale", 775);
  snapshot = {...data,automation:null};
  await show();
  assert.equal(await text("rvAutoState"),"Unavailable");
  assert.equal(await text("rvAvailable"),"—");
  assert.equal(await text("rvReserved"),"—");
  assert.equal(await text("rvAutoTimes"),"");
  assert(await page.locator(".rv-rules").isVisible());

  snapshot = {...data, stale:true, claimableUsd:null,
    buybacks:{...data.buybacks, heldRaw:null,boughtRaw:"0",trades:[]},
    tokens:Array.from({length:9}, (_, i) => ({...asset, mint:String(i+1).repeat(44), decimals:null,symbol:'<img src=x onerror="alert(1)">'}))};
  await show();
  assert.equal(await text("rvBought"), "0");
  assert.equal(await text("rvHeld"), "—");
  assert.equal(await text("rvClaim"), "—");
  assert(await page.locator("#rvNotice").isVisible());
  assert.equal(await page.locator("#rvRecords img").count(), 0);
  assert.match(await text("rvRecords"), /raw units/);
  await page.locator("#rvNext").click();
  assert.equal(await page.locator("#rvRecords tbody tr").count(), 1);
  await page.locator(".rv-tabs [data-ledger=trades]").click();
  assert.match(await text("rvRecords"),/No finalized/);

  snapshot = {...data, unpricedMints:[],daily:[],tokens:[],launches:[],totalUsd:0,ammUsd:0,launchUsd:0};
  await show();
  assert.equal(await text("rvTotal"),"$0.00");
  assert.match(await text("rvRecords"),/No protocol fees/);
  snapshot = null;
  await page.locator("#rvRefresh").click();
  await page.locator("#rvNotice button").waitFor();
  assert.match(await text("rvNotice"),/previous snapshot/);
  await show();
  assert.equal(await text("rvTotal"),"—");
  assert.equal(await text("rvAutoState"),"Unavailable");
  snapshot = data;
  await page.locator("#rvNotice button").click();
  await page.locator("#rvChart button").last().waitFor();
  assert.equal(await text("rvTotal"),"$198.00");

  // The API can return the same signed snapshot again. Refresh once, then
  // mark it stale without polling or scheduling a fictional next buy.
  await page.clock.install({time:new Date("2026-12-18T12:01:00Z")});
  await show();
  const before = reads;
  const read = page.waitForResponse("https://fixture.invalid/api/revenue");
  await page.clock.fastForward(16*60*1000);
  await read;
  await page.waitForFunction(() => !document.getElementById("rvRefresh").disabled);
  assert.match(await text("rvAutoTimes"), /Next check pending/);
  await page.clock.fastForward(30*60*1000);
  assert.equal(await text("rvAutoState"), "Stale");
  assert.equal(await text("rvAvailable"), "5.2251 SOL");
  assert.match(await text("rvAutoTimes"), /Dec 18, 12:00 UTC/);
  assert.equal(reads,before+1);
  snapshot=null;
  await show();
  for (const [delay,stale] of [[60000,true],[90000,false]]) {
    snapshot={...data,stale};
    const refresh=page.waitForResponse("https://fixture.invalid/api/revenue");
    await page.clock.fastForward(delay);
    await refresh;
    await page.waitForFunction(()=>!document.getElementById("rvRefresh").disabled);
    assert.equal(await text("rvTotal"),"$198.00");
    assert.equal(await page.locator("#rvNotice").isVisible(),stale);
    if(stale)assert.match(await text("rvNotice"),/delayed.*Dec 18, 12:00 UTC/);
  }
  assert.deepEqual(errors,[]);
  console.log("Revenue UI passed on desktop, tablet, 390px and 320px with offline fixtures.");
} finally {
  await browser?.close();
  rmSync(tmp,{recursive:true,force:true});
}
