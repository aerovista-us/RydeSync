import {CommLinkSession} from './commlink-session.mjs';
import {VoiceClient} from './voice.js';
import {mountCommLinkDock} from './commlink-dock.mjs';
const experienceId=new URL(location.href).searchParams.get('experience');
const status=document.querySelector('#room-status');
async function call(url,options={}){const r=await fetch(url,{...options,credentials:'same-origin',cache:'no-store',redirect:'error'});if(!r.ok)throw Error('Private room access unavailable');return r.json()}
try{
 const context=await call('/v1/private/context?experience='+encodeURIComponent(experienceId));
 const back=new URL(context.returnUrl);
 if(back.origin!=='https://messenger.aerocoreos.com'||back.pathname!=='/')throw Error('Invalid return destination');
 document.querySelector('#return').href=back.href;
 status.textContent=context.title+' · '+context.role;
 const session=new CommLinkSession({makeMedia:o=>new VoiceClient(o),expectedOrigin:location.origin.replace(/^http/,'ws')});
 mountCommLinkDock({session,roomLabel:context.title,admit:async()=>{
  const grant=await call('/v1/private/admit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({experienceId})});
  return {roomId:grant.roomId,memberId:grant.memberId,token:grant.token,wsUrl:grant.wsUrl,getIceServers:async()=>({iceServers:grant.iceServers})};
 }});
}catch{status.textContent='Private room access unavailable. Return to Messenger.'}
