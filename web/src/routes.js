import { pub, amountOf, readQuote } from "./quotePacket.js";
import { bindTitan, decodeTitan, titanInstructions } from "./titanPacket.js";
import { signSwap } from "./swapWallet.js";
import { Buffer } from "buffer";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { WSOL, ataOf } from "./amm.js";
import { readMint } from "./v2accounts.js";
import { V2_GENESIS } from "./v2deployment.js";
import { check, decodeRoute, packet, PLACEHOLDER, readTables, swapInstructions, UNITS } from "./routePacket.js";
export { viaStakeV2, buildStakeV2 } from "./routeStake.js";
export { viaPoolsV2, buildPoolsV2 } from "./routePools.js";

const TTL = 30000;
const details = new WeakMap();
const reviews = new WeakMap();
const key = x => x.toBase58();

function readPair(mints, rows) {
  const [a,b] = mints.map((mint,i) => {
    // Reject nonzero transfer fees in either fee schedule, custom display
    // amounts, active transfer hooks, and other unsupported extensions.
    const m = readMint(mint,rows[i],0n);
    check(!m.blocked && !m.authorities.permanentDelegate && !m.fee?.bps && !m.upcomingFee?.bps);
    return m;
  });
  return { decIn:a.decimals, decOut:b.decimals, progIn:a.program, progOut:b.program };
}

export function jupiterRoute(raw, request, pair, started) {
  const {from,to,amount,slip}=request;
  const plan = readQuote(raw,request,decodeRoute);
  const {info:{input,output,via,steps},out,min}=plan;
  check(input.program.equals(pair.progIn) && output.program.equals(pair.progOut));
  check(Array.isArray(raw.routePlan) && steps.length === raw.routePlan.length);
  const flow = new Map([[from,amount],[to,-out]]);
  steps.forEach((step,i) => {
    const {swapInfo:s,bps} = raw.routePlan[i];
    check(bps === step.bps && s.label === step.label && s.ammKey === step.pool &&
      s.inputMint === step.inputMint && s.outputMint === step.outputMint);
    flow.set(s.inputMint,(flow.get(s.inputMint) || 0n) - amountOf(s.inAmount));
    flow.set(s.outputMint,(flow.get(s.outputMint) || 0n) + amountOf(s.outAmount));
  });
  check([...flow.values()].every(n => n === 0n));
  check(typeof raw.priceImpactPct === "string" && /^-?\d{1,5}(?:\.\d{1,48})?$/.test(raw.priceImpactPct));
  const impact = Math.max(0, Number(raw.priceImpactPct));
  const label = [...new Set(steps.map(s => s.label))].join(" + ");
  const route = Object.freeze({kind:"jupiter", from,to,amount,out,min,slip,impact,label,via,
    ...pair, expires:started+TTL});
  details.set(route,plan);
  return route;
}

export function titanRoute(raw,request,pair,started) {
  const plan=readQuote(raw,request,decodeTitan);
  const {info:{input,output,via,steps},out,min}=plan;
  check(input.program.equals(pair.progIn) && output.program.equals(pair.progOut));
  check(Number.isSafeInteger(raw.expiresAtMs));
  const expires=Math.min(raw.expiresAtMs,started+TTL);
  check(expires>Date.now());
  // Only display venues inferred from the checked instruction. No impact
  // estimate is provided for this route, so never present one as zero.
  const label=[...new Set(steps.map(s=>s.label))].join(" + ");
  const {from,to,amount,slip}=request;
  const route=Object.freeze({kind:"titan",from,to,amount,out,min,slip,impact:null,label,via,...pair,expires});
  details.set(route,plan);
  return route;
}

// Retain the checked Jupiter plan when a caller requires a stricter floor.
// No extra slippage is applied after the floor is bound into the instruction.
export function tightenJupiterMinimum(quote, min) {
  const plan=details.get(quote);
  check(quote.kind==="jupiter" && plan && typeof min==="bigint" && min>=quote.min && min<=quote.out);
  const constrained=Object.freeze({...quote,min});
  details.set(constrained,plan);
  return constrained;
}

