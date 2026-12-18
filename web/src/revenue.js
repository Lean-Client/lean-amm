// Read-only revenue, finalized purchases and worker status. No wallet provider or RPC.
import { LEAN, SOL, TRUSTED } from "./dayPrices.js";

const $ = id => document.getElementById(id);
const set = (id, value) => { $(id).textContent = value; };
const esc = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const isKey = x => typeof x === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const isSig = x => typeof x === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(x);
const short = key => key.slice(0, 4) + "…" + key.slice(-4);
const external = 'target="_blank" rel="noopener noreferrer"';
const validUsd = n => Number.isFinite(n) && n >= 0;
const dollars = new Intl.NumberFormat("en-US", { style:"currency", currency:"USD" });
const axis = new Intl.NumberFormat("en-US", { notation:"compact", maximumSignificantDigits:3 });
const usd = n => !validUsd(n) ? "—" : n > 0 && n < 0.01 ? "<$0.01" : dollars.format(n);
const day = new Intl.DateTimeFormat("en-US", { month:"short", day:"numeric", timeZone:"UTC" });
const clock = new Intl.DateTimeFormat("en-GB", { hour:"2-digit", minute:"2-digit", timeZone:"UTC" });
const date = iso => Number.isFinite(Date.parse(iso)) ? day.format(Date.parse(iso)) : "—";
const stamp = iso => Number.isFinite(Date.parse(iso)) ? date(iso) + ", " + clock.format(Date.parse(iso)) + " UTC" : "—";
const PAGE = 8;
let report, page = 0, ledger = "tokens", cumulative = false;

$("theme").onclick = () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "night" ? "blue" : "night";
  try { localStorage.setItem("theme", root.dataset.theme); } catch {}
};

// Build amounts from raw strings. Small fees may have more digits than can
// be represented by a JS Number, even if their dollar value is tiny.
function units(raw, decimals, places = 6) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw) ||
      !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return "—";
  const digits = raw.padStart(decimals + 1, "0");
  const whole = BigInt(digits.slice(0, digits.length - decimals)).toLocaleString("en-US");
  const fraction = digits.slice(digits.length - decimals).slice(0, places).replace(/0+$/, "");
  if (!fraction && whole === "0" && BigInt(raw)) return "<0." + "0".repeat(places - 1) + "1";
  return whole + (fraction ? "." + fraction : "");
}

function quantity(raw, decimals) {
  if (decimals == null && typeof raw === "string" && /^\d+$/.test(raw)) {
    return BigInt(raw).toLocaleString("en-US") + " raw units";
  }
  return `<span title="${esc(units(raw, decimals, 255))}">${esc(units(raw, decimals))}</span>`;
}

function name(token) {
  if (Object.hasOwn(TRUSTED, token.mint)) return TRUSTED[token.mint];
  const label = typeof token.symbol === "string" && /^[\w.$-]{1,18}$/.test(token.symbol) ? token.symbol : "";
  return label || (isKey(token.mint) ? short(token.mint) : "Unknown");
}

function asset(token) {
  const symbol = name(token);
  const icon = token.mint === SOL
    ? '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="#14162a"/><path fill="#47efbe" d="M10 8h15l-3 4H7z"/><path fill="#6cb5ff" d="M7 14h15l3 4H10z"/><path fill="#a681ff" d="M10 20h15l-3 4H7z"/></svg>'
    : token.mint === LEAN ? '<img src="/s/logo.svg" alt="" width="35" height="35">' : esc(symbol.slice(0, 2));
  const mint = isKey(token.mint)
    ? `<a class="rv-mint-link" href="https://solscan.io/token/${token.mint}" title="${token.mint}" ${external}>${short(token.mint)} ↗</a>`
    : "";
  return `<div class="rv-asset"><span class="rv-avatar" aria-hidden="true">${icon}</span><div><strong>${esc(symbol)}</strong>${mint}</div></div>`;
}

const transaction = sig => isSig(sig)
  ? `<a href="https://solscan.io/tx/${sig}" title="${sig}" ${external}>${short(sig)} ↗</a>` : "Unavailable";
const empty = text => `<p class="rv-empty">${esc(text)}</p>`;

