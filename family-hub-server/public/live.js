'use strict';
/* Connects the Family Hub page to the private household server.
   Runs after the main script in family-hub/index.html and replaces a few of its functions:
   save, pages, sync and updateSignIn. The page itself keeps working as a public demo without this file. */
(() => {
const STORE='family-hub-live',LISTS=['tasks','shopping','events','logs'],VALUES=['meal','name'],EVERY=15000,PATIENCE=30000;
const blank=()=>({tasks:[],shopping:[],events:[],logs:[],meal:'',name:''});
let view=null,outbox=[],shadow,earlyCalendars=null,working=false,again=false,offline=false,calendarReady=false,calendarKey='';
try{const saved=JSON.parse(localStorage.getItem(STORE));view=saved?.view||null;outbox=Array.isArray(saved?.outbox)?saved.outbox:[]}catch{}

const isMember=()=>view?.me.role!=='display';
const clone=value=>JSON.parse(JSON.stringify(value));
function keep(){try{localStorage.setItem(STORE,JSON.stringify({view,outbox}))}catch{toast('Could not save on this device')}}

async function request(path,body){
  const options=body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{};
  /* Without a limit, one lost request would stop this page from syncing until it is reloaded.
     AbortSignal.timeout is missing from older TV browsers. */
  const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),PATIENCE);
  let response,answer;
  try{
    response=await fetch(path,{credentials:'same-origin',cache:'no-store',signal:stop.signal,...options});
    if(response.status===204)return null;
    answer=await response.json().catch(error=>{if(stop.signal.aborted)throw error;return {}});
  }finally{clearTimeout(timer)}
  if(response.ok)return answer;
  if(response.status===401)forgetHousehold();
  throw Object.assign(Error(answer.error||'The family server did not answer'),{status:response.status,code:answer.code});
}

/* ---- Shared lists ---- */

/* What this device last showed, so the next save can tell what the person changed. */
function snapshot(){
  const lists=Object.fromEntries(LISTS.map(list=>[list,new Map(data[list].map(item=>[item.id,item.done===true]))]));
  return {...lists,...Object.fromEntries(VALUES.map(key=>[key,data[key]||'']))};
}

function collectChanges(){
  const changes=[],add=change=>changes.push({changeId:uid(),...change});
  for(const list of LISTS){
    const before=shadow[list],ids=new Set();
    for(const item of data[list]){
      ids.add(item.id);
      if(!before.has(item.id))add({op:'add',list,item:clone(item)});
      else if(before.get(item.id)!==(item.done===true))add({op:'done',list,id:item.id,done:item.done===true});
    }
    for(const id of before.keys())if(!ids.has(id))add({op:'remove',list,id});
  }
  for(const key of VALUES)if((data[key]||'')!==shadow[key])add({op:'value',key,value:data[key]||''});
  return changes;
}

function replay(shared,changes){
  for(const change of changes){
    if(change.op==='value'){shared[change.key]=change.value;continue}
    const items=shared[change.list],index=items.findIndex(item=>item.id===(change.id||change.item.id));
    if(change.op==='add'&&index<0)items.push(clone(change.item));
    if(change.op==='remove'&&index>=0)items.splice(index,1);
    if(change.op==='done'&&index>=0)items[index].done=change.done;
  }
  return shared;
}

/* Shows the server's record with this device's unsent changes on top. */
function show(){
  Object.assign(data,replay({...blank(),...clone(view?.shared||{})},outbox));
  shadow=snapshot();
  saveOnDevice();
  document.body.classList.toggle('hub-display',!isMember());
  showNest();
  if(document.activeElement!==$('familyName'))$('familyName').value=data.name;
  const names=[...new Set([...(view?.people||[]),'Family'])],chosenName=$('eventSource').value;
  $('eventSource').innerHTML=names.map(name=>'<option>'+esc(name)+'</option>').join('');
  if(names.includes(chosenName))$('eventSource').value=chosenName;
  render();
}

const saveOnDevice=save;
save=()=>{
  const changes=collectChanges();
  shadow=snapshot();
  saveOnDevice();
  if(changes.length){outbox.push(...changes);keep();exchange()}
};

/* One exchange at a time, so an older answer can never replace a newer one. */
async function exchange(){
  if(working){again=true;return}
  working=true;
  try{
    do{
      again=false;
      const batch=outbox.slice(0,200);
      const answer=batch.length?await send(batch):await request('/api/state?rev='+(view?.rev??''));
      if(answer){view={rev:answer.rev,me:answer.me,people:answer.people,shared:answer.shared,calendar:answer.calendar,nest:answer.nest};keep();show()}
      if(offline){offline=false;calendarKey=''}
      await followCalendar().catch(calendarFailed);
    }while(again||outbox.length);
  }catch(error){
    if(error.status!==401)goOffline(error);
  }finally{working=false}
}

