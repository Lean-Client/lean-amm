// Read-only valuation tests with a fixed exchange rate and no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchTerms, launchQuote, openingValue, poolValue, usdRate, warmLaunchPrices, warmRaisePrices } from "../src/launchValuation.js";
import { SOL, TRUSTED } from "../src/dayPrices.js";
import { launchCurve } from "../src/v2curve.js";
const mint = ticker=>Object.keys(TRUSTED).find(m=>TRUSTED[m]===ticker);
const now=Date.now();
const sample={observed:now,quotes:{
  [SOL]:{usd:100,decimals:9},[mint("USDC")]:{usd:0.98,decimals:6},[mint("USDT")]:{usd:0.99,decimals:6}
}};
const sale={currency:"SOL",maximum:"250",raised:"5",starting_fdv:{soft:97.5,hard:487.5,current:null}};

test("Fair Launch uses the projected allocation or range, independent of contributions",()=>{
  const view=(s,data=sample)=>openingValue(s,data,now);
  assert.equal(view(sale).text,"≈ $9.75K–$48.8K");
  assert.equal(view({...sale,currency:"USDC"}).text,"≈ $95.6–$478");
  assert.equal(view({...sale,raised:"90",starting_fdv:{...sale.starting_fdv,current:175.5}}).text,"≈ $17.6K");
  assert.equal(view(sale,{...sample,observed:now-180001}).text,"≈ 97.5–488 SOL");
  assert.equal(view(sale,{}).text,"≈ 97.5–488 SOL");
  for (const f of [null,{}, {soft:5,hard:3},{soft:1,hard:Infinity},{soft:"1",hard:2},
      {soft:2,hard:5,current:1},{soft:2,hard:5,current:6},{soft:2,hard:5,current:NaN}])
    assert.equal(view({...sale,starting_fdv:f}),null);
});

test("Creator pool valuation uses effective reserves, not the sale price",()=>{
  const x={...sale,virtual_curve:true,custom_token:true,mint_mode:"retain",token_supply:"1000000",
    wallet_cap:"3.141592653",wallet_cap_bps:200,adjustable:true,trade_fee_ppb:3000000,variable_fee:true};
  assert.equal(openingValue(x,sample,now),null);
  const f={soft:120,hard:300,current:205};
  const v=openingValue({...x,opening_pool_fdv:f},sample,now);
  assert.equal(v.text,"≈ $20.5K");
  assert.equal(v.price,"0.000205 SOL per token");
  assert.match(v.title,/virtual reserves/);
  assert.deepEqual(launchTerms(x),["Mint authority retained","Virtual reserves","Adjustable pool",
    "0.3% starting base fee","2% per wallet · 3.141592653 SOL now"]);
  assert.deepEqual(launchTerms({wallet_cap:"invalid",wallet_cap_bps:200}),[]);
  assert.deepEqual(launchTerms({currency:"USDC",wallet_cap:"1.25"}),["1.25 USDC per wallet"]);
});

test("A custom split requires a distinct opening quote even on an ordinary SPL pool",()=>{
  const x={...sale,custom_split:true,token_supply:"1000",starting_fdv:{soft:50,hard:250,current:166.66667}};
  assert.deepEqual(launchTerms(x),["Custom token split"]);
  assert.equal(openingValue(x,sample,now),null);
  const opening_pool_fdv={soft:71.25,hard:356.25,current:237.5};
  const v=openingValue({...x,opening_pool_fdv},sample,now);
  assert.equal(v.price,"0.2375 SOL per token");
  assert.match(v.title,/creator chose/);
  assert.match(v.title,/sale price can differ/);
  assert.equal(openingValue({...x,currency:"USDC",opening_pool_fdv},null,now).text,"≈ 238 USDC");
  assert.equal(openingValue({...x,opening_pool_fdv:{...opening_pool_fdv,current:360}},sample,now),null);
});

