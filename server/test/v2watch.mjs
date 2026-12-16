// Deterministic, offline. No RPC, credentials, network sockets or wall timers.
import assert from "node:assert/strict";
import { watchV2 } from "../v2watch.mjs";
import { V2_PROGRAM } from "../v2deployment.mjs";
import { encode } from "../v2state.mjs";

const signature = encode(Buffer.alloc(64, 8));
const invocation = "Program " + V2_PROGRAM + " invoke [2]";
const sockets = [], timers = new Set(), events = [], status = [];
class Socket {
  sent = [];
  constructor(url) { this.url = url; sockets.push(this); }
  send(msg) { this.sent.push(JSON.parse(msg)); }
  close() { this.closed = true; this.onclose(); }
  receive(msg) { this.onmessage({ data:JSON.stringify({ jsonrpc:"2.0", ...msg }) }); }
  notify(changes = {}, slot = 420, subscription = 0) {
    this.receive({ method:"logsNotification", params:{ subscription, result:{ context:{slot},
      value:{ err:null, signature, logs:[invocation], ...changes } } } });
  }
}
const opts = {
  upstreamUrl:"https://rpc.invalid/path?test=1", Socket, random:() => 0,
  setTimer(fn, delay) { const timer = {fn, delay}; timers.add(timer); return timer; },
  clearTimer(timer) { timers.delete(timer); },
  onLog:row => events.push(row), onStatus:value => status.push(value),
};
function advance(ms) {
  assert.equal(timers.size, 1);
  const [timer] = timers;
  assert.equal(timer.delay, ms);
  timers.delete(timer);
  timer.fn();
}
for (const invalid of [{Socket:null},{upstreamUrl:"http://rpc.invalid"},{upstreamUrl:"bad"}]) {
  watchV2({...opts,...invalid})();
  assert.deepEqual(status.splice(0),[false]);
  assert.equal(sockets.length + timers.size,0);
}
const stop = watchV2(opts);
const first = sockets[0];
assert.equal(first.url,"wss://rpc.invalid/path?test=1");
first.onopen();
assert.deepEqual(first.sent, [{ jsonrpc:"2.0", id:1, method:"logsSubscribe",
  params:[{mentions:[V2_PROGRAM]}, {commitment:"confirmed"}] }]);
first.notify();
first.receive({ id:1,result:0 });
first.receive({ id:1,result:99 });
first.onmessage({data:"{"});
first.onmessage({data:" ".repeat(70000)});
first.notify({},420,1);
first.notify({},-1);
for (const error of [{err:{}}, {signature:"x"}, {signature:"1".repeat(88)}, {signature:["x"]},
  {logs:[]}, {logs:[{}]}, {logs:["Program log: " + invocation]}, {logs:["Program other invoke [1]"]}])
  first.notify(error);
assert.deepEqual(events,[]);
first.notify();
assert.deepEqual(events,[{signature,slot:420}]);
assert.deepEqual(status,[true]);

advance(45000);
assert.equal(first.sent.at(-1).method,"slotSubscribe");
first.receive({id:2,result:11});
assert.deepEqual(first.sent.at(-1),{jsonrpc:"2.0",id:3,method:"slotUnsubscribe",params:[11]});
first.notify({},421);
first.receive({id:3,result:true});
advance(45000);
advance(12000);
assert(first.closed);
first.onerror();
assert.deepEqual(status,[true,false]);
advance(750);
const second = sockets[1];
first.onopen();
first.onclose();
first.notify();
assert.equal(events.length,2);
assert.equal(first.sent.length,4);
advance(12000);
assert(second.closed);
advance(1500);
const third = sockets[2];
third.onopen();
third.receive({id:1,error:{message:"rejected"}});
assert(third.closed);
advance(3000);
const fourth = sockets[3];
fourth.onopen();
fourth.receive({id:1,result:3});
fourth.notify({},422,3);
assert.deepEqual(events.at(-1),{signature,slot:422});
assert.deepEqual(status,[true,false,true]);
stop();
stop();
fourth.notify({},423,3);
assert.equal(events.length,3);
assert.equal(timers.size,0);
assert.deepEqual(status,[true,false,true,false]);

const cancel = watchV2({...opts,Socket:class { constructor() { throw Error("connection failed"); } }});
for (const delay of [750,1500,3000,6000,12000,22500,22500]) advance(delay);
cancel();
assert.equal(timers.size,0);
console.log("v2watch subscription, filtering, liveness, reconnect and cleanup passed");