const HEARTBEAT_LIMIT = 45 * 60 * 1000;
let autoTimer;
function automation() {
  clearTimeout(autoTimer);
  const now = Date.now(), status = report?.automation;
  const check = Date.parse(status?.checkedAt), next = Date.parse(status?.nextCheckAt);
  const known = Number.isFinite(check);
  const stale = known && now > check + HEARTBEAT_LIMIT;
  const impact = status?.impactPct;
  const reasons = {
    bought: "The last check resulted in a LEAN purchase.",
    impact: "The quote failed the impact or slippage check." + (Number.isFinite(impact)
      ? " Estimated price impact was " + impact.toLocaleString("en-US",{maximumFractionDigits:4}) + "%." : ""),
    price: "The quote could not be verified against market prices.",
    cooldown: "A limit under the previous buyback policy prevented this trade.",
    route: "No eligible swap route was available.",
    paused: "Buybacks were paused at the last check.",
    funds: "Waiting for the available buyback budget to exceed 5 SOL.",
    checking: "The latest check has no result yet."
  };
  const action = known && Object.hasOwn(reasons, status.action) ? status.action : null;
  const label = action === "bought" ? "Bought" : action === "paused" ? "Paused" : action === "funds" ? "Waiting"
    : action === "checking" ? "Checking" : action ? "Skipped" : "Unavailable";
  set("rvAutoState", stale ? "Stale" : label);
  $("rvAutoState").dataset.tone = stale || action === "paused" ? "warn" : action === "bought" ? "buy" : "";
  const result = action ? reasons[action] : "Buyback status is temporarily unavailable.";
  set("rvAutoResult", stale && label === "Skipped" ? "Last buy skipped. " + result : result);

  for (const [id, raw] of [["rvAvailable",status?.availableRaw], ["rvReserved",status?.liquidityRaw]]) {
    let amount = known ? units(raw, 9) : "—";
    // Even one lamport above the threshold must be visible.
    if (id === "rvAvailable" && amount === "5") amount = units(raw, 9, 9);
    $(id).innerHTML = amount === "—" ? amount : esc(amount) + " <small>SOL</small>";
    $(id).title = amount === "—" ? "" : units(raw, 9, 9) + " SOL";
  }
  const times = $("rvAutoTimes");
  times.replaceChildren();
  if (!known) return;
  const checked = document.createElement("span"), upcoming = document.createElement("span");
  checked.textContent = "Last check " + stamp(status.checkedAt);
  const scheduled = !stale && next > now && next > check;
  const when = scheduled && date(status.checkedAt) === date(status.nextCheckAt)
    ? clock.format(next) + " UTC" : stamp(status.nextCheckAt);
  upcoming.textContent = stale ? "Snapshot over 45 minutes old" :
    scheduled ? "Next check around " + when : "Next check pending";
  times.append(checked, upcoming);
  // Expire the estimate and then flag an old heartbeat even if this tab stays open.
  if (!stale) {
    const expiry = Math.min(check + HEARTBEAT_LIMIT, scheduled ? next : Infinity);
    autoTimer = setTimeout(automation, Math.min(expiry - now + 1000, HEARTBEAT_LIMIT));
  }
}

// Read once after an expected update. Do not poll repeatedly if the server
// only has a signed snapshot. Defer the request while the tab is hidden.
let refreshTimer, deferred = false;
function refreshAfterCheck() {
  clearTimeout(refreshTimer);
  deferred = false;
  const now = Date.now(), check = Date.parse(report?.automation?.checkedAt);
  const next = Date.parse(report?.automation?.nextCheckAt);
  const scheduled = check <= now && next > check && next <= check + HEARTBEAT_LIMIT && next + 60000 > now;
  if (!scheduled && !report?.stale) return;
  scheduleRefresh(report?.stale ? 90000 : next + 60000 - now);
}

function scheduleRefresh(ms) {
  refreshTimer = setTimeout(() => {
    if (document.hidden) deferred = true;
    else refresh();
  }, ms);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    if (report) automation();
    if (deferred) refresh();
  }
});

