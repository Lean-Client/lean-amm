import {test} from 'node:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import assert from 'node:assert/strict';
import {checkReport} from '../treasury/status.mjs';

test('Only authenticated, fresh, allowlisted worker summaries are accepted',()=>{
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const now=Date.now(),s={checkedAt:new Date(now).toISOString(),nextCheckAt:new Date(now+1500000).toISOString(),
    action:"impact",impactPct:3.85,liquidityRaw:"1467182548",availableRaw:"9000000000"};
  const signed=report=>({report,signature:sign(null,Buffer.from("lean-revenue/1\n"+JSON.stringify(report)),privateKey).toString("base64")});
  const e=signed(s);
  assert.deepEqual(checkReport(e,now,300000,publicKey),s);
  assert.equal(checkReport(e),null);
  assert.equal(checkReport(e,now+300001,300000,publicKey),null);
  assert.equal(checkReport({...e,report:{...s,action:"bought"}},now,300000,publicKey),null);
  for(const patch of [{extra:"data"},{action:"post"},{impactPct:"3"},{liquidityRaw:"-2"},{nextCheckAt:"bad"}]){
    assert.equal(checkReport(signed({...s,...patch}),now,300000,publicKey),null);
  }
});