// Only one active request. A response to an earlier amount, slippage,
// network or pair can never replace the route on the current card.
export const createJupiter=render=>createRouter(render,{withTitan:false});
export function createRouter(render,{withTitan=true}={}) {
  let disabledUntil=0;
  let pair, active, timer, refresh;
  function clear() {
    clearTimeout(timer); clearTimeout(refresh);
    active?.controller.abort();
    active = null;
  }
  async function request(state) {
    const {from,to,amount,slip,controller}=state, started=Date.now();
    const meta=pair.meta;
    function get(path) {
      return fetch(path,{
        method:"POST", signal:controller.signal, redirect:"error", cache:"no-store",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({inputMint:from,outputMint:to,amount:String(amount),slippageBps:slip}),
      });
    }
    async function jupiter() {
      const reply=await get("/api/jupiter");
      if (reply.status===404) return null;
      check(reply.ok);
      const raw=await reply.json();
      try { return jupiterRoute(raw,state,meta,started); }
      catch (error) {
        // One constrained retry for unsupported Jupiter venue layouts.
        if (state!==active || !Array.isArray(raw.routePlan) ||
            !raw.routePlan.some(s=>s?.swapInfo?.label!=="Meteora DAMM v2")) throw error;
        const onlyDamm=raw.routePlan.every(s=>["Whirlpool","Meteora DAMM v2"].includes(s?.swapInfo?.label));
        const fallback=await get(onlyDamm?"/api/jupiter?venue=damm":"/api/jupiter?venue=direct");
        check(fallback.ok);
        const direct=await fallback.json();
        check(direct.routePlan?.every(s=>onlyDamm ? s.swapInfo.label==="Meteora DAMM v2" :
          s.swapInfo.inputMint===from && s.swapInfo.outputMint===to));
        return jupiterRoute(direct,state,meta,started);
      }
    }
    async function titan() {
      if (!withTitan || disabledUntil>started) return null;
      const reply=await get("/api/titan");
      if (reply.status===404) return null;
      check(reply.ok);
      const raw=await reply.json();
      if (raw.enabled===false) {
        if (state===active) disabledUntil=Date.now()+300000;
        return null;
      }
      return titanRoute(raw,state,meta,started);
    }
    // Each source can fail independently. A partial comparison is never
    // exposed as final, and no response from a superseded request is used.
    const timeout=setTimeout(()=>controller.abort(),6500);
    const results=await Promise.allSettled([jupiter(),titan()]);
    clearTimeout(timeout);
    if (state!==active) return;
    const now=Date.now();
    const [j,t]=results.map(r=>r.value?.expires>now?r.value:undefined);
    state.route=j;
    state.titan=t;
    state.status=j||t?"ready":results.some(r=>r.status==="rejected")?"unavailable":"none";
    state.until=Math.min(j?.expires??Infinity,t?.expires??Infinity);
    if (j||t) refresh=setTimeout(render,Math.max(1,state.until-now+1));
    else state.until=now+15000;
    render();
  }
  function read({connection,from,to,amount,slip,enabled}) {
    if (!enabled || !from || !to || from === to) { clear(); pair=null; return {status:"idle"}; }
    const now = Date.now();
    if (!pair || pair.from !== from || pair.to !== to || pair.connection !== connection || pair.until <= now) {
      clear();
      const here = pair = {from,to,connection,status:"loading"};
      Promise.resolve().then(async () => {
        const mints = [pub(from),pub(to)];
        // An unresponsive mint reader must not lock the local swap card.
        let deadline;
        try {
          const rows=await Promise.race([
            connection.getMultipleAccountsInfo(mints,"confirmed"),
            new Promise((_,reject)=>{deadline=setTimeout(()=>reject(Error("Mint read timed out")),3500);}),
          ]);
          if (pair!==here) return;
          here.meta=readPair(mints,rows);
        } finally { clearTimeout(deadline); }
        here.status = "idle";
        here.until = Date.now() + 120000;
      }).catch(() => {
        here.status = "unavailable";
        here.until = Date.now() + 15000;
      }).then(() => { if (pair === here) render(); });
    }
    if (!pair.meta || !amount || amount <= 0n) {
      clear();
      return { ...pair.meta, status:amount ? pair.status : "idle" };
    }
    if (!active || amount !== active.amount || slip !== active.slip || active.until <= now) {
      clear();
      const state = active = {from,to,amount,slip,status:"loading",controller:new AbortController()};
      timer = setTimeout(() => request(state), 380);
    }
    return {...pair.meta, status:active.status, route:active.route, titan:active.titan};
  }
  function peek(connection,from,to) {
    return pair?.connection === connection && pair?.from === from && pair?.to === to
      ? pair.meta || {} : {};
  }
  return {read,peek, reset() { clear(); pair=null; }};
}

function bindPayer(payer, {ix,info}, min) {
  // Replace only the placeholder taker and its two independently derived
  // ATAs. Recheck the resulting instruction under the actual payer.
  const replacements = new Map([[key(PLACEHOLDER),payer]]);
  for (const side of [info.input,info.output,info.bridge].filter(Boolean)) {
    replacements.set(key(side.account),ataOf(payer,side.mint,side.program));
  }
  const keys = ix.keys.map(k => ({...k,pubkey:replacements.get(key(k.pubkey)) || k.pubkey}));
  // Express the reviewed integer minimum directly with zero additional
  // tolerance. No second rounding or repricing between review and signature.
  const data = Buffer.from(ix.data);
  data.writeBigUInt64LE(min,info.at+8);
  data.writeUInt16LE(0,info.at+16);
  return new TransactionInstruction({programId:ix.programId,keys,data});
}

// Simulation providers return either null or an empty system account
// after CloseAccount. Neither may retain lamports, data or a token owner.
function isClosed(row) {
  return row===null || (row?.lamports===0 && row.owner===PublicKey.default.toBase58() &&
    row.executable===false && (row.space===undefined || row.space===0) &&
    Array.isArray(row.data) && row.data.length===2 && row.data[0]==="" && row.data[1]==="base64");
}

