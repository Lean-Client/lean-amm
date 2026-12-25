// Read-only devnet example. The only API request is Pipeline's public quote.
import demo from "./pipeline-demo.json";

const api = "https://pipeline-devnet.up.railway.app/v1";
const $ = id => document.getElementById("pl" + id);
const set = (id, text) => { $(id).textContent = text; };
const node = (tag, text) => Object.assign(document.createElement(tag), { textContent:text });
const short = key => key.slice(0, 5) + "…" + key.slice(-5);
const stamp = iso => new Date(iso).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const explorer = (id, route = "address") => "https://explorer.solana.com/" + route + "/" + id + "?cluster=devnet";
const input = $("Input");

document.getElementById("theme").onclick = () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "night" ? "blue" : "night";
  try { localStorage.setItem("theme", root.dataset.theme); } catch {}
};

function explorerLink(id, label, route) {
  return Object.assign(node("a", short(id) + " ↗"), {
    ariaLabel:label + " on Solana Explorer",
    href:explorer(id, route), title:id, target:"_blank", rel:"noopener noreferrer"
  });
}

function records() {
  const { market, pool, strategy, router, mints, checks, receipts } = demo;
  const url = api + "/markets/" + market;
  for (const [id, suffix] of [["Trades", "/trades"], ["Report", "/checks"], ["Market", ""]]) {
    $(id).href = url + suffix;
    $(id).hidden = false;
  }
  $("Pool").href = explorer(pool);
  set("Pair", mints.map(m => m.symbol).join(" / "));
  for (const { label, detail, slot, signature } of receipts) {
    const item = node("li", "");
    item.append(node("b", label), explorerLink(signature, label, "tx"),
      node("small", [detail, "Slot\u00a0" + slot].filter(Boolean).join(" · ")));
    $("Receipts").append(item);
  }
  set("Checked", "Recorded " + stamp(checks.run_at) + " · Slot\u00a0" + checks.slot);
  for (const [key, label] of [["pass", "Passed"], ["warn", "Warnings"], ["fail", "Failed"], ["skip", "Skipped"]]) {
    const row = node("div", ""), count = node("dd", checks.summary[key]);
    if (checks.summary[key]) count.className = ({pass:"good", fail:"bad", warn:"warn"})[key] || "";
    row.append(node("dt", label), count);
    $("Checks").append(row);
  }
  for (const [label, address] of [["Lean pool", pool], ["Pipeline market", market],
    ["Lean strategy", strategy], ["Pipeline router", router], ...mints.map(m => [m.symbol + " mint", m.mint])]) {
    const row = node("div", ""), value = node("dd", "");
    value.append(explorerLink(address, label));
    row.append(node("dt", label), value);
    $("Accounts").append(row);
  }
}

let side = 0, pending;
const u64 = raw => typeof raw === "string" && /^(0|[1-9]\d{0,19})$/.test(raw) && BigInt(raw) <= 18446744073709551615n;
function units(raw, token) {
  const digits = raw.padStart(token.decimals + 1, "0"), pos = digits.length - token.decimals;
  const fraction = digits.slice(pos).replace(/0+$/, "");
  return digits.slice(0, pos) + (fraction ? "." + fraction : "");
}
function amount() {
  const value = input.value.trim().replace(",", "."), decimals = demo.mints[side].decimals;
  if (!/^\d*\.?\d*$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) return null;
  const raw = BigInt(whole + fraction.padEnd(decimals, "0")).toString();
  return u64(raw) && raw !== "0" ? raw : null;
}

// Both mints are classic SPL tokens. The router rounds 25 bps up, always
// in mint B. Reject a different fee model, a partial fill or a stale direction.
function matches(quote, raw) {
  if (quote?.market !== demo.market || quote.mode !== "exact_in" ||
      quote.amount_in !== raw || quote.net_sent !== raw || quote.strategy_amount_out === "0" ||
      quote.fee_mint !== demo.mints[1].mint || quote.integrator_fee !== "0" ||
      !Number.isSafeInteger(quote.slot) || quote.slot <= 0 ||
      ![quote.pipeline_fee, quote.total_spend, quote.strategy_amount_out, quote.amount_out].every(u64)) return false;
  // The writable output vault identifies the direction. The other account is the pool authority.
  const accounts = quote.strategy_accounts;
  if (!Array.isArray(accounts) || accounts.length !== 2 || accounts.some((account, i) =>
    account?.address !== demo.quotes[side].strategy_accounts[i].address ||
    account.signer !== false || account.writable !== (i === 0))) return false;
  const sent = BigInt(raw), payout = BigInt(quote.strategy_amount_out);
  const fee = ((side ? sent : payout) + 399n) / 400n;
  return BigInt(quote.pipeline_fee) === fee &&
    BigInt(quote.total_spend) === sent + (side ? fee : 0n) &&
    BigInt(quote.amount_out) === payout - (side ? 0n : fee);
}