function records() {
  const box = $("rvRecords");
  $("rvPages").hidden = true;
  if (!report) return;
  const { tokens, launches, buybacks } = report;
  let headers, row, rows, message;
  if (ledger === "tokens") {
    headers = ["Token", "AMM v2", "Fair Launch", "Total earned", "Claimable", "Est. value"];
    rows = [...tokens].sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
    row = t => [asset(t), quantity(t.ammRaw, t.decimals), quantity(t.launchRaw, t.decimals),
      `<b>${quantity(t.totalRaw, t.decimals)}</b>`, quantity(t.claimableRaw, t.decimals),
      validUsd(t.usd) ? `<b>${esc(usd(t.usd))}</b>` : "Unpriced"];
    message = "No protocol fees have accrued in the tracked period.";
  } else if (ledger === "trades") {
    headers = ["Purchase (UTC)", "Spent", "LEAN bought", "Venue", "Transaction"];
    rows = [...(buybacks?.trades ?? [])].sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
    row = t => [stamp(t.at), quantity(t.spentRaw, t.decimals) + " " + esc(name(t)),
      `<b>${quantity(t.leanRaw, buybacks.decimals)}</b>`, esc(t.venue || "Jupiter"), transaction(t.signature)];
    message = !buybacks?.trades || buybacks.boughtRaw == null
      ? "Purchase history is temporarily unavailable." : "No finalized Jupiter buybacks in the tracked period.";
  } else {
    headers = ["Fair Launch", "Settled (UTC)", "Accepted", "Treasury fee", "Buyback fee", "Transaction"];
    rows = [...launches].sort((a,b) => Date.parse(b.settledAt) - Date.parse(a.settledAt));
    row = l => {
      const t = tokens.find(x => x.mint === l.mint);
      const amount = raw => quantity(raw, t?.decimals ?? l.decimals) + " " + esc(name(t ?? l));
      function share(allocated, paid) {
        if (paid != null && paid !== allocated) return amount(allocated) + "<small>Received " + amount(paid) + "</small>";
        return amount(allocated);
      }
      const sale = isKey(l.sale) ? `<a href="/presales/${l.sale}" title="${l.sale}">${short(l.sale)} ↗</a>` : "—";
      return [sale, stamp(l.settledAt), amount(l.acceptedRaw), share(l.treasuryRaw, l.treasuryPaidRaw),
        share(l.buybackRaw, l.buybackPaidRaw), l.verified === false
          ? '<span title="The sale settled. Its fee transfers still need to be matched to a finalized transaction.">Receipt pending</span>'
          : transaction(l.signature)];
    };
    message = "No Fair Launches have settled in the tracked period.";
  }
  if (!rows.length) { box.innerHTML = empty(message); return; }
  page = Math.min(page, Math.ceil(rows.length / PAGE) - 1);
  const start = page * PAGE, end = Math.min(start + PAGE, rows.length);
  const lines = rows.slice(start, end).map(r => "<tr>" + row(r).map((cell, i) =>
    `<td data-heading="${headers[i]}">${cell}</td>`).join("") + "</tr>").join("");
  box.innerHTML = `<table><thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${lines}</tbody></table>`;
  $("rvPages").hidden = rows.length <= PAGE;
  set("rvPageStatus", `${start+1}–${end} of ${rows.length}`);
  $("rvBack").disabled = !start;
  $("rvNext").disabled = end === rows.length;
}

for (const button of document.querySelectorAll("[data-ledger]")) {
  button.onclick = () => {
    ledger = button.dataset.ledger;
    page = 0;
    for (const tab of document.querySelectorAll(".rv-tabs button")) {
      tab.setAttribute("aria-pressed", String(tab.dataset.ledger === ledger));
    }
    records();
    if (!button.closest(".rv-tabs")) {
      const active = document.querySelector('.rv-tabs [aria-pressed="true"]');
      active.focus({ preventScroll:true });
      $("rvLedger").scrollIntoView({block:"start"});
    }
  };
}
function changePage(delta) {
  page += delta;
  records();
  $("rvLedger").scrollIntoView({block:"start"});
}
$("rvBack").onclick = () => changePage(-1);
$("rvNext").onclick = () => changePage(1);