function balance(row, side, payer) {
  if (!row) return 0n;
  const data = Array.isArray(row.data) ? Buffer.from(row.data[0],"base64") : Buffer.from(row.data);
  check(!row.executable && new PublicKey(row.owner).equals(side.program) && data.length >= 165 &&
    new PublicKey(data.subarray(0,32)).equals(side.mint) &&
    new PublicKey(data.subarray(32,64)).equals(payer) && data[108] === 1);
  return data.readBigUInt64LE(64);
}

export async function buildExternal(connection,payer,q,priority) {
  const b = q.best, plan = details.get(b);
  const titan=b.kind==="titan", provider=titan?"Titan Exchange":"Jupiter";
  const valid = () => {
    if (!plan || Date.now() >= b.expires || b.amount !== q.amount || b.out !== q.out || b.min !== q.min ||
        b.decIn !== q.decIn || b.decOut !== q.decOut) throw Error("Review a fresh "+provider+" quote before signing.");
  };
  valid();
  const swap = titan?bindTitan(plan.ix,payer,b.min):bindPayer(payer,plan,b.min);
  const {input,output,bridge} = titan?decodeTitan(swap,payer):decodeRoute(swap,payer);
  const mints = [input.mint, output.mint];
  const accounts = [payer,input.account,output.account];
  if (bridge) accounts.push(bridge.account);
  const [genesis,rows] = await Promise.all([
    connection.getGenesisHash(),
    connection.getMultipleAccountsInfo([...mints,...accounts,...plan.tables],"confirmed")
  ]);
  check(genesis === V2_GENESIS);
  const pair = readPair(mints,rows);
  check(pair.decIn === b.decIn && pair.decOut === b.decOut &&
    pair.progIn.equals(b.progIn) && pair.progOut.equals(b.progOut));
  const tables = readTables(plan.tables,rows.slice(2+accounts.length));
  const instructions = (titan?titanInstructions:swapInstructions)(payer,swap,priority);
  const tx = packet(payer,instructions,tables,PublicKey.default.toBase58());
  const beforeIn = balance(rows[3],input,payer), beforeOut = balance(rows[4],output,payer);
  async function simulate(packet,{price,units}){
    valid();
    check(units===UNITS && price<=1000000n);
    const {value} = await connection.simulateTransaction(packet, {
      commitment:"confirmed", replaceRecentBlockhash:true, sigVerify:false,
      accounts:{encoding:"base64",addresses:accounts.map(key)}
    });
    if (value.err || value.accounts?.length !== accounts.length) throw Error(provider+" simulation failed. Review a fresh quote.");
    const [wallet,paid,received,middle] = value.accounts;
    const nativeIn = input.mint.equals(WSOL), nativeOut = output.mint.equals(WSOL);
    check(Number.isSafeInteger(rows[2]?.lamports) && Number.isSafeInteger(wallet?.lamports));
    const delta = BigInt(wallet.lamports) - BigInt(rows[2].lamports);
    const fee = 5000n + (BigInt(UNITS) * price + 999999n)/1000000n;
    let rent = !rows[4] && received ? BigInt(received.lamports) : 0n;
    if (bridge) {
      check(middle && balance(middle,bridge,payer) >= balance(rows[5],bridge,payer));
      if (!rows[5]) rent += BigInt(middle.lamports);
    }
    check(rent >= 0n && rent <= 10000000n);
    // Closing WSOL returns its previous lamports, including rent.
    const closed = nativeIn ? rows[3] : nativeOut ? rows[4] : null;
    const native = delta + fee + rent - BigInt(closed?.lamports || 0);
    check(nativeIn ? isClosed(paid) && native === -q.amount : beforeIn - balance(paid,input,payer) === q.amount);
    check(nativeOut ? isClosed(received) && native >= q.min : balance(received,output,payer) - beforeOut >= q.min);
    if (!nativeIn && !nativeOut) check(native === 0n);
  }
  await simulate(tx,{price:BigInt(priority),units:UNITS});
  reviews.set(tx,{tables,simulate,valid});
  valid();
  return { tx, signers:[], beforeSign:valid, ensureCurrent:valid };
}

// Only a locally simulated route can accept an asserted wallet message.
export async function verifyExternal(tx,signed,{current,reviewFee}={}) {
  const context=reviews.get(tx);
  if(tx.version!==0 || !context)throw Error("The wallet changed the reviewed swap transaction.");
  context.valid();
  return signSwap(tx.message,signed,[],{tables:context.tables,simulate:context.simulate,reviewFee,
    current() { current?.(); context.valid(); }});
}


// Existing callers (including the buyback worker) are Jupiter-only.
export async function buildJupiter(connection,payer,q,priority) {
  check(q.best.kind==="jupiter");
  return buildExternal(connection,payer,q,priority);
}
export { verifyExternal as verifyJupiter };
