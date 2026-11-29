import test from 'node:test';
import assert from 'node:assert/strict';
import {createPrivatePilotServer} from '../private-pilot-server.js';
import {createPrivateGrantClient} from '../lib/private-grant-client.js';

const config={nodeEnv:'test',publicBaseUrl:'http://127.0.0.1',roomTokenSecret:'test-only-private-room-key'.repeat(2),identity:{appId:'rydesync',mode:'required'},voice:{enabled:true,stunUrls:[],turnUrls:[]},realtime:{authTimeoutMs:1000,heartbeatMs:60000,maxMessageBytes:32768},location:{staleAfterMs:120000}};
const spec=()=>({experienceId:'fixture-experience',roomId:'fixture-ryde',expiresAt:Date.now()+120000,members:[{identityId:'test-host',role:'host'},{identityId:'test-rider',role:'rider'}]});
const args=()=>({spec:spec(),assetsRoot:new URL('../../web',import.meta.url).pathname,lookupGrant:async()=>({allowed:false})});
test('private profile requires explicit cohort, independent token config and ephemeral TURN',()=>{
 assert.throws(()=>createPrivatePilotServer(config,{}));
 assert.throws(()=>createPrivatePilotServer({...config,roomTokenSecret:'short'},args()));
 assert.throws(()=>createPrivatePilotServer({...config,voice:{...config.voice,turnUrls:['turn:example.test'],turnUsername:'static',turnCredential:'static'}},args()));
 assert.throws(()=>createPrivateGrantClient({origin:'http://external.example',secret:'x'.repeat(32)}));
});
test('private profile denies anonymous room entry, foreign origin, and public route bypass',async()=>{
 const s=createPrivatePilotServer(config,args());
 await new Promise(r=>s.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+s.address().port;
 try{
  const health=await(await fetch(base+'/health')).json();assert.equal(health.publicJoin,false);
  assert.equal((await fetch(base+'/private/room?experience=fixture-experience')).status,401);
  assert.equal((await fetch(base+'/v1/private/admit',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:'{}'})).status,403);
  for(const [route,method] of [['/v1/rooms','POST'],['/v1/rooms/fixture-ryde','GET'],['/v1/rooms/fixture-ryde/join','POST'],['/join/ABCDEFGH','GET'],['/v1/voice/ice','POST'],['/v1/echoverse/catalog','GET']])assert.equal((await fetch(base+route,{method})).status,404);
 }finally{await s.shutdown()}
});
