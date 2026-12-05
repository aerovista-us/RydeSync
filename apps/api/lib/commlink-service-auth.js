// Dedicated service-to-service protocol. Never carries an upstream identity token.
import {createHmac,timingSafeEqual,randomUUID} from 'node:crypto';
const PREFIX='av-commlink-service-v1',WINDOW=15000;
export const validId=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
export function serviceOrigin(value,{loopback=false}={}){
 const u=new URL(value);
 if(u.origin!==value||u.username||u.password||!(u.protocol==='https:'||(loopback&&u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname))))throw Error('Invalid service origin');
 return u;
}
export function serviceAuth(secret,{now=Date.now}={}){
 if(typeof secret!=='string'||secret.length<32)throw Error('Dedicated CommLink service secret required');
 const seen=new Map();
 const digest=(purpose,raw,t,n)=>createHmac('sha256',secret).update([PREFIX,purpose,t,n,raw].join('\n')).digest();
 function sign(purpose,raw){
  const t=String(now()),n=randomUUID();return {'x-avcl-time':t,'x-avcl-nonce':n,'x-avcl-signature':digest(purpose,raw,t,n).toString('hex')};
 }
 function verify(purpose,raw,h){
  const t=h['x-avcl-time'],n=h['x-avcl-nonce'],s=h['x-avcl-signature'],clock=now();
  if(typeof raw!=='string'||Buffer.byteLength(raw)>4096||typeof t!=='string'||!/^\d{13}$/.test(t)||Math.abs(clock-Number(t))>WINDOW||!validId(n)||typeof s!=='string'||!/^[0-9a-f]{64}$/.test(s)||!timingSafeEqual(digest(purpose,raw,t,n),Buffer.from(s,'hex')))return false;
  for(const [k,expiry] of seen)if(expiry<=clock)seen.delete(k);
  if(seen.has(n)||seen.size>=4096)return false;seen.set(n,Number(t)+WINDOW+1);return true;
 }
 async function post(base,path,purpose,input){
  const raw=JSON.stringify(input),r=await fetch(new URL(path,base),{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(4000),headers:{'content-type':'application/json',...sign(purpose,raw)},body:raw});
  if(!r.ok)throw Error('CommLink authority unavailable');
  return r.json();
 }
 return {sign,verify,post};
}
