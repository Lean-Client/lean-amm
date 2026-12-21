// Read-only notification centre for the main domain. The two apps mount
// the same module, with a getter for the *current* public wallet address.
import { category, eventURL, follows, labels, symbol, observePrograms, observeSales, observeWallet, watchList } from "./updateEvents.js";

const prefix="lean.updates.v1.", topics=["wallet","sales","programs"];
const minute=60000, limit=35;
const short=s=>s.slice(0,5)+"…"+s.slice(-4);
const clock=n=>new Date(n).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const svg=path=>'<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
const icons={
  bell:svg("M18 8a6 6 0 1 0-12 0c0 6-2.5 6-2.5 9h17C20.5 14 18 14 18 8Z M10 20a2.3 2.3 0 0 0 4 0"),
  wallet:svg("M20 8V6H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h15v-4 M3 8V6c0-1 1-2 2-2h12 M21 10h-5a2 2 0 0 0 0 4h5Z"),
  sales:svg("M12 21V9m-1 6C4 15 3 11 3 7c5 0 9 2 9 8m0-5c0-5 4-7 9-7 0 4-2 8-9 8"),
  programs:svg("M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5Z M8.5 11.5l2.5 2.5 5-5"),
  close:svg("M6 6l12 12M6 18 18 6"), arrow:svg("M6 12h12m-5-5 5 5-5 5"),
  refresh:svg("M20 5v5h-5 M4 19v-5h5 M19.7 10a8 8 0 0 0-15-1M4.3 14a8 8 0 0 0 15 1")
};
const details={
  wallet:["Claims & refunds","Check finalized receipts for this wallet."],
  sales:["Fair Launches","New sales, openings and reminders in the final hour before launch."],
  programs:["Programs & proofs","Get notified when a watched program changes or its proof count moves."],
  desktop:["Browser notifications","Show alerts outside the tab while Lean is open."]
};
function settingsRow(id){
  return '<label class="lu-row">'+(icons[id]||icons.bell)+'<span><b>'+details[id][0]+'</b><small>'+details[id][1]+'</small><small data-note="'+id+'"></small></span><input type="checkbox" role="switch" data-option="'+id+'"></label>';
}
async function walletName(owner){
  const data=new TextEncoder().encode(prefix+owner);
  const digest=await crypto.subtle.digest("SHA-256",data);
  return "wallet."+Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
}
async function load(path,signal){
  const r=await fetch(path,{signal,cache:"no-store",credentials:"omit",redirect:"error"});
  if(!r.ok||Number(r.headers.get("content-length"))>3000000)throw Error();
  return r.json();
}
export function startAlerts(getWallet) {
  const anchor=document.getElementById("theme")||document.getElementById("connect");
  if(!anchor||document.getElementById("leanUpdates"))return;
  const sheet=document.createElement("link");
  sheet.rel="stylesheet";sheet.href="/s/updates.css";document.head.append(sheet);
  const bell=document.createElement("button"),dialog=document.createElement("dialog");
  bell.id="leanUpdates";bell.className="iconbtn";bell.type="button";
  bell.title="Notifications";bell.setAttribute("aria-haspopup","dialog");
  bell.innerHTML=icons.bell+"<i hidden></i>";
  anchor.before(bell);
  dialog.id="leanInbox";dialog.setAttribute("aria-labelledby","luTitle");
  dialog.innerHTML='<div class="lu-header"><h2 id="luTitle">Notifications</h2><button data-close aria-label="Close notifications">'+icons.close+'</button></div>'+
    '<div class="lu-tabs"><button data-viewtab="activity">Activity</button><button data-viewtab="settings">Settings</button></div>'+
    '<div class="lu-body"><div data-activity><div class="lu-tools"><button data-refresh>'+icons.refresh+'Check now</button><button data-seen>Mark all read</button></div><div data-feed></div></div>'+
    '<div data-settings>'+topics.map(settingsRow).join("")+
    '<label class="lu-filter">Launch alerts<select aria-label="Launch alerts" data-followed><option value="all">All Fair Launches</option><option value="following">Following only</option></select></label>'+
    '<div class="lu-links"><a href="/presales">Follow launches</a><a href="/proofs">Watch programs</a></div>'+
    settingsRow("desktop")+'<button data-reset>Clear alerts and settings</button></div></div>'+
    '<p data-status role="status"></p><div class="lu-footer">Saved on this browser. Keep a trading, Fair Launch or Proofs tab open for alerts. Check the latest details before signing.</div>';
  document.body.append(dialog);
  const q=s=>dialog.querySelector(s);
  const note=t=>q('[data-note="'+t+'"]');
  const option=t=>q('[data-option="'+t+'"]');
  const say=message=>{q("[data-status]").textContent=message;};
  let tab="activity",wallet=null,walletKey=null,unavailable=false,epoch=0,desktopFailed=false;
  const jobs=new Map(), failed=new Set();
  const name=t=>t==="wallet"?walletKey:t;
  const storageError=()=>{unavailable=true;say("Browser storage is unavailable. Allow site storage to save alerts.");};
  function read(key){
    if(!key)return null;
    try{
      const raw=localStorage.getItem(prefix+key);
      if(!raw)return null;
      const item=JSON.parse(raw);
      if(item?.enabled!==true)return null;
      return {...item,events:Array.isArray(item.events)?item.events.filter(e=>e&&eventURL(e)&&Number.isSafeInteger(e.at)).slice(0,limit):[]};
    }catch{storageError();return null;}
  }
  function write(key,row){
    if(!key)return false;
    try{
      if(row)localStorage.setItem(prefix+key,JSON.stringify(row));
      else localStorage.removeItem(prefix+key);
      return true;
    }catch{storageError();return false;}
  }
  const enabled=()=>topics.filter(t=>read(name(t)));
  function events(){
    return enabled().flatMap(t=>read(name(t))?.events.filter(e=>category(e.kind)===t)||[]).sort((a,b)=>b.at-a.at);
  }
  function draw(){
    const items=events(),unread=items.filter(e=>!e.seen).length;
    bell.querySelector("i").hidden=!unread;
    bell.setAttribute("aria-label",unread?"Notifications, "+unread+" unread":"Notifications");
    if(!dialog.open)return;
    const prefs=enabled();
    for(const b of dialog.querySelectorAll("[data-viewtab]"))b.setAttribute("aria-pressed",String(b.dataset.viewtab===tab));
    q("[data-activity]").hidden=tab!=="activity";
    q("[data-settings]").hidden=tab!=="settings";
    for(const t of [...topics,"desktop"]){
      const o=option(t);
      o.checked=!!read(name(t));
      o.disabled=unavailable||t==="wallet"&&!walletKey;
      if(t==="desktop"){
        o.disabled ||=typeof Notification!=="function"||Notification.permission==="denied";
        o.checked &&= !o.disabled&&Notification.permission==="granted";
        note(t).textContent=desktopFailed?"Browser alerts unavailable. In-app alerts remain on.":typeof Notification!=="function"?"In-app alerts only on this browser.":
          Notification.permission==="denied"?"Blocked in browser settings.":"";
      }
    }
    note("wallet").textContent=wallet&&walletKey?short(wallet):"Connect a wallet to enable.";
    if(!unavailable)try{
      const count=watchList(localStorage).size;
      note("programs").textContent=count?count+" watched":"Use Watch program on a Directory listing.";
      note("sales").textContent=follows(localStorage).size+" followed on this browser";
    }catch{storageError();}
    q("[data-followed]").value=read("sales")?.following?"following":"all";
    q("[data-followed]").parentElement.hidden=!prefs.includes("sales");
    q("[data-refresh]").disabled=!prefs.length||jobs.size>0;
    q("[data-seen]").disabled=!unread;
    q("[data-reset]").hidden=!prefs.length&&!read("desktop");
    const list=q("[data-feed]");
    if(tab==="activity"){
      list.replaceChildren();
      if(!items.length){
        list.innerHTML='<div class="lu-empty">'+icons.bell+'<b>'+(prefs.length?"No updates yet":"Choose your alerts")+'</b><span>'+(prefs.length?"Changes will appear here after a successful check.":"Get updates on launches, your funds and watched programs.")+'</span><button data-manage>Manage alerts</button></div>';
      }
      for(const event of items){
        const a=document.createElement("a");
        a.href=eventURL(event);a.className="lu-event"+(event.seen?"":" lu-unread");
        a.innerHTML=icons[category(event.kind)]+"<span><b></b><small></small></span>"+icons.arrow;
        const ticker=symbol(event.symbol);
        a.querySelector("b").textContent=(ticker?ticker+" · ":"")+labels[event.kind];
        const levels=Array.isArray(event.levels)?event.levels.filter(x=>["bytecode","source","model","community"].includes(x)).slice(0,4):[];
        const timed=event.kind==="soon"||event.kind==="upcoming";
        a.querySelector("small").textContent=(levels.length?levels.join(", ")+" · ":"")+short(event.id)+" · "+(timed?"Scheduled "+clock(event.opens):clock(event.at));
        a.onclick=()=>{mark(event);dialog.close();};
        list.append(a);
      }
    }
    if(unavailable)return;
    const late=prefs.filter(t=>failed.has(t)||read(name(t))?.partial);
    const times=prefs.map(t=>read(name(t))?.at).filter(Number.isFinite);
    say(jobs.size?"Checking for updates…":late.length?"Incomplete checks · "+late.map(t=>details[t][0]).join(", ")+". Retry with Check now.":
      !prefs.length?"":times.length?"Last checked "+clock(Math.max(...times)):"");
  }
  function mark(target){
    for(const t of enabled()){
      const key=name(t),s=read(key);
      if(!s)continue;
      for(const e of s.events)if(!target||target.id===e.id&&target.at===e.at&&target.kind===e.kind)e.seen=true;
      write(key,s);
    }
    draw();
  }
  function tell(t,items){
    if(!read("desktop")||typeof Notification!=="function"||Notification.permission!=="granted")return;
    const show=items;
    if(!show.length)return;
    try{
      const n=new Notification("Lean Client · "+details[t][0],{body:show.length>1?show.length+" new updates":labels[show[0].kind],tag:t==="programs"&&show.length===1?"lean-directory-"+show[0].id:"lean-"+t});
      n.onclick=()=>{window.focus();open("activity");n.close();};
    }catch{write("desktop",null);desktopFailed=true;}
  }
  async function sample(t,force){
    const key=name(t),before=read(key);
    if(!before||jobs.has(t)||unavailable)return;
    const now=Date.now(),trigger=force?15000:t==="wallet"?5*minute:t==="programs"?2*minute:minute;
    if(now-(before.at||0)<trigger)return;
    const owner=wallet;
    const job=new AbortController(),signal=job.signal;
    jobs.set(t,job);draw();
    const timer=setTimeout(()=>job.abort(),45000);
    const run=async()=>{
      const previous=read(key);
      if(!previous||Date.now()-(previous.at||0)<trigger||signal.aborted)return;
      let result;
      if(t==="wallet"){
        const module="/s/update-wallet.js";
        const {checkWallet}=await import(module);
        result=observeWallet(await checkWallet(owner,signal),previous.state);
      }else if(t==="sales"){
        const followed=previous.following?follows(localStorage):null;
        result=followed&&!followed.size?{state:{},events:[]}:
          observeSales(await load("/presales.json",signal),previous.state,Date.now(),followed);
      }else{
        const watches=watchList(localStorage);
        result=watches.size?observePrograms(await load("/api/programs",signal),previous.state,watches):{state:{},events:[]};
      }
      const fresh=read(key);
      if(!fresh||signal.aborted||fresh.at!==previous.at||fresh.since!==previous.since||
        (t==="wallet"&&(key!==walletKey||getWallet()!==owner)))return;
      const at=Date.now();
      const allowed=t==="programs"?watchList(localStorage):t==="sales"&&fresh.following?follows(localStorage):null;
      const eligible=id=>!allowed||allowed.has(id);
      const unseen=result.events.filter(e=>eligible(e.id)).map(e=>({...e,at,seen:false}));
      const past=fresh.events.filter(e=>eligible(e.id)&&
        (t!=="wallet"||result.state[e.id]===e.kind)&&
        (t!=="sales"||result.state[e.id]===e.kind&&e.closes>at));
      const all=[...unseen,...past].slice(0,limit);
      if(write(key,{...fresh,state:result.state,events:all,at,partial:!!result.partial})){
        failed.delete(t);
        tell(t,unseen);
      }
    };
    try{
      if(navigator.locks)await navigator.locks.request(prefix+key,{ifAvailable:true},lock=>lock&&run());
      else await run();
      if(signal.aborted&&jobs.get(t)===job)failed.add(t);
    }catch{if(jobs.get(t)===job)failed.add(t);}
    finally{
      clearTimeout(timer);
      if(jobs.get(t)===job)jobs.delete(t);
      draw();
    }
  }
  function cancel(t){jobs.get(t)?.abort();jobs.delete(t);failed.delete(t);}
  function refresh(force=false){
    for(const t of enabled())sample(t,force);
    draw();
  }
  async function changed(){
    const current=++epoch;
    cancel("wallet");wallet=getWallet();walletKey=null;draw();
    if(wallet){
      try{
        const key=await walletName(wallet);
        if(current!==epoch||wallet!==getWallet())return;
        walletKey=key;
      }catch{say("Wallet alerts require a secure browser connection.");}
    }
    refresh();
  }
  function open(which){
    tab=which;
    if(!dialog.open)dialog.showModal();
    refresh();
  }
  bell.onclick=()=>open(enabled().length?"activity":"settings");
  dialog.addEventListener("click",e=>{
    const b=e.target.closest("button");
    if(!b)return;
    if(b.hasAttribute("data-close"))dialog.close();
    if(b.dataset.viewtab||b.hasAttribute("data-manage"))open(b.dataset.viewtab||"settings");
    if(b.hasAttribute("data-seen"))mark();
    if(b.hasAttribute("data-refresh"))refresh(true);
    if(b.hasAttribute("data-reset")){
      for(const t of topics)cancel(t);
      try{
        const keys=Object.keys(localStorage).filter(k=>k.startsWith(prefix));
        keys.forEach(k=>localStorage.removeItem(k));
        draw();say("Cleared alerts for this browser. Follows and watches are unchanged.");
      }catch{storageError();}
    }
  });
  dialog.addEventListener("change",async e=>{
    const input=e.target,t=input.dataset.option;
    if(input.hasAttribute("data-followed")){
      if(!read("sales"))return;
      cancel("sales");
      write("sales",{enabled:true,since:Date.now(),following:input.value==="following"});
      refresh();return;
    }
    if(!t)return;
    if(t==="desktop"&&input.checked){
      try{
        desktopFailed=false;
        if(await Notification.requestPermission()!=="granted"){
          draw();say("Browser permission was not granted. In-app alerts are still available.");return;
        }
      }catch{draw();say("Browser notifications are unavailable.");return;}
    }
    cancel(t);
    if(!write(name(t),input.checked?{enabled:true,since:Date.now()}:null)){draw();return;}
    refresh();
  });
  window.addEventListener("storage",e=>{
    if(!e.key||e.key.startsWith(prefix))draw();
    if(e.key?.startsWith("lean.directory.watch.")||e.key?.startsWith("launch.follow."))refresh();
  });
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
  setInterval(()=>{if(!document.hidden||read("desktop"))refresh();},minute);
  changed();
  return changed;
}
