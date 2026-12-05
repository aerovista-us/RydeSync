import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {HttpError,json,readJson} from './lib/http.js';
import {describeGatewaySession} from './lib/identity.js';
import {browserSessionFromRequest,clearAuthStateCookies} from './lib/browser-session.js';
import {beginBrowserLogin,completeBrowserLogin,browserLogout} from './lib/browser-auth.js';
import {createPrivateRoomAdmission} from './lib/private-room-admission.js';
import {createPrivateGrantClient} from './lib/private-grant-client.js';
import {issueRoomToken,verifyRoomToken} from './lib/room-token.js';
import {issueTurnIceServers} from './lib/turn-credentials.js';
import {RealtimeHub} from './lib/realtime.js';
import {serviceAuth,serviceOrigin} from './lib/commlink-service-auth.js';

const valid=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
const err=(status,code)=>{throw new HttpError(status,code,code.replaceAll('_',' '))};
const ASSETS=new Set(['commlink-core.mjs','commlink-session.mjs','commlink-controls.mjs','commlink-dock.mjs','commlink-dock.css','voice.js','private-room.js']);
const HTML='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AV Private Room</title><link rel="stylesheet" href="/private/assets/commlink-dock.css"><main><h1>Private crew room</h1><p id="room-status" role="status">Checking access…</p><a id="return" href="https://messenger.aerocoreos.com/">Return to Messenger</a></main><script type="module" src="/private/assets/private-room.js"></script></html>';

