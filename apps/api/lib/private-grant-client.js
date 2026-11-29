import {createHmac,randomUUID} from 'node:crypto';
export function createPrivateGrantClient({origin,secret,fetchImpl=fetch}){
 const url=new URL('/internal/room-grant/check',origin);
 if(url.username||url.password||!['https:','http:'].includes(url.protocol)||(url.protocol==='http:'&&!['localhost','127.0.0.1'].includes(url.hostname))||typeof secret!=='string'||secret.length<32)throw Error('Invalid private grant authority configuration');
 return async input=>{
  const raw=JSON.stringify(input),timestamp=String(Date.now()),nonce=randomUUID();
  const signature=createHmac('sha256',secret).update(['rydesync','POST',url.pathname,timestamp,nonce,raw].join('\n')).digest('hex');
  const r=await fetchImpl(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(1800),headers:{'content-type':'application/json','x-av-room-app':'rydesync','x-av-room-timestamp':timestamp,'x-av-room-nonce':nonce,'x-av-room-signature':signature},body:raw});
  if(!r.ok)throw Error('Private grant authority unavailable');
  return r.json();
 };
}
