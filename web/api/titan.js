// Same-origin quotes only. No free-form upstream URL, taker or fee fields.
import { getTitanQuote, isTitanConfigured, validTitanRequest } from "../src/titanServer.js";

const recent=new Map();
function limited(req) {
  const ip=String(req.headers["x-real-ip"]||req.socket?.remoteAddress||"").split(":").slice(0,4).join(":");
  const now=Date.now();
  let entry=recent.get(ip);
  if (!entry || now-entry.start>=60000) {
    if (recent.size>=4096) recent.delete(recent.keys().next().value);
    recent.set(ip,entry={start:now,count:0});
  }
  return ++entry.count>30;
}

export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  const fail=status=>res.status(status).json({error:status===404?"No route":"Quote unavailable"});
  if (req.method!=="POST") return fail(405);
  if (req.headers["sec-fetch-site"]==="cross-site") return fail(403);
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]||"")) return fail(415);
  if (Object.keys(req.query||{}).length || !validTitanRequest(req.body)) return fail(400);
  if (!isTitanConfigured()) return res.status(200).json({enabled:false});
  if (limited(req)) return fail(429);
  const {status,quote}=await getTitanQuote(req.body);
  return status===200?res.status(200).json(quote):fail(status);
}
