// One upstream per API process. Logs are hints for a separate transaction
// read and decoder. Never forward the endpoint, errors or upstream payloads.
import { V2_ENABLED, V2_PROGRAM } from "./v2deployment.mjs";
import { decode, positive } from "./v2state.mjs";

const invoke = new RegExp("^Program " + V2_PROGRAM + " invoke \\[\\d+\\]$");
const subscription = n => Number.isSafeInteger(n) && n >= 0;
const TIMEOUT = 12000, IDLE = 45000;

export function watchV2({ upstreamUrl, onLog, onStatus,
  Socket = globalThis.WebSocket, setTimer = setTimeout, clearTimer = clearTimeout, random = Math.random }) {
  let url, socket, timer, stopped = false, ready, failures = 0;
  const status = value => {
    if (value === ready) return;
    ready = value;
    onStatus(value);
  };
  try {
    url = new URL(upstreamUrl);
    if (!V2_ENABLED || url.protocol !== "https:" || url.username || url.password || url.hash ||
        typeof Socket !== "function") throw Error();
    url.protocol = "wss:";
  } catch {
    status(false);
    return () => {};
  }

  function schedule(fn, delay) {
    clearTimer(timer);
    timer = setTimer(fn, delay);
    timer?.unref?.();
  }
  function close() {
    clearTimer(timer);
    const prior = socket;
    socket = null;
    try { prior?.close(); } catch { /* disconnected */ }
    status(false);
  }
  function retry() {
    close();
    if (stopped) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(5, failures++));
    schedule(connect, Math.round(delay * (0.75 + random() / 4)));
  }
  function connect() {
    if (stopped) return;
    let ws;
    try { ws = socket = new Socket(url.href); }
    catch { retry(); return; }
    let logs, probe;
    const fail = () => { if (ws === socket) retry(); };
    function send(id, method, params) {
      schedule(fail, TIMEOUT);
      try { ws.send(JSON.stringify({ jsonrpc:"2.0", id, method, params })); }
      catch { fail(); }
    }
    // Browser-compatible WebSocket has no ping method. Probe a quiet
    // connection with a brief subscription, without streaming every slot.
    function idle() {
      schedule(() => {
        if (ws !== socket) return;
        probe = 2;
        send(2, "slotSubscribe", []);
      }, IDLE);
    }
    schedule(fail, TIMEOUT);
    ws.onerror = ws.onclose = fail;
    ws.onopen = () => {
      if (ws === socket) send(1, "logsSubscribe", [{ mentions:[V2_PROGRAM] }, { commitment:"confirmed" }]);
    };
    ws.onmessage = ({ data }) => {
      if (ws !== socket || typeof data !== "string" || data.length > 65536) return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg?.jsonrpc !== "2.0") return;
      if (msg.id === 1 && logs === undefined) {
        if (msg.error || !subscription(msg.result)) return fail();
        logs = msg.result;
        idle();
        status(true);
        return;
      }
      if (logs === undefined) return;
      if (probe && msg.id === probe) {
        if (msg.error) return fail();
        if (probe === 2) {
          if (!subscription(msg.result) || msg.result === logs) return fail();
          probe = 3;
          send(3, "slotUnsubscribe", [msg.result]);
        } else {
          if (msg.result !== true) return fail();
          probe = undefined;
          failures = 0;
          idle();
        }
        return;
      }
      if (msg.method !== "logsNotification" || msg.params?.subscription !== logs) return;
      const { context, value } = msg.params.result ?? {};
      const slot = context?.slot, signature = value?.signature;
      if (!positive(slot) || value?.err !== null || typeof signature !== "string" ||
          !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature) || decode(signature).length !== 64 ||
          !Array.isArray(value.logs) || !value.logs.some(line => typeof line === "string" && invoke.test(line))) return;
      failures = 0;
      if (!probe) idle();
      onLog({ signature, slot });
    };
  }
  connect();
  return () => {
    stopped = true;
    close();
  };
}