test("References require the actual mint, matching decimals and fresh positive dollars",()=>{
  assert.equal(usdRate(mint("lSOL"),9,1.25,sample,now).usd,125);
  assert.equal(usdRate(mint("USDT"),6,null,sample,now).usd,.99);
  assert.equal(usdRate(mint("lSOL"),9,NaN,sample,now),null);
  assert.equal(usdRate("SOL",9,null,sample,now),null);
  assert.equal(usdRate(mint("USDC"),9,null,sample,now),null);
  for(const observed of [now-180001,now+30001,0,Infinity,"12"])
    assert.equal(usdRate(SOL,9,null,{...sample,observed},now),null);
  for (const usd of [0,Infinity,NaN,-20,"1"])
    assert.equal(usdRate(SOL,9,null,{observed:now,quotes:{[SOL]:{usd,decimals:9}}},now),null);
});

test("One-sided launches use effective reserves and whole supply for each shape",()=>{
  for(const preset of ["classic","gentle","balanced"]){
    const terms=launchCurve({supply:100000000000000n,fdv:5000000000n,quoteDecimals:6,cliff:3000000n,preset});
    assert.equal(poolValue({...terms,dec:6},{usd:0.98}),"≈ $4,900");
    assert.equal(poolValue({...terms,dec:6},null),null);
  }
  assert.equal(poolValue({supply:3n,virtualA:1n,virtualB:2n,dec:0},{usd:100}),"≈ $150");
});

test("Pages share one anonymous public read for standard raises",async t=>{
  const orig=global.fetch;
  t.after(()=>{global.fetch=orig;});
  let reads=0;
  global.fetch=async(url,options)=>{
    reads++;
    assert.equal(url,"/api/market?feed=prices");
    assert.equal(options.credentials,"omit");
    assert.equal(options.redirect,"error");
    return Response.json(sample);
  };
  await Promise.all([new Promise(warmLaunchPrices),new Promise(warmLaunchPrices)]);
  assert.equal(reads,1);
  assert.equal(openingValue(sale).text,"≈ $9.75K–$48.8K");
});