function chart() {
  if (!report) return;
  $("rvPeriodic").setAttribute("aria-pressed", String(!cumulative));
  $("rvCumulative").setAttribute("aria-pressed", String(cumulative));
  const root = $("rvChart");
  const days = [...report.daily].sort((a,b) => a.date.localeCompare(b.date));
  // Keep the chart legible as the archive grows. Window totals remain exact.
  const step = days.length > 31 ? 7 * Math.ceil(days.length / (31 * 7)) : 1;
  set("rvPeriodic", step === 1 ? "Daily" : step === 7 ? "Weekly" : `${step / 7} weeks`);
  const bars = [];
  let amm = 0, launch = 0;
  for (let i = 0; i < days.length; i += step) {
    const group = days.slice(i, i + step);
    if (!cumulative) amm = launch = 0;
    for (const x of group) {
      amm += validUsd(x.ammUsd) ? x.ammUsd : 0;
      launch += validUsd(x.launchUsd) ? x.launchUsd : 0;
    }
    const from = date(group[0].date), to = date(group.at(-1).date);
    const label = cumulative ? "Through " + to : from === to ? to : from + " – " + to;
    bars.push({ date:to, label, amm, launch, total:amm + launch });
  }
  const max = Math.max(0, ...bars.map(b => b.total));
  if (!max) {
    root.innerHTML = empty(report.tokens.length ? "No priced revenue for this period." : "Daily revenue will appear as fees accrue.");
    return;
  }
  const scale = 10 ** Math.floor(Math.log10(max));
  const top = scale * [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => scale * n >= max);
  const grid = Array.from({length:5}, (_, i) =>
    `<div class="rv-axis" aria-hidden="true" style="bottom:${i * 25}%"><span>$${axis.format(top * i / 4)}</span></div>`).join("");
  const ticks = Math.min(bars.length, Math.max(2, Math.floor((root.clientWidth - 49) / 65)));
  const marked = new Set(Array.from({length:ticks}, (_, i) => Math.round((bars.length - 1) * i / Math.max(1, ticks - 1))));
  const columns = bars.map((b, i) => {
    const label = `${b.label}, AMM v2 ${usd(b.amm)}, Fair Launch ${usd(b.launch)}, total ${usd(b.total)}`;
    const block = (n, color) => n > 0 ? `<i class="rv-${color}" style="height:${n / top * 100}%"></i>` : "";
    return `<button type="button" tabindex="${i === bars.length - 1 ? 0 : -1}" aria-label="${esc(label)}">
      <span class="rv-stack">${block(b.amm,"blue")}${block(b.launch,"mint")}</span>
      ${marked.has(i) ? `<span class="rv-day">${esc(b.date)}</span>` : ""}</button>`;
  }).join("");
  root.innerHTML = `<div class="rv-plot">${grid}<div class="rv-bars">${columns}</div></div><div class="rv-tip" hidden></div>`;
  const tip = root.querySelector(".rv-tip");
  const buttons = [...root.querySelectorAll("button")];
  buttons.forEach((button, i) => {
    const b = bars[i];
    function show() {
      tip.innerHTML = `<b>${esc(b.label)} UTC</b><div>AMM v2 <b>${esc(usd(b.amm))}</b></div>
        <div>Fair Launch <b>${esc(usd(b.launch))}</b></div><div>Total <b>${esc(usd(b.total))}</b></div>`;
      tip.hidden = false;
      const midway = button.getBoundingClientRect().left - root.getBoundingClientRect().left + button.offsetWidth / 2;
      const x = midway > root.clientWidth / 2 ? midway - tip.offsetWidth - 10 : midway + 10;
      tip.style.left = Math.max(0, Math.min(x, root.clientWidth - tip.offsetWidth)) + "px";
    }
    button.onfocus = button.onpointerenter = button.onclick = show;
    button.onblur = button.onpointerleave = () => { tip.hidden = true; };
    button.onkeydown = e => {
      if (e.key === "Escape") tip.hidden = true;
      const next = buttons[i + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0)];
      if (next && next !== button) {
        e.preventDefault();
        button.tabIndex = -1;
        next.tabIndex = 0;
        next.focus();
      }
    };
  });
}
$("rvPeriodic").onclick = () => { cumulative = false; chart(); };
$("rvCumulative").onclick = () => { cumulative = true; chart(); };
let width = 0;
new ResizeObserver(([entry]) => {
  if (width !== entry.contentRect.width) { width = entry.contentRect.width; chart(); }
}).observe($("rvChart"));