async function send(batch){
  const sent=new Set(batch.map(change=>change.changeId)),drop=()=>{outbox=outbox.filter(change=>!sent.has(change.changeId));keep()};
  try{
    const answer=await request('/api/changes',{changes:batch});
    drop();
    if(answer.refused.length)toast(answer.refused[0].message);
    return answer;
  }catch(error){
    /* The server will never accept this batch, so keeping it would block every later change. */
    if([400,413].includes(error.status)){drop();toast(error.message);show()}
    throw error;
  }
}

/* The lists are already up to date here, so only the calendar is reported. The next exchange tries it again. */
function calendarFailed(error){
  if(error.status===401)throw error;
  status('Google Calendar did not load','Family lists are still shared');
}

function goOffline(error){
  offline=true;
  const waiting=outbox.length;
  status(error.status?'Family server unavailable':'Offline',waiting?waiting+' change'+(waiting===1?'':'s')+' will send later':'Showing the last saved lists');
}

/* ---- Calendar ---- */

pages=async(path,params)=>{
  const id=decodeURIComponent(path.match(/^calendars\/(.+)\/events$/)[1]);
  const query=new URLSearchParams({calendar:id,from:params.timeMin,to:params.timeMax});
  return (await request('/api/events?'+query)).items;
};

const syncFromServer=sync;
sync=()=>{
  if(!calendarReady)return;
  const shown=live,run=syncFromServer();
  live=shown; /* Keep the last events on screen while new ones load, or if loading fails. */
  renderCalendar();
  return run;
};

updateSignIn=()=>{
  $('signIn').hidden=calendarReady||!view||!isMember();
  $('signIn').textContent=$('connect').textContent=view?.calendar?'Reconnect Google Calendar':'Connect Google Calendar';
};

async function followCalendar(){
  const calendar=view?.calendar,key=JSON.stringify([calendar,view?.me.role]);
  if(key===calendarKey)return;
  if(!calendar||calendar.needsReconnect){
    calendarKey=key;calendarReady=false;live=[];calList=[];chosen.clear();$('calendars').innerHTML='';
    status(calendar?'Google Calendar needs reconnecting':'Family lists are shared',calendar?'Use a signed-in phone':'Google Calendar is not connected yet');
  }else{
    const early=earlyCalendars;
    earlyCalendars=null;
    const {items}=await early||await request('/api/calendars');
    calendarKey=key;calendarReady=true;accessToken='server';expires=Infinity;
    calList=items;chosen=new Set(items.filter(item=>item.selected).map(item=>item.id));
    $('calendars').innerHTML=items.map(item=>'<label class="calcheck"><input type="checkbox" data-cal="'+esc(item.id)+'" '+(item.selected?'checked':'')+'> '+esc(item.summary)+'</label>').join('');
    sync();
  }
  updateSignIn();
  renderCalendar();
}

const connectCalendar=()=>location.assign('/auth/google?for=calendar');
$('signIn').onclick=connectCalendar;
$('connect').onclick=connectCalendar;
$('disconnect').onclick=()=>{
  if(confirm('Disconnect Google Calendar for the whole household?'))act('/api/calendars/disconnect',{},'Google Calendar disconnected');
};
document.addEventListener('change',event=>{
  if(event.target.dataset.cal)act('/api/calendars',{selected:[...chosen]});
});

/* ---- Devices ---- */

async function act(path,body,done){
  try{await request(path,body);if(done)toast(done);exchange();return true}catch(error){toast(error.message);return false}
}

const card=document.createElement('div');
card.className='card';
card.id='devicesCard';
card.innerHTML='<h2>Devices</h2><p class="muted" id="signedInAs"></p><div id="memberTools"><h3>Add a TV</h3><p class="muted">On the TV, open <b>'+esc(location.host)+'/tv</b>. Only enter a code you can see on your own TV.</p>'+
  '<form class="inline" id="pairForm"><input id="pairCode" required maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="TV code" aria-label="TV code"><button class="smallbtn">Add TV</button></form>'+
  '<h3>Signed in</h3><div id="devices"></div></div><button class="subtle" id="signOut" type="button">Sign out on this device</button>';
document.querySelector('#settingsScreen .settings-grid').append(card);

