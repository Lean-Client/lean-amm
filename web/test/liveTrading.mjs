// Offline token page with the real chart and a deterministic EventSource.
// BROWSER_DRIVER can point to a separately installed playwright-core module.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { V2_PROGRAM, V2_BUILD_SHA256 } from "../src/v2deployment.js";
import { address, examplePool } from "./accounts.mjs";

const { chromium }=await import(process.env.BROWSER_DRIVER||"playwright-core");
const web=fileURLToPath(new URL("..",import.meta.url));
const p=examplePool(22,address(7),address(8)),pool=String(p.address);
const start=Math.floor(Date.now()/300000)*300-300,at=start+175,slot=500000000;
const first={pool,auth:String(p.auth),mi:String(p.mintB),mo:String(p.mintA),
  vi:String(p.vaultB),vo:String(p.vaultA),decIn:6,decOut:6,user:String(address(36)),
  side:"buy",sig:"2".repeat(88),slot,t:start+35,in:"10000000",out:"5000000",instruction:1};
const second={...first,side:"sell",mi:first.mo,mo:first.mi,vi:first.vo,vo:first.vi,
  sig:"3".repeat(88),slot:slot+1,t:start+85,in:"3000000",out:"12000000"};
const header={pool,slot,at,live:true};
const snapshot={...header,type:"snapshot",program:V2_PROGRAM,sha256:V2_BUILD_SHA256,
  deployedSlot:480486410,through:start+65,from:0,trades:[first]};
const bundle=await build({stdin:{contents:`
  import { setupMarkets } from "./src/markets.js";
  import { remember } from "./src/tokens.js";
  import { address,examplePool } from "./test/accounts.mjs";
  const pool={...examplePool(22,address(7),address(8)),version:2,infoA:{supply:1000000000n}};
  const mint=String(pool.mintA);
  remember({mint,symbol:"DEMO"});
  remember({mint:String(pool.mintB),symbol:"USD",usd:1,verified:true});
  const reader={getMultipleAccountsInfo:async keys=>keys.map(()=>null)};
  const app=setupMarkets({api:"/local",pools:()=>[pool],legacyProgram:address(2),connection:()=>reader,
    store:{get:(key,value)=>value,set(){}},mainnet:()=>true,ready:()=>true,nativeInfo(){},onMarket(){}});
  window.controller=app;
  app.refresh(mint);
`,resolveDir:web},format:"iife",bundle:true,write:false,platform:"browser",target:"es2020",
  define:{global:"globalThis","process.env.NODE_ENV":'"production"'}});

const browser=await chromium.launch({args:["--disable-dev-shm-usage"]});
try {
  const page=await browser.newPage({serviceWorkers:"block",viewport:{width:390,height:900}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.name));
  page.setDefaultTimeout(5000);
  const origin="https://markets.invalid/";
  await page.route("**/*",r=>r.request().url()===origin?
    r.fulfill({contentType:"text/html",body:"<!doctype html>"}):r.abort());
  await page.goto(origin);
  const read=name=>readFileSync(web+name,"utf8");
  const source=read("index.html");
  const markup=source.slice(source.indexOf('<section class="view" id="view-pairs"'),source.indexOf("<!-- ======================= stake"));
  const css=["style","markets","verification","trading"].map(n=>read(n+".css")).join("\n");
  await page.setContent(`<style>${css}</style><main><div id="view-swap" hidden></div>${markup}</main>`);
  await page.evaluate(({at,first})=>{
    Date.now=()=>at*1000;
    document.getElementById("view-token").hidden=false;
    window.fetch=async url=>Response.json(String(url).includes("feed=v2")?
      {through:at-5,from:0,opened:[],trades:[first]}:{data:[]});
    window.streams=[];
    window.EventSource=class {
      constructor(url){this.url=url;this.closed=false;window.streams.push(this);}
      close(){this.closed=true;}
    };
  },{at,first});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.waitForSelector("#chart canvas");
  assert.deepEqual(await page.evaluate(()=>streams.map(s=>s.url)),["/local/v2/stream?pool="+pool]);
  const frame=msg=>page.evaluate(async msg=>{
    streams.at(-1).onmessage({data:JSON.stringify(msg)});
    await new Promise(resolve=>requestAnimationFrame(resolve));
  },msg);
  const text=id=>page.locator(id).textContent();
  const bars=()=>page.locator("#ckValues b").allTextContents();
  const rows=()=>page.locator("#tkTradeRows tr[data-time]").count();
  await frame(snapshot);
  assert.equal(await text(".mt-time"),"Live");
  assert.equal(await text("#tkPrice"),"$2");
  assert.equal(await text("#tkVolume"),"$10");
  assert.equal(await text("#tkTrades"),"1");
  assert.match(await text("#mkSource"),/finalized swaps/);
  const trade={...header,type:"trade",trades:[second]};
  await frame(trade);
  await frame(trade);
  await frame({...header,type:"status"});
  assert.equal(await text("#tkPrice"),"$4");
  assert.equal(await text("#tkVolume"),"$22");
  assert.equal(await text("#tkTrades"),"2");
  assert.equal(await rows(),2);
  assert.deepEqual(await page.locator("#tkTradeRows td:nth-child(2)").allTextContents(),["Sell","Buy"]);
  assert.deepEqual(await bars(),["$2","$4","$2","$4","22"]);
  assert.match(await text("#mkSource"),/confirmed swaps/);
  await page.click('#ckInt [data-i="60"]');
  await page.waitForSelector("#chart canvas");
  assert.deepEqual(await bars(),["$4","$4","$4","$4","12"]);
  assert.equal(await text("#tkVolume"),"$22");
  assert.equal(await page.evaluate(()=>streams.length),1);
  // The confirmed sell disappeared at finalization. Replace the entire
  // selected pool history and drop the corresponding candle and volume.
  await frame({...snapshot,slot:slot+2,through:at});
  assert.equal(await rows(),1);
  assert.equal(await text("#tkPrice"),"$2");
  assert.equal(await text("#tkTrades"),"1");
  assert.equal(await text("#tkVolume"),"$10");
  assert.deepEqual(await bars(),["$2","$2","$2","$2","10"]);
  await frame({...header,slot:slot+2,type:"status",live:false});
  assert.equal(await text("#tkVolume"),"≥ $10");
  assert.equal(await text("#tkTrades"),"≥ 1");
  assert.notEqual(await text(".mt-time"),"Live");
  for(const width of [320,390,768,1320]) {
    await page.setViewportSize({width,height:900});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"page overflow at "+width);
  }
  await page.evaluate(()=>{
    document.getElementById("view-token").hidden=true;
    window.controller.close();
  });
  assert.deepEqual(await page.evaluate(()=>streams.map(s=>s.closed)),[true]);
  assert.equal(await page.locator("#chart canvas").count(),0);
  assert.deepEqual(errors,[]);
  console.log("Live token page passed. Snapshot, deduplication, heartbeat, candle updates, finalization, four widths and teardown.");
} finally { await browser.close(); }