test("A custom raise gets only its own mint price, denominated in its exact decimals",async t=>{
  const key="DwUBj9zxuzD8KfFc5NRV2EoAh79FN8Kvya86mZPy6QzY";
  const custom={...sale,currency:"SPL",quote_mint:key,quote_decimals:8,quote_symbol:"USDC",wallet_cap:"0.00000001"};
  const feed={observed:now,quotes:{[key]:{usd:2,decimals:8}}};
  assert.deepEqual(launchQuote(custom),{mint:key,dec:8,label:"DwUB…6QzY"});
  assert.deepEqual(launchTerms(custom),["0.00000001 DwUB…6QzY per wallet"]);
  assert.deepEqual(launchTerms({...custom,quote_token_program:"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}),
    ["Token-2022 raise","0.00000001 DwUB…6QzY per wallet"]);
  const extended={...custom,extended_quote:true,quote_token_program:"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    quote_controls:{transfer_hook:key,hook_authority:key,mint_authority:key,freeze_authority:key,
      transfer_fee:{current:{basis_points:125},next:{basis_points:200},update_authority:key}}};
  assert.deepEqual(launchTerms(extended),["Token-2022 raise","1.25% raise transfer fee · 2% scheduled",
    "Fee can change","Updatable transfer hook","Issuer can freeze","Issuer can mint","0.00000001 DwUB…6QzY per wallet"]);
  assert.equal(launchQuote({...extended,quote_token_program:undefined}),null);
  assert.equal(openingValue(extended,feed,now),null);
  assert.equal(openingValue({...extended,opening_pool_fdv:{soft:100,hard:400}},feed,now).text,"≈ $200–$800");
  assert.equal(launchQuote({...custom,quote_mint:mint("USDT"),quote_decimals:6}).label,"USDT");
  const stable={...custom,quote_mint:mint("USDC"),quote_decimals:6,
    quote_token_program:"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"};
  assert.equal(launchQuote(stable).label,"USDC");
  assert.equal(launchQuote({...stable,quote_decimals:8}),null);
  assert.equal(launchQuote({...stable,quote_token_program:"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}),null);
  assert.equal(openingValue(custom,feed,now).text,"≈ $195–$975");
  for(const data of [sample,{...feed,observed:now-180001},{observed:now,quotes:{[key]:{usd:1,decimals:6}}},
    {observed:now,quotes:{[key]:{usd:-1,decimals:8}}}]){
    assert.equal(openingValue(custom,data,now).text,"≈ 97.5–488 DwUB…6QzY");
  }
  const invalid=[{currency:"USDC"},{currency:"SOL"},{quote_mint:SOL},{quote_mint:mint("USDC")},{quote_token_program:key},
    {quote_mint:key+"?private=1"},{mint:key},{quote_decimals:-1},{quote_decimals:256},{quote_decimals:"8"}]
    .map(x=>({...custom,...x}));
  for(const malformed of invalid)assert.equal(launchQuote(malformed),null);
  const original=global.fetch;
  t.after(()=>{global.fetch=original;});
  const reads=[];
  global.fetch=async(url,opts)=>{
    reads.push([url,opts.credentials,opts.redirect]);
    return Response.json(feed);
  };
  let refreshes=0;
  const update=()=>{refreshes++;};
  await Promise.all([warmRaisePrices([sale,...invalid,custom,custom],update),warmRaisePrices([custom],update)]);
  assert.deepEqual(reads,[["/api/market?feed=raise&mint="+key,"omit","error"]]);
  assert.equal(refreshes,1);
  assert.equal(openingValue(custom).text,"≈ $195–$975");
});

test("homepage keeps valid sales visible when a custom quote is malformed or unpriced",async t=>{
  const originalFetch=global.fetch;
  t.after(()=>{
    global.fetch=originalFetch;
    delete global.document;
    delete global.IntersectionObserver;
  });
  class Element{
    children=[];
    setAttribute(){}
    append(...children){this.children.push(...children);}
    replaceChildren(...children){this.children=children;}
  }
  const ids={lcPresales:new Element(),lcSales:new Element(),lcSaleStatus:new Element()};
  global.document={documentElement:{hasAttribute:()=>true},createElement:()=>new Element(),
    getElementById:id=>ids[id],addEventListener(){}};
  let show;
  global.IntersectionObserver=class {
    constructor(cb){show=()=>cb([{isIntersecting:true}]);}
    observe(){}
  };
  const {bindPresales}=await import("../src/presales.js");
  const row={...sale,phase:"open",full:false,opens:"2026-01-01",closes:"2026-01-03",presale:mint("USDT"),
    launcher:mint("USDC"),mint:mint("JUP")};
  const custom={...row,presale:mint("lSOL"),quote_mint:mint("LEAN"),currency:"SPL",
    quote_symbol:"fake",quote_decimals:9,raised:"0.000000001"};
  const requests=[];
  global.fetch=async url=>{
    requests.push(url);
    // Do not schedule a polling timer once the first render completes.
    global.document.hidden=true;
    if(url==="/presales.json")return Response.json({cluster:"mainnet-beta",unreadable:0,
      presales:[{...custom,quote_mint:"invalid"},custom,row]});
    return Response.json({observed:Date.now(),quotes:{}});
  };
  bindPresales();
  show();
  await new Promise(resolve=>setImmediate(resolve));
  const [first,second]=ids.lcSales.children;
  assert.equal(first.href,"/presales/"+custom.presale);
  assert.equal(first.children[2].title,"Raise mint "+custom.quote_mint);
  assert.equal(first.children[2].children[0].textContent,"0.000000001 / 250 LEAN raised");
  assert.match(first.children[3].children[1].textContent,/LEAN$/);
  assert.equal(second.href,"/presales/"+row.presale);
  assert.match(ids.lcSaleStatus.textContent,/couldn’t/);
  assert.deepEqual(requests.filter(url=>url.includes("raise")),["/api/market?feed=raise&mint="+custom.quote_mint]);
});