async function listDevices(){
  $('signedInAs').textContent=isMember()?'Signed in as '+(view?.me.email||'…'):'This TV shows the household’s lists and calendar.';
  $('memberTools').hidden=!isMember();
  if(!isMember())return;
  try{
    const {items}=await request('/api/devices');
    $('devices').innerHTML=items.map(device=>'<div class="device"><div><b>'+esc(device.role==='display'?'TV':device.name+' · '+device.label)+'</b><small>'+(device.current?'This device':'Last used '+esc(fmt(new Date(device.seen),{month:'short',day:'numeric'})))+'</small></div>'+(device.current?'':'<button class="smallbtn" type="button" data-device="'+esc(device.id)+'">Remove</button>')+'</div>').join('');
  }catch(error){$('devices').textContent=error.message}
}

$('pairForm').addEventListener('submit',async event=>{
  event.preventDefault();
  if(await act('/api/pair/approve',{code:$('pairCode').value},'TV added. It will open in a few seconds.')){$('pairCode').value='';setTimeout(listDevices,6000)}
});
document.addEventListener('click',async event=>{
  const button=event.target.closest('button');
  if(button?.dataset.tab==='settings')listDevices();
  if(button?.dataset.device&&confirm('Sign this device out?')&&await act('/api/devices/remove',{id:button.dataset.device},'Device removed'))listDevices();
});

/* ---- Smart home ---- */

const homeCard=document.createElement('div');
homeCard.className='card';
homeCard.id='homeCard';
homeCard.innerHTML='<h2>Smart home</h2><p class="muted" id="nestStatus"></p><div id="nestOff"><p class="muted">Connect a Nest thermostat with the project ID from Google’s <a href="https://console.nest.google.com/device-access" target="_blank" rel="noopener">Device Access Console</a>. <a href="https://github.com/navhutt/navhutt.github.io/blob/main/family-hub-server/NEST.md" target="_blank" rel="noopener">See the steps</a>.</p>'+
  '<form class="inline" id="nestForm"><input id="nestProject" required maxlength="60" autocomplete="off" spellcheck="false" placeholder="Project ID" aria-label="Device Access project ID"><button class="smallbtn">Connect Nest</button></form></div>'+
  '<div class="quick" id="nestOn"><a class="iconbtn smart-home-link" href="/smart-home">Open thermostat</a><button class="subtle" id="nestDisconnect" type="button">Disconnect Nest</button></div>';
document.querySelector('#settingsScreen .settings-grid').append(homeCard);
function showNest(){
  $('nestStatus').textContent=view?.nest?'Your Nest thermostat is connected.':'No Nest devices are connected.';
  $('nestOff').hidden=!!view?.nest;$('nestOn').hidden=!view?.nest;
}
$('nestForm').addEventListener('submit',event=>{
  event.preventDefault();
  const id=$('nestProject').value.trim().toLowerCase();
  if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))return toast('That does not look like a project ID');
  location.assign('/auth/google?for=nest&project='+id);
});
$('nestDisconnect').onclick=()=>{if(confirm('Disconnect Nest for the whole household?'))act('/api/home/disconnect',{},'Nest disconnected')};

/* The private thermostat page replaces the link to the public demo. */
applyHomeLink=()=>{$('smartHomeLink').href=$('artSmartHomeLink').href='/smart-home'};
applyHomeLink();
$('smartHomeUrl').closest('.field').hidden=true;
$('saveSmartHome').hidden=true;

/* Leaves theme and weather choices on the device, but none of the family's records. */
async function forgetHousehold(){
  try{localStorage.removeItem(STORE)}catch{}
  Object.assign(data,blank());
  saveOnDevice();
  /* Otherwise the saved page would open again instead of the server's sign-in page. */
  try{for(const name of await caches.keys())await (await caches.open(name)).delete('./index.html')}catch{}
  location.replace('/');
}
$('signOut').onclick=async()=>{
  if(outbox.length&&!confirm('Some changes have not been sent and will be lost. Sign out anyway?'))return;
  try{await request('/api/sign-out',{});forgetHousehold()}catch(error){if(error.status!==401)toast(error.message)}
};

/* ---- Start ---- */

const source='https://github.com/navhutt/navhutt.github.io/tree/main/family-hub';
$('themeCredit').href=source+'#visual-themes';
document.querySelector('.footer a[href="../"]').href='https://navhutt.github.io/';
connected=true;
live=[];
show();
status('Connecting to your family server');
updateSignIn();
/* Asks for the calendar list alongside the first exchange, instead of after it. */
if(view?.calendar&&!view.calendar.needsReconnect)earlyCalendars=request('/api/calendars').catch(()=>null);
const address=new URL(location.href);
if(address.searchParams.get('calendar')==='refused'){
  address.searchParams.delete('calendar');
  history.replaceState(null,'',address);
  toast('Google Calendar access was not allowed');
}
exchange();
setInterval(()=>{if(!document.hidden)exchange()},EVERY);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)exchange()});
addEventListener('online',exchange);
})();
