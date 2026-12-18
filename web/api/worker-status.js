import {storeReport} from "../treasury/status.mjs";

export default async function handler(req,res){
  res.setHeader("Cache-Control","no-store");
  if(req.method!=="POST")return res.status(405).end();
  if(!/^application\/json\b/.test(req.headers["content-type"]||"") ||
     !(Number(req.headers["content-length"])<=1024))return res.status(400).end();
  try{return res.status(await storeReport(req.body)).end()}
  catch{return res.status(503).end()}
}