function display(quote, state, status) {
  const [from, to] = [demo.mints[side], demo.mints[1 - side]], feeToken = demo.mints[1];
  const output = quote ? units(quote.amount_out, to) : "—";
  set("Output", output);
  for (const [el, text] of [[input, input.value], [$("Output"), output]]) {
    el.dataset.size = text.length > 12 ? "long" : text.length > 7 ? "medium" : "";
  }
  set("Fee", quote ? units(quote.pipeline_fee, feeToken) + " " + feeToken.symbol : "—");
  set("Spend", quote ? units(quote.total_spend, from) + " " + from.symbol : "—");
  const beforeFee = quote ? units(side ? quote.amount_in : quote.strategy_amount_out, feeToken) + " " : "";
  set("Side", side ? "Pipeline adds its fee to the " + beforeFee + from.symbol + " input." :
    "Pipeline deducts its fee from the pool’s " + beforeFee + to.symbol + " output.");
  set("Source", state === "api" ? "Live quote" : state === "saved" ? "Snapshot" : "Solana devnet");
  $("Source").dataset.state = $("Status").dataset.state = state;
  $("Api").hidden = state !== "api";
  $("Reset").hidden = state !== "error" && state !== "invalid";
  $("Quote").disabled = state === "loading" || state === "invalid";
  set("Quote", state === "loading" ? "Getting quote…" : quote ? "Refresh quote" : "Get quote");
  set("Status", status);
}

async function refresh() {
  pending?.abort();
  const raw = amount(), from = demo.mints[side], to = demo.mints[1 - side];
  input.setAttribute("aria-invalid", String(!raw));
  if (!raw) {
    display(null, "invalid", "Enter a positive amount with up to " + from.decimals + " decimals.");
    return;
  }
  const url = api + "/quote?" + new URLSearchParams({
    market:demo.market, input_mint:from.mint, output_mint:to.mint, amount:raw, mode:"exact_in"
  });
  const controller = pending = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  display(null, "loading", "Requesting a devnet quote…");
  try {
    const res = await fetch(url, {signal:controller.signal, cache:"no-store", credentials:"omit", redirect:"error"});
    if (!res.ok) throw Error();
    const quote = await res.json();
    if (pending !== controller) return;
    if (!matches(quote, raw)) throw Error();
    $("Api").href = url;
    display(quote, "api", "Pipeline devnet · Slot " + quote.slot);
  } catch {
    if (pending !== controller) return;
    // An example is never substituted for a different amount or direction.
    const saved = demo.quotes[side];
    if (matches(saved, raw)) {
      display(saved, "saved", "Live quote unavailable. Snapshot from " + stamp(demo.capturedAt) + " · Slot " + saved.slot);
    } else {
      display(null, "error", "No quote for this amount. Retry or use the example.");
    }
  } finally {
    clearTimeout(timer);
  }
}

function example() {
  set("From", demo.mints[side].symbol);
  set("To", demo.mints[1 - side].symbol);
  input.value = units(demo.quotes[side].amount_in, demo.mints[side]);
  refresh();
}

records();
input.disabled = $("Flip").disabled = false;
input.oninput = () => {
  pending?.abort();
  pending = null;
  input.removeAttribute("aria-invalid");
  display(null, "edit", "Get a quote for the new amount.");
};
input.onkeydown = event => { if (event.key === "Enter" && !$("Quote").disabled) refresh(); };
$("Quote").onclick = refresh;
$("Reset").onclick = example;
$("Flip").onclick = () => { side = 1 - side; example(); };
example();
