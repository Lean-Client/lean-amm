// One read-only subscription for the selected pool. The regular history
// reader remains available if EventSource or the live feed is unavailable.
export function watchMarket({api,pool,onData,onStatus,host=globalThis,random=Math.random}) {
  const doc=host.document;
  if(!api || !pool || !doc || typeof host.EventSource!=="function") {
    onStatus("offline");
    return ()=>{};
  }
  const url=api.replace(/\/+$/,"")+"/v2/stream?pool="+encodeURIComponent(pool);
  let source=null,timer=null,failures=0,status;
  let stopped=false,away=false,online=host.navigator?.onLine!==false;
  function report(next) {
    if(!stopped && status!==next) {
      status=next;
      onStatus(next);
    }
  }
  function schedule(ms,fn) {
    host.clearTimeout(timer);
    const id=host.setTimeout(()=>{
      if(stopped || timer!==id)return;
      timer=null;
      fn();
    },ms);
    timer=id;
  }
  function disconnect() {
    host.clearTimeout(timer);
    timer=null;
    if(!source)return;
    const old=source;
    source=null;
    old.onerror=old.onmessage=null;
    old.close();
  }
  function retry() {
    // Close explicitly to avoid racing the browser's own reconnect loop.
    // Some HTTP failures stop native retries altogether.
    disconnect();
    const delay=Math.min(30000,2000*2**Math.min(failures++,4));
    schedule(delay*(0.6+0.4*random()),sync);
    report("offline");
  }
  function sync() {
    if(stopped)return;
    if(away || doc.hidden || !online) {
      disconnect();
      report(away || doc.hidden?"paused":"offline");
      return;
    }
    if(source || timer!==null)return;
    try { source=new host.EventSource(url,{withCredentials:false}); }
    catch { retry();return; }
    const current=source;
    let received=false;
    const fail=()=>{if(source===current)retry();};
    current.onerror=fail;
    current.onmessage=({data})=>{
      if(source!==current)return;
      try {
        if(typeof data!=="string" || data.length>1024*1024 || onData(JSON.parse(data))!==true)
          return fail();
      } catch { return fail(); }
      if(source!==current)return;
      // A single successful greeting can precede a broken stream. Wait
      // for a second frame before resetting the reconnect backoff.
      if(received)failures=0;
      received=true;
      schedule(38000,fail);
      report("connected");
    };
    schedule(38000,fail); // Three missed 12s heartbeats, including on startup.
    report("connecting");
  }
  const events=[
    [doc,"visibilitychange",sync],
    [host,"pagehide",()=>{away=true;sync();}],
    [host,"pageshow",()=>{away=false;sync();}],
    [host,"offline",()=>{online=false;sync();}],
    [host,"online",()=>{online=true;sync();}],
  ];
  for(const [target,name,fn] of events)target.addEventListener(name,fn);
  sync();
  return ()=>{
    stopped=true;
    disconnect();
    for(const [target,name,fn] of events)target.removeEventListener(name,fn);
  };
}