// Separate process/profile only. No public room creation, join, map, music or invite
// endpoints. Caller must use a dedicated room-token secret and a registered origin.
export function createPrivatePilotServer(config,{spec,assetsRoot,lookupGrant,bridge,commlink,now=()=>Date.now()}={}){
 if(config.identity?.appId!=='rydesync'||typeof config.roomTokenSecret!=='string'||config.roomTokenSecret.length<32||
    !spec||!valid(spec.experienceId)||!valid(spec.roomId)||!Array.isArray(spec.members)||spec.members.length<2||spec.members.length>12||
    !Number.isSafeInteger(spec.expiresAt)||spec.expiresAt<=now()||!assetsRoot)throw Error('Explicit isolated private pilot configuration required');
 if(config.voice?.turnUrls?.length&&!(typeof config.voice.turnSharedSecret==='string'&&config.voice.turnSharedSecret.length>=16))throw Error('Private pilot requires ephemeral TURN credentials');
 const origin=new URL(config.publicBaseUrl).origin;
 if(!origin.startsWith('https://')&&!/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(origin))throw Error('HTTPS required');
 const authority=lookupGrant||createPrivateGrantClient(bridge);
 const shell=commlink?.enabled===true?(()=>{
  if(commlink.secret===config.roomTokenSecret||commlink.secret===bridge?.secret||commlink.secret===config.identity.serviceSecret)throw Error('Distinct CommLink service credential required');
  const auth=serviceAuth(commlink.secret,{now}),base=serviceOrigin(commlink.messengerOrigin,{loopback:true});
  return {auth,check:scope=>auth.post(base,'/internal/commlink/check','provider-to-messenger/check',scope)};
 })():null;
 const shellScope=r=>({binding:r.binding,experienceId:spec.experienceId,identityId:r.identityId,roomId:spec.roomId});
 const scopeValid=x=>x&&Object.keys(x).sort().join(',')==='binding,experienceId,identityId,roomId'&&Object.values(x).every(valid)&&x.experienceId===spec.experienceId&&x.roomId===spec.roomId;
 async function shellLive(scope){const g=await shell.check(scope);return g?.allowed===true&&Number.isSafeInteger(g.expiresAt)&&g.expiresAt>now()?g:null}

 const members=new Map(),byIdentity=new Map();
 for(const entry of spec.members){
  if(!valid(entry.identityId)||byIdentity.has(entry.identityId)||!['host','rider'].includes(entry.role))throw Error('Invalid pilot cohort');
  const member={id:randomUUID(),identityId:entry.identityId,role:entry.role,displayName:String(entry.displayName||'Participant').slice(0,60),joinedAt:now()};
  members.set(member.id,member);byIdentity.set(member.identityId,member);
 }
 if([...members.values()].filter(m=>m.role==='host').length!==1)throw Error('One explicit host required');
 const room={id:spec.roomId,name:'Private crew room',mode:'group_ride',members,createdAt:now(),expiresAt:spec.expiresAt};
 const rooms={resolve(id){if(id!==room.id||room.expiresAt<=now())err(404,'room_not_found');return room},publicRoom(r){return {id:r.id,name:r.name,mode:r.mode,expiresAt:new Date(r.expiresAt).toISOString(),memberCount:r.members.size,locked:true}},prune(){}};
 const cfg={...config,identity:{...config.identity,timeoutMs:Math.min(config.identity.timeoutMs||1800,1800)},voice:{...config.voice,leaseRoomIds:[room.id]}};
 const receipts=new Map();
 const byMember=new Map();
 const query=identityId=>({identityId,experienceId:spec.experienceId,roomId:room.id,appId:'rydesync'});
 function grantValid(g,identityId){
  const m=byIdentity.get(identityId);
  return Boolean(m&&g?.allowed===true&&g.identityId===identityId&&g.appId==='rydesync'&&g.experienceId===spec.experienceId&&g.roomId===room.id&&g.role===m.role&&valid(g.grantId)&&valid(g.returnConversationId)&&g.revoked!==true&&Number.isSafeInteger(g.expiresAt)&&g.expiresAt>now()&&room.expiresAt>now());
 }
 async function identity(req){
  const session=browserSessionFromRequest(req,cfg,now());
  if(!session?.upstreamToken)err(401,'gateway_session_required');
  const i=await describeGatewaySession(session.upstreamToken,cfg,session.principal.identityId);
  if(!['founder','admin','staff'].includes(i.avccRole))err(403,'staff_identity_required');
  return {session,identityId:i.identityId,authenticated:true,authState:'gateway_session'};
 }
 async function authorize(req,experienceId){
  if(experienceId!==spec.experienceId)err(404,'room_not_found');
  const principal=await identity(req);
  if(!byIdentity.has(principal.identityId))err(404,'room_not_found');
  const grant=await authority(query(principal.identityId));
  if(!grantValid(grant,principal.identityId))err(403,'room_grant_required');
  return {principal,grant};
 }
 function forget(r){if(!r)return;r.revoked=true;receipts.delete(r.jti);if(byMember.get(r.memberId)===r)byMember.delete(r.memberId)}
 function prune(){for(const r of receipts.values())if(r.expiresAt<=now())forget(r)}
 async function verifyReceipt(r){
  if(!r||r.revoked||r.expiresAt<=now()||room.expiresAt<=now()||byMember.get(r.memberId)!==r)return false;
  if(r.checkedUntil>now())return true;
  if(r.pending)return r.pending;
  const start=now();
  r.pending=(async()=>{
   try{
    const [i,g]=await Promise.all([r.binding?shellLive(shellScope(r)):describeGatewaySession(r.upstreamToken,cfg,r.identityId),authority(query(r.identityId))]);
    if(r.revoked||r.expiresAt<=now()||byMember.get(r.memberId)!==r||!(r.binding?i&&i.expiresAt>=r.expiresAt:['founder','admin','staff'].includes(i?.avccRole))||!grantValid(g,r.identityId)||g.grantId!==r.grantId){forget(r);return false}
    r.checkedUntil=start+1000;return true;
   }catch{forget(r);return false}
  })();
  try{return await r.pending}finally{r.pending=null}
 }
 const admission=createPrivateRoomAdmission({lookupGrant:authority,lookupMember:async({roomId,identityId,role})=>{
  const m=byIdentity.get(identityId);
  return roomId===room.id&&m?.role===role?{...m,roomId,expiresAt:room.expiresAt}:null;
 },issueToken:p=>issueRoomToken(p,cfg.roomTokenSecret,now()),now});
 const privateAccess={check:verifyReceipt,async claim({token,roomId,request}){
  let c;try{c=verifyRoomToken(token,cfg.roomTokenSecret,now())}catch{return null}
  const r=receipts.get(c.jti);
  if(!r||r.claimed||r.revoked||c.room_id!==roomId||r.memberId!==c.member_id||r.identityId!==c.identity_id)return null;
  if(r.binding){
   const h=request.headers,scope=shellScope(r);
   if(!shell||h.cookie||h['x-avcl-binding']!==r.binding||h['x-avcl-experience']!==scope.experienceId||h['x-avcl-identity']!==scope.identityId||!shell.auth.verify('messenger-to-provider/upgrade',JSON.stringify({...scope,key:h['sec-websocket-key']}),h))return null;
  }else{
   const session=browserSessionFromRequest(request,cfg,now());
   if(!session||session.upstreamToken!==r.upstreamToken||session.principal.identityId!==r.identityId)return null;
  }
  r.checkedUntil=0;if(!await verifyReceipt(r)||r.claimed)return null;r.claimed=true;return r;
 }};
 const sameOrigin=req=>{if(req.headers.origin!==origin)err(403,'invalid_origin')};
 const server=http.createServer(async(req,res)=>{
  res.setHeader('cache-control','no-store');res.setHeader('x-content-type-options','nosniff');res.setHeader('referrer-policy','no-referrer');
  res.setHeader('permissions-policy','geolocation=(), camera=(), microphone=(self)');
  res.setHeader('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' "+origin.replace(/^http/,'ws')+"; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
  let url;
  try{
   url=new URL(req.url,origin);
   if(req.method==='GET'&&url.pathname==='/health')return json(res,200,{ok:true,service:'rydesync-private-pilot',roomStorage:'isolated-memory',publicJoin:false});
   if(req.method==='GET'&&url.pathname==='/auth/login')return beginBrowserLogin(res,cfg,url);
   if(req.method==='GET'&&url.pathname==='/auth/callback')return await completeBrowserLogin(req,res,url,cfg);
   if(req.method==='POST'&&url.pathname==='/auth/logout'){sameOrigin(req);const s=browserSessionFromRequest(req,cfg,now());for(const r of receipts.values())if(r.upstreamToken===s?.upstreamToken)forget(r);return await browserLogout(req,res,cfg)}
   if(req.method==='GET'&&url.pathname==='/private/room'){
    await authorize(req,url.searchParams.get('experience'));res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(HTML);
   }
   if(req.method==='GET'&&url.pathname.startsWith('/private/assets/')){
    const file=url.pathname.slice('/private/assets/'.length);
    if(!ASSETS.has(file))err(404,'not_found');
    const body=await readFile(path.join(assetsRoot,file));res.writeHead(200,{'content-type':file.endsWith('.css')?'text/css':'text/javascript; charset=utf-8'});return res.end(body);
   }
   if(req.method==='GET'&&url.pathname==='/v1/private/context'){
    const {grant}=await authorize(req,url.searchParams.get('experience'));
    const back=new URL('https://messenger.aerocoreos.com/');back.searchParams.set('conversation',grant.returnConversationId);
    return json(res,200,{title:room.name,role:grant.role,returnUrl:back.href});
   }
   if(req.method==='POST'&&req.url==='/internal/commlink/admit'){
    if(!shell)err(404,'not_found');
    const parts=[];let bytes=0;for await(const c of req){bytes+=c.length;if(bytes>4096)err(413,'invalid_admission');parts.push(c)}
    const raw=Buffer.concat(parts).toString('utf8');
    if(!shell.auth.verify('messenger-to-provider/admit',raw,req.headers))err(403,'service_denied');
    let x;try{x=JSON.parse(raw)}catch{err(400,'invalid_admission')}
    if(!scopeValid(x)||!byIdentity.has(x.identityId))err(403,'room_scope_denied');
    const first=await shellLive(x),grant=await authority(query(x.identityId));
    if(!first||!grantValid(grant,x.identityId))err(403,'room_grant_required');
    const result=await admission.admit({principal:{identityId:x.identityId,authenticated:true,authState:'verified'},experienceId:x.experienceId,roomId:x.roomId});
    const fresh=await shellLive(x),g=await authority(query(x.identityId));
    if(!fresh||!grantValid(g,x.identityId)||g.grantId!==grant.grantId)err(403,'grant_changed');
    const c=verifyRoomToken(result.token,cfg.roomTokenSecret,now()),expiresAt=Math.min(result.expiresAt,c.exp*1000,fresh.expiresAt,g.expiresAt);
    if(expiresAt<=now())err(403,'grant_expired');
    prune();forget(byMember.get(result.memberId));
    const receipt={jti:c.jti,binding:x.binding,memberId:result.memberId,identityId:x.identityId,grantId:g.grantId,expiresAt,checkedUntil:0,claimed:false,revoked:false};
    receipts.set(c.jti,receipt);byMember.set(result.memberId,receipt);
    const ice=issueTurnIceServers({roomId:room.id,memberId:result.memberId,roomExpiresAt:expiresAt},cfg);
    return json(res,200,{...result,expiresAt,iceServers:ice.iceServers});
   }
   if(req.method==='POST'&&url.pathname==='/v1/private/admit'){
    sameOrigin(req);const x=await readJson(req,{limitBytes:1024});
    if(!x||Object.keys(x).join(',')!=='experienceId')err(400,'invalid_admission');
    const {principal,grant}=await authorize(req,x.experienceId);
    const result=await admission.admit({principal,experienceId:x.experienceId,roomId:room.id});
    const fresh=await authorize(req,x.experienceId);
    if(fresh.principal.session.upstreamToken!==principal.session.upstreamToken||fresh.grant.grantId!==grant.grantId)err(403,'grant_changed');
    const c=verifyRoomToken(result.token,cfg.roomTokenSecret,now());
    const expiresAt=Math.min(result.expiresAt,c.exp*1000,principal.session.exp*1000,fresh.grant.expiresAt);
    if(expiresAt<=now())err(403,'grant_expired');
    prune();forget(byMember.get(result.memberId));
    const receipt={jti:c.jti,memberId:result.memberId,identityId:principal.identityId,grantId:grant.grantId,upstreamToken:principal.session.upstreamToken,expiresAt,checkedUntil:0,claimed:false,revoked:false};
    receipts.set(c.jti,receipt);byMember.set(result.memberId,receipt);
    const ice=issueTurnIceServers({roomId:room.id,memberId:result.memberId,roomExpiresAt:expiresAt},cfg);
    const ws=new URL('/v1/realtime',origin.replace(/^http/,'ws'));ws.searchParams.set('room',room.id);
    return json(res,200,{...result,expiresAt,wsUrl:ws.href,iceServers:ice.iceServers});
   }
   err(404,'not_found');
  }catch(e){
   if(url?.pathname==='/auth/callback'){res.writeHead(400,{'set-cookie':clearAuthStateCookies(url.searchParams.get('state'),cfg),'content-type':'text/plain'});return res.end('Sign-in rejected')}
   const status=Number.isInteger(e.status)&&[400,401,403,404,409,413,503].includes(e.status)?e.status:503;
   return json(res,status,{error:{code:status===503?'authority_unavailable':e.code||'request_rejected'}});
  }
 });
 const sockets=new Set();
 server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket))});
 const hub=new RealtimeHub({server,rooms,config:cfg,privateAccess,now});
 server.shutdown=async()=>{
  for(const r of receipts.values())forget(r);hub.shutdown();
  // Include unauthenticated upgrades, not just admitted hub connections.
  const closed=new Promise(resolve=>server.close(resolve));
  for(const socket of sockets)socket.destroy();
  await closed;
 };
 return server;
}
