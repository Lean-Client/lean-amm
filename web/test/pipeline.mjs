// Run after the production build. Replay recorded devnet responses offline.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const { chromium } = await import(process.env.BROWSER_DRIVER || "playwright");
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const read = path => JSON.parse(readFileSync(path, "utf8"));
const demo = read("dist/s/pipeline-demo.json");
const policy = read("vercel.json").headers[0].headers.find(h => h.key === "Content-Security-Policy").value;
const base = "https://example.invalid";
const api = "https://pipeline-devnet.up.railway.app/v1";
const browser = await chromium.launch({args:["--disable-dev-shm-usage","--disable-background-networking"]});
try {
  const page = await browser.newPage({viewport:{width:1360,height:920},serviceWorkers:"block"});
  const errors = [], requests = [];
  let response = "ok";
  page.setDefaultTimeout(5000);
  page.on("pageerror", exception => errors.push(exception.message));
  await page.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() !== "GET") {
      errors.push(req.method());
      return route.abort();
    }
    if (url.href.startsWith(api + "/quote?")) {
      const query = Object.fromEntries(url.searchParams);
      requests.push(query);
      const side = query.input_mint === demo.mints[0].mint ? 0 : 1;
      const quote = {...demo.quotes[side]};
      if (response === "bad") quote.fee_mint = demo.mints[0].mint;
      if (response === "wrong") quote.strategy_accounts = demo.quotes[1 - side].strategy_accounts;
      if (response === "delay") await new Promise(resolve => setTimeout(resolve, 250));
      return route.fulfill({json:quote, status:response === "down" ? 429 : 200, headers:{"Access-Control-Allow-Origin":"*"}});
    }
    if (url.hostname === "fonts.googleapis.com") return route.abort();
    if (url.origin !== base || !/^\/(pipeline|s\/[a-z0-9.-]+\.(js|css|svg))$/.test(url.pathname) ||
        /\/(app|config)\.js$/.test(url.pathname)) {
      errors.push(url.pathname);
      return route.abort();
    }
    const path = "dist" + (url.pathname === "/pipeline" ? "/pipeline.html" : url.pathname);
    return route.fulfill({path,headers:{"Content-Security-Policy":policy}});
  });
  const $ = id => page.locator("#pl" + id);
  const state = value => page.locator('#plStatus[data-state="' + value + '"]').waitFor();
  const check = async side => {
    const {amount_in, amount_out, total_spend, pipeline_fee} = demo.quotes[side];
    const [from, to] = [demo.mints[side], demo.mints[1 - side]];
    assert.deepEqual(requests.at(-1), {market:demo.market,input_mint:from.mint,output_mint:to.mint,amount:amount_in,mode:"exact_in"});
    const quantity = (text, {decimals}) => {
      const [int, frac=""] = text.split(" ")[0].split(".");
      return BigInt(int + frac.padEnd(decimals, "0")).toString();
    };
    assert.equal(quantity(await $("Input").inputValue(), from), amount_in);
    assert.equal(quantity(await $("Output").textContent(), to), amount_out);
    assert.equal(quantity(await $("Spend").textContent(), from), total_spend);
    assert.equal(quantity(await $("Fee").textContent(), demo.mints[1]), pipeline_fee);
  };
  await page.goto(base + "/pipeline");
  assert.equal(await page.locator("a[download='Lean-Pipeline.mp4']").getAttribute("href"), "/s/Lean-Pipeline.mp4");
  assert.equal(await page.locator('meta[property="og:url"]').getAttribute("content"), "https://leanclient.app/pipeline");
  await state("api");
  await check(0);
  assert.equal(await $("Report").getAttribute("href"), api + "/markets/" + demo.market + "/checks");
  assert.equal(await $("Pool").getAttribute("href"), "https://explorer.solana.com/address/" + demo.pool + "?cluster=devnet");
  const txs = await $("Receipts").locator("a").evaluateAll(links => links.map(link => link.href));
  assert.deepEqual(txs, demo.receipts.map(r => "https://explorer.solana.com/tx/" + r.signature + "?cluster=devnet"));
  for (const width of [1360,1024,861,768,390,320]) {
    await page.setViewportSize({width,height:920});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Overflow at " + width);
    if (process.argv[2] && [1360,390,320].includes(width)) {
      await page.screenshot({path:process.argv[2]+"/pipeline-"+width+".png",fullPage:true});
    }
  }
  await $("Flip").click();
  await state("api");
  await check(1);
  await page.locator("#theme").click();
  assert.equal(await page.locator("html").getAttribute("data-theme"),"night");
  response = "down";
  await $("Quote").click();
  await state("saved");
  await check(1);
  assert.match(await $("Source").textContent(), /Snapshot/);
  await $("Input").fill("1.0000000001");
  await $("Quote").click();
  await state("invalid");
  assert.equal(requests.length, 3);
  await $("Input").fill(".002345678");
  await $("Input").press("Enter");
  await state("error");
  assert.equal(requests.at(-1).amount, "2345678");
  assert.equal(await $("Output").textContent(), "—");
  response = "bad";
  await $("Reset").click();
  await state("saved");
  await check(1);
  response = "wrong";
  await $("Flip").click();
  await state("saved");
  await check(0);
  await $("Flip").click();
  await state("saved");
  await check(1);
  response = "delay";
  await $("Flip").click();
  await state("loading");
  await $("Input").fill("4");
  await page.waitForTimeout(300);
  await state("edit");
  assert.equal(await $("Output").textContent(), "—");
  response = "ok";
  await $("Flip").click();
  await state("api");
  await check(1);
  assert.deepEqual(errors, []);
  console.log("Pipeline demo passed. Both directions, API errors, invalid amounts, stale results, devnet links and six viewport sizes.");
} finally {
  await browser.close();
}
