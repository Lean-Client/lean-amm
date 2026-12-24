// Offline production bundle. No RPC, wallet or public registration.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAgentGuide } from "./agentGuide.mjs";
import { V2_ENABLED } from "../src/v2deployment.js";

const { chromium } = await import(process.env.BROWSER_DRIVER || "playwright");
const web = fileURLToPath(new URL("../", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "lean-farms-"));
const base = "https://fixture.invalid";
const program = "3KJ6NJxvb9oWT5xQ4XnNhnYfXVZ6QiMqztf1KV3nxfZN";
const wallet = "4".repeat(44), unknown = "5".repeat(44), other = "6".repeat(44);
const rows = [
  {program, name_untrusted:"reBase",adapter:"rebase-sol-v1",status:"listed"},
  {program:other, name_untrusted:"Older version",adapter:"rebase-sol-v1",status:"superseded"},
  {program:unknown,name_untrusted:'<img src=x onerror=alert()>',adapter:"review-only",status:"unverified",page:"javascript:alert()"},
  {program:"not a program",name_untrusted:"Invalid key",adapter:"review-only"}
];
const read = {
  listed:true,frozen:true,code_sha256:"a".repeat(64),slot:487613144,build_match:"none",
  counts:{model:3,source:0,bytecode:0},risks:["Price, liquidity and future emissions can change."],
  asset:"SOL",deposit_fee_bps:0,total_staked_lamports:"523142344023",position_lamports:"1000000000",
  reward_mint:unknown,farm:other,rewards:"Net stake and time determine a share of reBase issuance.",
  exit:"Full withdrawal only. Stake rent and fractional rewards remain in the position."
};
const calls = [], errors = [];
let browser, fail = false, delay = false, simulate = "simulated";
function fixture(name, args) {
  if (name === "list_farms") return { farms:rows };
  if (name === "register_farm") return {listed:true, created:true, farm:{program:args.program}};
  if (name === "inspect_farm") {
    const row = rows.find(r => r.program === args.program);
    if (row === rows[0]) return {...read,...row,wallet:args.wallet,cluster:"mainnet-beta",status:"ready",blockers:[],
      evidence:[{program,verified:true,receipts:["javascript:alert()","https://leanclient.app/proofs/"+"a".repeat(64)]}]};
    return {...row,cluster:"mainnet-beta",current_release:args.program===other?program:null,listed:true,status:"blocked",risks:["<script>bad</script>"],blockers:["No adapter","<svg/onload=alert()>"]};
  }
  assert(["prepare_farm_deposit","prepare_farm_withdrawal"].includes(name));
  if (simulate === "blocked") return {status:"blocked",blockers:["Balance insufficient"]};
  const exit = name === "prepare_farm_withdrawal";
  return {status:"simulated",program,wallet:simulate === "wrong" ? other : wallet,unsigned:true,
    action:exit?"withdraw_all":"deposit",cluster:"mainnet-beta",network_fee_lamports:"5000",rent_lamports:"0",
    amount_lamports:exit?"1000000000":args.amount_lamports,fee_lamports:"0",credited_lamports:args.amount_lamports,
    reward_base_units:"76009900",stake:unknown,destination:other,
    exit_simulation:exit?null:{principal_lamports:"2000000001",extra_ata_rent_lamports:"2039280"}};
}
try {
  for (const file of ["src","build.mjs","build-v2.mjs","package.json","index.html","guide-body.html",
    "agents-body.html","v2-agents.html","v2-body.html","v2-create.html","v2-dialogs.html","v2-launch.html",
    "guide.css","agents.css","v2.css","style.css","markets.css","discover.css","trading.css","navigation.css",
    "portfolio.css","verification.css","updates.css","theme.js","logo.svg","lsol.json","lsol.png","shore.svg","revenue.html","revenue.css"])
    cpSync(join(web,file),join(tmp,file),{recursive:true});
  writeFileSync(join(tmp,"config.js"),"");
  symlinkSync(join(web,"node_modules"),join(tmp,"node_modules"),"dir");
  execFileSync(process.execPath,["build.mjs"],{cwd:tmp});
  browser = await chromium.launch({args:["--disable-dev-shm-usage","--disable-background-networking"]});
  const page = await browser.newPage({viewport:{width:1320,height:920},permissions:["clipboard-read","clipboard-write"]});
  page.setDefaultTimeout(4000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === "/mcp") {
      assert.equal(route.request().method(),"POST");
      const {id,params:{name,arguments:args}} = route.request().postDataJSON();
      calls.push({name,args});
      if (fail) return route.fulfill({status:503,body:""});
      const data = fixture(name,args);
      if (delay && name === "inspect_farm" && args.program === other) await new Promise(resolve => setTimeout(resolve,250));
      const result = name.startsWith("list_") || name === "register_farm" ?
        {structuredContent:data} : {content:[{type:"text",text:JSON.stringify(data)}]};
      return route.fulfill({json:{jsonrpc:"2.0",id,result}});
    }
    const file = ["/farms","/agents"].includes(url.pathname) ? url.pathname + ".html" : url.pathname;
    if(!/^\/[a-z0-9._/-]+$/i.test(file)) return route.abort();
    return route.fulfill({path:join(tmp,"dist",file)});
  });
  const $ = id => page.locator("#farm" + id);
  const fits = async (width, name = "") => {
    await page.setViewportSize({width,height:920});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Overflow at " + width);
    if (process.env.FARM_SCREENSHOTS && name) await page.screenshot({path:join(process.env.FARM_SCREENSHOTS,name+".png"),fullPage:true});
  };
  const seen = (id,text) => $(id).getByText(text).first().waitFor();
  await page.goto(base + "/farms");
  await $("Review").waitFor();
  assert.equal(await $("List").locator("a").count(),3);
  assert.equal(await $("Title").textContent(),"reBase");
  assert.equal(await $("Proofs").getAttribute("href"),"/p/" + program);
  assert.equal(await $("Model").textContent(),"3");
  assert.equal(await $("Code").textContent(),"0");
  assert.equal(await $("EvidenceLinks").locator("a").count(),2);
  assert.match(await $("Metrics").textContent(),/523\.142344023 SOL/);
  assert.equal(await page.locator("a[aria-current=page][data-view=farms]").count(),1);
  await fits(1320,"farms");
  await $("Prompt").click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  assert(prompt.includes(program) && prompt.includes("inspect_farm") && !prompt.includes("reBase"));
  await $("Wallet").fill("bad");
  await $("Read").click();
  assert.equal(calls.length,2);
  await $("Wallet").fill(wallet);
  await $("Read").click();
  await $("Deposit").waitFor();
  assert.match(await $("Balance").textContent(),/1 SOL/);
  await $("Amount").fill("0.0000000001");
  await $("Deposit").click();
  assert.equal(calls.length,3);
  await $("Amount").fill("1.000000001");
  await $("Deposit").click();
  await seen("Result","1.000000001 SOL");
  assert.deepEqual(calls.at(-1),{name:"prepare_farm_deposit",args:{program,wallet,amount_lamports:"1000000001"}});
  await $("Prepare").click();
  const depositRequest = await page.evaluate(() => navigator.clipboard.readText());
  assert(depositRequest.includes("prepare_farm_deposit") && depositRequest.includes(wallet) && depositRequest.includes("1000000001"));
  await page.locator(".fm summary").click();
  for (const w of [1024,890,792,768,390,320]) await fits(w,w===390?"farms-mobile":"");
  await page.locator("#theme").click();
  await fits(1170,"farms-night");
  await $("ExitButton").click();
  await seen("Result","Principal returned");
  assert.equal(calls.at(-1).name,"prepare_farm_withdrawal");
  simulate="blocked"; await $("Deposit").click();
  await seen("Simulation","Balance insufficient");
  assert.equal(await $("Result").textContent(),"");
  simulate="wrong";await $("Deposit").click();
  await page.waitForFunction(() => document.getElementById("farmSimulation").textContent.includes("Unable to confirm"));
  await $("Wallet").fill(unknown);
  assert(await $("Preview").isHidden());
  delay=true;
  await $("List").locator("a").nth(1).click();
  await $("List").locator("a").nth(2).click();
  await $("Review").waitFor();
  await page.waitForTimeout(330);
  assert.equal(await $("Title").textContent(),"Unnamed program");
  assert.equal(await $("Address").textContent(),unknown);
  assert(await $("Position").isHidden());
  assert.equal(await page.locator(".fm img,.fm script,.fm svg,.fm a[href^='javascript:']").count(),0);
  assert.equal(await $("Proofs").getAttribute("href"),"/p/" + unknown);
  await $("Filter").fill(program); await $("Filter").press("Enter");
  await $("Position").waitFor();
  await $("Show").click();
  await $("PubKey").fill(program);
  await $("PubName").fill("New Farm");
  await $("PubDesc").fill("Stake the deposit token for rewards");
  await fits(320);
  await $("PublishButton").click();
  assert(!calls.some(c=>c.name==="register_farm"));
  await $("Consent").check();await $("PublishButton").click();
  await seen("Listed","Inspect program →");
  assert.equal(calls.filter(c=>c.name==="register_farm" && c.args.confirm_public).length,1);
  fail=true;await $("Retry").click();
  await page.waitForFunction(() => document.getElementById("farmState").textContent.includes("could not"));
  assert(await $("Review").isHidden());
  fail=false;delay=false;
  await page.goto(base + "/farms?program=" + other);
  await $("Review").waitFor();
  assert.equal(await $("Address").textContent(),other);
  assert.equal(await $("Alerts").locator("a").getAttribute("href"),"/farms?program="+program);
  assert(await $("Position").isHidden());
  await page.goto(base + "/farms?program=bad");
  await $("List").locator("a").first().waitFor();
  assert(await $("Review").isHidden());
  await fits(1350);
  await checkAgentGuide(page, base, V2_ENABLED);
  assert.deepEqual(errors,[]);
  console.log("Farms UI passed listings, review, wallet and exit previews, blocked states, stale responses, links and responsive layouts.");
} finally {
  await browser?.close();
  rmSync(tmp,{recursive:true,force:true});
}
