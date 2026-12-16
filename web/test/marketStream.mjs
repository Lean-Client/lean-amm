// Deterministic EventSource, visibility and network lifecycle. No real I/O.
import assert from "node:assert/strict";
import { watchMarket } from "../src/marketStream.js";

function fixture({hidden=false,online=true,throws=false}={}) {
  const timers=new Map(),streams=[],statuses=[],seen=[];
  let calls=0,id=0;
  const host=Object.assign(new EventTarget(),{
    document:Object.assign(new EventTarget(),{hidden}),
    navigator:{onLine:online},
    clearTimeout(key){timers.delete(key);},
    setTimeout(fn,ms){timers.set(++id,{fn,ms});return id;},
    EventSource:class {
      constructor(url,options) {
        calls++;
        if(throws)throw Error("unavailable");
        assert.equal(url,"https://example.invalid/v2/stream?pool=a%2Fb%3Fx%3Dy");
        assert.equal(options.withCredentials,false);
        streams.push(this);
        this.closed=false;
      }
      close(){this.closed=true;}
      send(data='{"ok":true}'){this.onmessage({data});}
    }
  });
  const stop=watchMarket({api:"https://example.invalid/",pool:"a/b?x=y",host,random:()=>0.5,
    onStatus:s=>statuses.push(s),onData:payload=>{
      seen.push(payload);
      if(payload.throw)throw Error("unexpected format");
      return payload.ok;
    }});
  function next(ms){
    assert.equal(timers.size,1);
    const [key,{fn,ms:delay}]=timers.entries().next().value;
    assert.equal(delay,ms);
    timers.delete(key);
    fn();
  }
  function visible(value){
    host.document.hidden=!value;
    host.document.dispatchEvent(new Event("visibilitychange"));
  }
  return {next,visible,streams,seen,timers,statuses,stop,calls:()=>calls,
    emit:type=>host.dispatchEvent(new Event(type))};
}

{
  const f=fixture({hidden:true});
  assert.deepEqual(f.statuses,["paused"]);
  assert.equal(f.streams.length,0);
  f.visible(true);
  f.emit("pageshow");
  f.emit("online");
  assert.equal(f.streams.length,1);
  assert.equal(f.statuses.at(-1),"connecting");
  const first=f.streams[0],late=first.onmessage,error=first.onerror;
  first.send();
  first.send();
  assert.deepEqual(f.statuses,["paused","connecting","connected"]);
  f.visible(false);
  assert.ok(first.closed);
  assert.equal(f.timers.size,0);
  f.emit("pagehide");
  f.visible(true);
  assert.equal(f.streams.length,1);
  f.emit("pageshow");
  assert.equal(f.streams.length,2);
  late({data:'{"ok":true}'});
  error();
  assert.equal(f.seen.length,2);
  assert.equal(f.statuses.at(-1),"connecting");
  f.emit("offline");
  assert.ok(f.streams[1].closed);
  assert.equal(f.statuses.at(-1),"offline");
  assert.equal(f.timers.size,0);
  f.emit("online");
  const last=f.streams[2],delayed=last.onmessage;
  f.stop();
  f.stop();
  delayed({data:'{"ok":true}'});
  f.visible(false);
  f.visible(true);
  f.emit("pageshow");
  assert.ok(last.closed);
  assert.equal(f.timers.size,0);
  assert.equal(f.streams.length,3);
  assert.equal(f.seen.length,2);
}
{
  const f=fixture({online:false});
  assert.deepEqual(f.statuses,["offline"]);
  f.emit("online");
  f.next(38000);
  assert.ok(f.streams[0].closed);
  assert.equal(f.statuses.at(-1),"offline");
  f.next(1600);
  f.streams.at(-1).send();
  f.streams.at(-1).onerror();
  f.next(3200);
  const live=f.streams.at(-1);
  live.send();
  live.send();
  f.next(38000);
  assert.ok(live.closed);
  f.next(1600);
  f.streams.at(-1).onerror();
  f.visible(false);
  assert.equal(f.timers.size,0);
  f.stop();
}
{
  const f=fixture({throws:true});
  for(const delay of [1600,3200,6400,12800,24000,24000])f.next(delay);
  assert.equal(f.calls(),7);
  assert.deepEqual(f.statuses,["offline"]);
  f.stop();
  assert.equal(f.timers.size,0);
}
for(const [data,delivered] of [["{",false],[" ".repeat(1024*1024)+"{}",false],
  ['{"ok":false}',true],['{"throw":true}',true]]) {
  const f=fixture();
  f.streams[0].send(data);
  assert.equal(f.seen.length,Number(delivered));
  assert.deepEqual(f.statuses,["connecting","offline"]);
  assert.ok(f.streams[0].closed);
  f.next(1600);
  assert.equal(f.streams.length,2);
  f.stop();
}
console.log("Market stream lifecycle passed");
