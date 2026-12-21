// Run after npm run build. Offline only. No provider requests or real wallets.
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
const {chromium}=await import(process.env.BROWSER_DRIVER||"playwright-core");
const browser=await chromium.launch({args:["--disable-dev-shm-usage"]});
const id="11111111111111111111111111111111",mint="So11111111111111111111111111111111111111112";
const origin="https://leanclient.app";
let salesReads=0,programReads=0,online=true;
try{
  const page=await browser.newPage({viewport:{width:340,height:680}});
  page.setDefaultTimeout(6000);
  const issues=[];
  page.on("pageerror",e=>issues.push(e.name));
  const body='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><button id="theme">Theme</button>'+
    '<script type="module">import {startAlerts} from "/s/updates.js";window.change=startAlerts(()=>window.owner);</script>';
  await page.route("**/*",r=>{
    const url=new URL(r.request().url());
    if(url.origin!==origin)return r.abort();
    if(url.pathname==="/")return r.fulfill({contentType:"text/html",body});
    if(["/s/updates.js","/s/updates.css"].includes(url.pathname))return r.fulfill({
      path:fileURLToPath(new URL("../dist"+url.pathname,import.meta.url))});
    if(url.pathname==="/s/update-wallet.js")return r.fulfill({contentType:"text/javascript",body:`
      export async function checkWallet(owner,signal){
        window.reads++;
        if(window.delay)await new Promise(r=>window.release=r);
        return {rows:[{sale:"${id}",receipt:"${mint}",tokens:0n,back:10n,phase:"refund"}]};
      }`});
    if(url.pathname==="/presales.json"){
      salesReads++;
      if(!online)return r.fulfill({status:503,json:{error:true}});
      return r.fulfill({json:{cluster:"mainnet-beta",presales:[{presale:id,mint,phase:"notice",
        opens:new Date(Date.now()+2700000).toISOString(),closes:new Date(Date.now()+90000000).toISOString(),name:'<img onerror="throw Error()">'}]}});
    }
    if(url.pathname==="/api/programs"){
      programReads++;
      return r.fulfill({json:{programs:[{address:mint,cluster:"mainnet-beta",counts:{source:1,model:1,bytecode:0},free_count:3,
        facts:{loader:"native",read_slot:100,frozen:"unknown"}}]}});
    }
    return r.abort();
  });
  await page.addInitScript(({mint})=>{
    window.reads=0;window.perms=0;window.sent=[];window.offset=0;
    const now=Date.now.bind(Date);
    Date.now=()=>now()+window.offset;
    window.Notification=class {
      static permission="default";
      static async requestPermission(){window.perms++;return this.permission=window.perms===1?"default":"granted";}
      constructor(title,opts){window.sent.push({title,body:opts.body});}
    };
    localStorage.setItem("lean.directory.watch.v1."+mint,JSON.stringify({base:{address:mint,proofs:"0,1,1,0,0,0,2"},alerts:false}));
  },{mint});
  await page.goto(origin);
  await page.click("#leanUpdates");
  assert.equal(await page.locator("[data-option=wallet]").isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.perms),0);
  assert.equal(salesReads+programReads,0);
  await page.click("[data-option=desktop]");
  await page.waitForFunction(()=>document.querySelector("[data-status]").textContent.includes("not granted"));
  await page.click("[data-option=desktop]");
  await page.click("[data-option=sales]");
  await page.waitForFunction(()=>window.sent.length===1);
  await page.click("[data-option=programs]");
  await page.waitForFunction(()=>window.sent.length===2);
  await page.click("[data-viewtab=activity]");
  assert.equal(await page.locator(".lu-unread").count(),2);
  assert.equal(await page.locator(".lu-event img").count(),0);
  assert.equal(await page.locator('.lu-event[href="/p/'+mint+'"]').count(),1);
  await page.click("[data-seen]");
  assert.equal(await page.locator(".lu-unread").count(),0);
  await page.evaluate(()=>window.offset+=66000);
  await page.click("[data-refresh]");
  await page.waitForFunction(()=>!document.querySelector("[data-refresh]").disabled);
  assert.equal(await page.evaluate(()=>window.sent.length),2);
  assert.equal(await page.locator(".lu-event").count(),2);
  online=false;
  await page.evaluate(()=>window.offset+=66000);
  await page.click("[data-refresh]");
  await page.waitForFunction(()=>document.querySelector("[data-status]").textContent.includes("Incomplete"));
  assert.equal(await page.locator(".lu-event").count(),2);
  online=true;
  await page.evaluate(async()=>{window.owner="first-public-owner";window.delay=true;await window.change()});
  await page.click("[data-viewtab=settings]");
  await page.click("[data-option=wallet]");
  await page.waitForFunction(()=>window.reads===1);
  await page.evaluate(async()=>{window.owner="other-public-owner";await window.change();window.release()});
  await page.click("[data-viewtab=activity]");
  assert.equal(await page.locator('.lu-event[href*="collect"]').count(),0);
  await page.evaluate(async()=>{window.owner="first-public-owner";window.delay=false;await window.change()});
  await page.waitForSelector('.lu-event[href*="collect"]');
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes("public-owner")),false);
  await page.evaluate(async()=>{window.owner=null;await window.change()});
  assert.equal(await page.locator('.lu-event[href*="collect"]').count(),0);
  await page.click("[data-viewtab=settings]");
  await page.click("[data-reset]");
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("lean.updates.")).length),0);
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).length),1);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#leanInbox").isVisible(),false);
  assert.deepEqual(issues,[]);
  console.log("Browser alerts: opt-in, denial, deduplication, partial reads, wallet switch, session clear and reset passed.");
}finally{await browser.close();}
