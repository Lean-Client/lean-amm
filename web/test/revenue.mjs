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
const data = { asOf:time, pricedAt:time, totalUsd:198, ammUsd:140, launchUsd:58, claimableUsd:110,
  daily, coverage:{from:daily[0].date,swaps:1000,settled:1}, unpricedMints:[LEAN],
  tokens:[asset, {...asset,mint:LEAN,priceUsd:null,usd:null,decimals:6,claimableRaw:null}],
  launches:[{sale:wallet,settledAt:time,mint:SOL,acceptedRaw:"11600000000",
    treasuryRaw:"290000000",buybackRaw:"290000000",buybackPaidRaw:"280000000",signature,verified:true}],
  buybacks:{wallet, leanMint:LEAN, decimals:6, boughtRaw:"100250000", heldRaw:"110250000",
    trades:[{signature, at:time, mint:SOL, symbol:"SOL", decimals:9, spentRaw:"290000000",
      leanRaw:"100250000",venue:"Meteora"}],since:time} };
let browser, snapshot = data;
try {
  for (const entry of ["src","build.mjs","build-v2.mjs","package.json","index.html","guide-body.html",
    "agents-body.html","v2-agents.html","v2-body.html","v2-create.html","v2-dialogs.html","v2-launch.html",
    "guide.css","agents.css","v2.css","style.css","markets.css","discover.css","trading.css","navigation.css",
    "portfolio.css","verification.css","theme.js","logo.svg","lsol.json","lsol.png","shore.svg","revenue.html","revenue.css"])
    cpSync(join(web, entry), join(tmp, entry), {recursive:true});
  writeFileSync(join(tmp, "config.js"), "");
  symlinkSync(join(web, "node_modules"), join(tmp, "node_modules"), "dir");
  execFileSync(process.execPath, ["build.mjs"], {cwd:tmp});
  browser = await chromium.launch({args:["--disable-dev-shm-usage","--disable-background-networking"]});
  const page = await browser.newPage({viewport:{width:1360,height:940}});
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "fixture.invalid") return route.abort();
    if (url.pathname === "/api/revenue") return route.fulfill(snapshot ? {json:snapshot} : {status:503,body:""});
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
  snapshot = data;
  await page.locator("#rvNotice button").click();
  await page.locator("#rvChart button").last().waitFor();
  assert.equal(await text("rvTotal"),"$198.00");
  assert.deepEqual(errors,[]);
  console.log("Revenue UI passed on desktop, tablet, 390px and 320px with offline fixtures.");
} finally {
  await browser?.close();
  rmSync(tmp,{recursive:true,force:true});
}
