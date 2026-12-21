// Events are observations only. Keep external links, project names, balances, wallet
// addresses and transaction inputs out of the local activity log.
const address=s=>typeof s==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const hash=s=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s);
const validInt=n=>Number.isSafeInteger(n)&&n>=0;
const valid=(v)=>{if(!v)throw Error("Incomplete observation");};
const mainnet="mainnet-beta";
const hour=3600000;
export const labels={
  claim:"Token claim available",both:"Claim tokens and excess funds",refund:"Refund available",
  upcoming:"New scheduled launch",soon:"Opens within the hour",open:"Contributions open",
  code:"Program deployment changed",authority:"Upgrade controls changed",
  proof:"New proof receipts",coverage:"Proof coverage changed"
};
export const symbol=value=>typeof value==="string"&&/^[a-z0-9_-]{1,14}$/i.test(value)?value:"";
export const category=k=>["claim","refund","both"].includes(k)?"wallet":
  ["upcoming","soon","open"].includes(k)?"sales":"programs";
export const eventURL=({kind,id})=>{
  if (!address(id)||!Object.hasOwn(labels,kind)) return null;
  if(category(kind)==="programs")return "/p/"+id;
  return "/presales/"+id+(category(kind)==="wallet"?"?collect=1":"");
};

export function observeSales(data,prior,now,followed=null){
  valid(data?.cluster===mainnet&&Array.isArray(data.presales)&&data.presales.length<=100);
  const state={}, events=[];
  for(const s of data.presales){
    const id=s?.presale, opens=Date.parse(s?.opens), closes=Date.parse(s?.closes);
    valid(address(id)&&!Object.hasOwn(state,id)&&address(s.mint)&&opens<closes&&
      ["notice","open","filled"].includes(s.phase));
    if(followed&&!followed.has(id)||s.phase==="filled"||closes<=now)continue;
    const prev=prior?.[id];
    // A cached preview cannot turn an open sale back into an upcoming one.
    if(s.phase==="notice"&&(prev==="open"||opens<=now)) {
      if(prev)state[id]=prev;
      continue;
    }
    const kind=s.phase==="open"?"open":opens-now<=hour?"soon":"upcoming";
    state[id]=kind;
    // Show the initial schedule in the inbox. Never backfill old instant
    // launches as newly opened when first enabling the feed.
    if(prev!==kind&&(kind!=="open"||prior||followed))events.push({kind,id,opens,closes,symbol:symbol(s.symbol)});
  }
  const partial=Boolean(data.truncated||data.unreadable);
  return {state:partial?{...prior,...state}:state,events,partial};
}

export function observePrograms(data,prior,watches){
  valid(Array.isArray(data?.programs)&&data.programs.length<=10000);
  const state={},events=[];
  let partial=false;
  for(const p of data.programs){
    const id=p?.address;
    if(p?.cluster!==mainnet||!address(id)||!watches.has(id))continue;
    const f=p.facts||{},counts=p.counts||{};
    const evidence=[counts.bytecode,counts.source,counts.model,p.free_count];
    const old=prior?.[id]||watches.get(id);
    if(!validInt(f.read_slot)||!f.read_slot||!evidence.every(validInt)||f.read_slot<(old?.slot||0)){
      partial=true;
      continue;
    }
    // Native programs have no downloadable ELF. Frozen legacy programs
    // may have no recorded deployment slot. Receipts are still useful.
    const hasCode=hash(f.code_sha256)&&
      (f.frozen==="frozen"||f.frozen==="upgradeable"&&address(f.authority));
    if(!hasCode&&f.loader!=="native")partial=true;
    const next={slot:f.read_slot,evidence,code:old?.code,deployed:old?.deployed,
      authority:old?.authority,status:old?.status};
    if(hasCode){
      Object.assign(next,{code:f.code_sha256,authority:f.authority||null,status:f.frozen});
      if(validInt(f.last_deploy_slot))next.deployed=f.last_deploy_slot;
      if(old?.code&&old.code!==next.code||old?.deployed&&old.deployed!==next.deployed)
        events.push({kind:"code",id});
      if(["frozen","upgradeable"].includes(old?.status)&&(old.status!==next.status||old.authority!==next.authority))
        events.push({kind:"authority",id});
    }
    state[id]=next;
    if(!old)continue;
    if(old.evidence?.length===4&&old.evidence.every(validInt)&&evidence.some((v,i)=>v!==old.evidence[i])){
      // A shift between evidence levels is not necessarily a new proof.
      const total=a=>a.reduce((sum,v)=>sum+v,0);
      const label=["bytecode","source","model","community"];
      const levels=evidence.flatMap((v,i)=>v>old.evidence[i]?[label[i]]:[]);
      events.push({kind:total(evidence)>total(old.evidence)?"proof":"coverage",id,levels});
    }
  }
  partial ||= Object.keys(state).length!==watches.size;
  for(const id of watches.keys())if(!state[id]&&prior?.[id])state[id]=prior[id];
  return {state,events,partial};
}

export function observeWallet({rows,incomplete},prior){
  const state={},events=[];
  for(const r of rows){
    if(!r.receipt||r.quoteFrozen&&!r.tokenOnlyClaim)continue;
    const id=String(r.sale);
    valid(address(id));
    const kind=r.phase==="claim"&&r.tokens>0n?(r.back>0n?"both":"claim"):
      ["refund","cancelled","claim"].includes(r.phase)&&r.back>0n?"refund":null;
    if(kind)state[id]=state[id]&&state[id]!==kind?"both":kind;
  }
  for(const [id,kind] of Object.entries(state))if(prior?.[id]!==kind)events.push({kind,id});
  return {state:incomplete?{...prior,...state}:state,events,partial:!!incomplete};
}

export function watchList(storage){
  const watched=new Map(),prefix="lean.directory.watch.v1.";
  for(let i=0;i<storage.length;i++){
    const name=storage.key(i);
    if(!name?.startsWith(prefix))continue;
    const id=name.slice(prefix.length);
    if(!address(id))continue;
    try{
      const row=JSON.parse(storage.getItem(name)),base=row.base;
      if(base?.address!==id||typeof base.proofs!=="string"||typeof row.alerts!=="boolean")continue;
      const a=base.proofs.split(",").map(Number);
      watched.set(id,{...base,evidence:a.length===7?[a[0],a[1],a[2],a[6]]:[],alerts:row.alerts});
    }catch{}
  }
  return watched;
}
export function follows(storage){
  try{
    const ids=JSON.parse(storage.getItem("launch.follow.v1.mainnet-beta")||"[]");
    return new Set(ids.filter(address));
  }catch{return new Set();}
}