function draw(data) {
  const { buybacks: wallet, coverage } = data;
  const missing = data.unpricedMints?.length ?? 0;
  const noPrices = missing > 0 && !data.tokens.some(t => validUsd(t.priceUsd));
  set("rvTotal", noPrices ? "—" : usd(data.totalUsd));
  set("rvAmm", noPrices ? "—" : usd(data.ammUsd));
  set("rvLaunch", noPrices ? "—" : usd(data.launchUsd));
  set("rvClaim", noPrices ? "—" : usd(data.claimableUsd));
  set("rvCoverage", "Estimated USD" + (coverage?.from ? " · Since " + date(coverage.from) + ", " +
    new Date(coverage.from).getUTCFullYear() : " · All time"));
  set("rvPricing", (data.pricedAt ? "Priced " + stamp(data.pricedAt) : "USD estimates use current prices") +
    (missing ? " · " + missing + (missing === 1 ? " unpriced mint excluded" : " unpriced mints excluded") : ""));
  set("rvBought", units(wallet?.boughtRaw, wallet?.decimals, 2));
  set("rvHeld", units(wallet?.heldRaw, wallet?.decimals, 2));
  $("rvBought").title = units(wallet?.boughtRaw, wallet?.decimals, 255);
  $("rvHeld").title = units(wallet?.heldRaw, wallet?.decimals, 255);
  set("rvSince", wallet?.since ? "Jupiter buys since " + date(wallet.since) : "Finalized Jupiter purchases");
  $("rvWallet").hidden = !isKey(wallet?.wallet);
  if (isKey(wallet?.wallet)) $("rvWallet").href = "https://solscan.io/account/" + wallet.wallet;
  set("rvSources", Number.isSafeInteger(coverage?.swaps) && Number.isSafeInteger(coverage.settled)
    ? `Data covers ${coverage.swaps.toLocaleString("en-US")} AMM v2 swaps and ${coverage.settled} Fair Launch settlements.`
    : "");
  set("rvTime", "Revenue through " + stamp(data.asOf));
  $("rvNotice").hidden = !data.stale;
  set("rvNotice", data.stale ? "Revenue updates are delayed. Showing verified activity through " + stamp(data.asOf) + ". Retrying automatically." : "");
  automation();
  chart();
  records();
}

async function refresh() {
  const btn = $("rvRefresh");
  if (btn.disabled) return;
  clearTimeout(refreshTimer);
  deferred = false;
  btn.disabled = true;
  try {
    const response = await fetch("/api/revenue", { signal:AbortSignal.timeout(20000) });
    if (!response.ok) throw Error("Revenue unavailable");
    const data = await response.json();
    if (!Number.isFinite(Date.parse(data?.asOf)) || !Array.isArray(data.tokens) ||
        !Array.isArray(data.daily) || !Array.isArray(data.launches) ||
        !data.daily.every(d => typeof d?.date === "string" && Number.isFinite(Date.parse(d.date))) ||
        !data.tokens.every(t => isKey(t?.mint)) || !data.launches.every(l => isKey(l?.sale)) ||
        (data.buybacks?.trades != null && !Array.isArray(data.buybacks.trades))) throw Error("Incomplete snapshot");
    report = data;
    draw(data);
    refreshAfterCheck();
  } catch {
    if (!report) {
      set("rvTime", "Update unavailable");
      automation();
      $("rvChart").innerHTML = empty("Revenue history is unavailable.");
      $("rvRecords").innerHTML = empty("Token balances are unavailable.");
    }
    $("rvNotice").hidden = false;
    $("rvNotice").innerHTML = (report ? "Refresh failed. Showing the previous snapshot." : "Could not load revenue right now.") +
      ' <button type="button">Try again</button>';
    $("rvNotice").querySelector("button").onclick = refresh;
    scheduleRefresh(60000);
  } finally { btn.disabled = false; }
}
$("rvRefresh").onclick = refresh;
refresh();
