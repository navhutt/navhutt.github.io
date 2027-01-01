'use strict';
/* Connects the Family Hub page to the private household server.
   Runs after the main script in family-hub/index.html and replaces a few of its functions:
   save, pages, sync, dueHtml, renderVerse and updateSignIn. The page itself keeps working as a public demo without this file. */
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
  const lists=Object.fromEntries(LISTS.map(list=>[list,new Map(data[list].map(item=>[item.id,{done:item.done===true,due:item.due||''}]))]));
  return {...lists,...Object.fromEntries(VALUES.map(key=>[key,data[key]||'']))};
}

function collectChanges(){
  const changes=[],add=change=>changes.push({changeId:uid(),...change});
  for(const list of LISTS){
    const earlier=shadow[list],ids=new Set();
    for(const item of data[list]){
      ids.add(item.id);
      const before=earlier.get(item.id);
      if(!before){add({op:'add',list,item:clone(item)});continue}
      if(before.done!==(item.done===true))add({op:'done',list,id:item.id,done:item.done===true});
      if(before.due!==(item.due||''))add({op:'due',list,id:item.id,due:item.due||''});
    }
    for(const id of earlier.keys())if(!ids.has(id))add({op:'remove',list,id});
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
    if(change.op==='due'&&index>=0)items[index].due=change.due;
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
  showBills();
  showQuote();
  showPhotos();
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
      if(answer){view={rev:answer.rev,me:answer.me,people:answer.people,shared:answer.shared,calendar:answer.calendar,nest:answer.nest,bills:answer.bills,quote:answer.quote,photos:answer.photos};keep();show()}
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

/* ---- Bill emails ---- */

const billCard=document.createElement('div');
billCard.className='card';
billCard.id='billCard';
billCard.innerHTML='<h2>Bills and packages from email</h2><p class="muted" id="billStatus"></p><p class="muted dim">Family Hub looks in one Gmail account for bills and adds each one to the to-do list. When the email gives a due date, it also shows on the calendar. Packages with a tracking number are added too, and ticked off when the delivery email arrives. It can only read email, never send, change or pay anything.</p>'+
  '<div class="quick"><button class="primary" type="button" id="billConnect"></button><button class="smallbtn" type="button" id="billCheck">Check now</button><button class="subtle" type="button" id="billDisconnect">Disconnect</button></div>';
document.querySelector('#settingsScreen .settings-grid').append(billCard);
function showBills(){
  const bills=view?.bills,ready=bills&&!bills.needsReconnect;
  $('billStatus').textContent=!bills?'No email account is connected.':ready?'Looking for bills and packages in '+bills.email+'.':bills.email+' needs to be connected again.';
  $('billConnect').textContent=bills?'Reconnect Gmail':'Connect Gmail';
  $('billConnect').hidden=!!ready;$('billCheck').hidden=!ready;$('billDisconnect').hidden=!bills;
}
const billNews=added=>added?added+(added===1?' item':' items')+' added to the to-do list':'No new bills or packages found';
$('billConnect').onclick=()=>location.assign('/auth/google?for=bills');
$('billCheck').onclick=async()=>{
  $('billCheck').disabled=true;
  try{toast(billNews((await request('/api/bills/check',{})).added))}catch(error){toast(error.message)}
  $('billCheck').disabled=false;
  exchange();
};
$('billDisconnect').onclick=()=>{if(confirm('Stop reading bills and packages from this account? Items already on the list stay.'))act('/api/bills/disconnect',{},'Email disconnected')};

/* A package is expected, not overdue. A shared TV gets no link, because it would leave the hub. */
const billDue=dueHtml;
dueHtml=task=>{
  const parcel=task.package;
  if(!parcel)return billDue(task);
  const today=dateKey(new Date()),day=task.due?fmt(fromKey(task.due),{month:'short',day:'numeric'}):'';
  const state=parcel.status==='delivered'?'Delivered '+day:task.done?'':parcel.kind==='label'?'Label bought':
    task.due===today?(parcel.status==='out'?'Out for delivery today':'Arriving today'):!task.due?'On its way':task.due<today?'Was expected '+day:'Arriving '+day;
  const track=isMember()&&/^https:\/\//.test(parcel.url)?'<a href="'+esc(parcel.url)+'" target="_blank" rel="noopener noreferrer" aria-label="Track '+esc(task.text)+'">'+(parcel.kind==='label'?'Receipt':'Track')+'</a>':'';
  return state||track?'<small class="due'+(!task.done&&task.due===today?' now':'')+'">'+esc(state)+(state&&track?' · ':'')+track+'</small>':'';
};

/* ---- Main quote ---- */

/* The family's own quote takes the verse's place everywhere, also on a device that hides Scripture. */
const showVerse=renderVerse;
renderVerse=now=>{
  const quote=view?.quote;
  $('dashboardVerse').setAttribute('aria-label',quote?'Family quote':'Daily Scripture');
  document.body.classList.toggle('own-quote',!!quote);
  document.body.classList.toggle('long-quote',(quote?.text.length||0)>130);
  if(!quote)return showVerse(now);
  $('dashboardVerse').hidden=$('ambientVerse').hidden=false;
  $('verseLabel').textContent='Our quote';
  $('verseText').textContent=$('ambientVerseText').textContent=quote.text;
  $('verseRef').textContent=$('ambientVerseRef').textContent=quote.author;
};

const quoteCard=document.createElement('div');
quoteCard.className='card';
quoteCard.id='quoteCard';
quoteCard.innerHTML='<h2>Main quote</h2><p class="muted">Shown on every phone and TV in place of the Bible verse.</p><form id="quoteForm"><div class="field"><label for="quoteText">Quote</label><textarea id="quoteText" rows="4" maxlength="280" required></textarea></div><div class="field"><label for="quoteAuthor">Who said it (optional)</label><input id="quoteAuthor" maxlength="80" autocomplete="off"></div><div class="quick"><button class="primary">Show this quote</button><button class="subtle" type="button" id="quoteClear">Back to Bible verses</button></div></form><p class="muted dim" id="quoteMail"></p>';
document.querySelector('#settingsScreen .settings-grid').append(quoteCard);
let quoteShown;
function showQuote(){
  const quote=view?.quote,bills=view?.bills,key=JSON.stringify(quote||null);
  /* Only a real change refills the form, so syncing never wipes what someone is typing. */
  if(key!==quoteShown){quoteShown=key;$('quoteText').value=quote?.text||'';$('quoteAuthor').value=quote?.author||''}
  $('quoteClear').hidden=!quote;
  const ready=bills&&!bills.needsReconnect;
  $('quoteMail').innerHTML=ready?'Or email <a href="mailto:'+esc(bills.email)+'?subject=Family%20quote">'+esc(bills.email)+'</a> with the subject <b>Family quote</b>. Put the quote in the message, and the name on the last line after a dash. Send <b>off</b> to bring the verses back. Send it from the address you sign in with.':'To change it by email too, connect Gmail under “Bills and packages from email”.';
  renderVerse(new Date());
}
$('quoteForm').addEventListener('submit',event=>{
  event.preventDefault();
  act('/api/quote',{text:$('quoteText').value,author:$('quoteAuthor').value},'Quote updated');
});
$('quoteClear').onclick=()=>act('/api/quote',{text:''},'Bible verses are back');

/* ---- Our photos ---- */

const PHOTO_MINUTES=15,photoUrl=(photo,size)=>'/photos/'+photo.id+'-'+size+'.jpg';
themeNames.photos='Our photos';
themeNotes.photos='Your own pictures, a new one every '+PHOTO_MINUTES+' minutes';
sceneCredits.photos='Our photos';
renderGallery();
/* On a wide screen Art view shows an upright photo whole, beside the clock, over a blurred copy of itself. */
const frame=document.createElement('div');
frame.className='photo-frame';
document.querySelector('.ambient-scene').after(frame);

const photoCard=document.createElement('div');
photoCard.className='card';
photoCard.id='photoCard';
photoCard.innerHTML='<h2>Our photos</h2><p class="muted">Pictures for the “Our photos” look. Only people and TVs signed in to your household can see them. Location and camera details are removed.</p><div class="photo-grid" id="photoGrid"></div><label class="smallbtn photo-add">Add photos<input id="photoInput" type="file" accept="image/*" multiple></label><p class="muted dim" id="photoStatus" role="status"></p>';
document.querySelector('#settingsScreen .settings-grid').append(photoCard);

let shownPhotos=null,photoSeen='';
function showPhotos(){
  const photos=view?.photos||[],key=photos.map(photo=>photo.id).join();
  if(key!==shownPhotos){
    shownPhotos=key;
    $('photoGrid').innerHTML=photos.map(photo=>'<div><img loading="lazy" alt="Household photo" src="'+photoUrl(photo,'small')+'"><button type="button" class="remove" data-photo="'+esc(photo.id)+'" aria-label="Remove photo">×</button></div>').join('');
    const cover=document.querySelector('[data-look="photos"]');
    cover.style.backgroundImage=photos.length?'url("'+photoUrl(photos[0],'small')+'")':'';
  }
  turnPhoto();
}
/* Every device picks by the clock, so they all show the same photo. The next one is loaded before it is shown. */
function turnPhoto(){
  const photos=view?.photos||[],root=document.documentElement;
  if(root.dataset.theme!=='photos')return;
  const photo=photos[Math.floor(Date.now()/(PHOTO_MINUTES*60000))%photos.length];
  if((photo?.id||'')===photoSeen)return;
  photoSeen=photo?.id||'';
  if(!photo){root.style.removeProperty('--photo');delete root.dataset.photo;return}
  const picture=new Image(),url=photoUrl(photo,'full');
  picture.onload=()=>{
    if(photoSeen!==photo.id)return;
    root.style.setProperty('--photo','url("'+url+'")');
    root.style.setProperty('--photo-small','url("'+photoUrl(photo,'small')+'")');
    root.style.setProperty('--photo-shape',photo.shape);
    root.dataset.photo=photo.shape<1?'tall':'wide';
  };
  picture.onerror=()=>{if(photoSeen===photo.id)photoSeen=''};
  picture.src=url;
}
new MutationObserver(turnPhoto).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
setInterval(turnPhoto,20000);

/* Redraws the photo at screen size. That also leaves its hidden details, such as the place, behind. */
function openPhoto(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader(),picture=new Image(),fail=()=>reject(Error('This device could not open '+file.name));
    reader.onerror=picture.onerror=fail;
    picture.onload=()=>resolve(picture);
    reader.onload=()=>{picture.src=reader.result};
    reader.readAsDataURL(file);
  });
}
function drawPhoto(picture,longest,quality){
  const scale=Math.min(1,longest/Math.max(picture.naturalWidth,picture.naturalHeight)),canvas=document.createElement('canvas');
  canvas.width=Math.round(picture.naturalWidth*scale);canvas.height=Math.round(picture.naturalHeight*scale);
  canvas.getContext('2d').drawImage(picture,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/jpeg',quality).split(',')[1];
}
$('photoInput').onchange=async()=>{
  const chosenFiles=[...$('photoInput').files],problems=[];
  let added=0;
  $('photoInput').disabled=true;
  for(const [i,file] of chosenFiles.entries()){
    $('photoStatus').textContent='Adding photo '+(i+1)+' of '+chosenFiles.length+'…';
    try{
      const picture=await openPhoto(file);
      let full=drawPhoto(picture,2200,.82);
      if(full.length>3200000)full=drawPhoto(picture,1600,.75);
      await request('/api/photos/add',{full,small:drawPhoto(picture,480,.72),shape:picture.naturalWidth/picture.naturalHeight});
      added++;
    }catch(error){problems.push(error.message)}
  }
  $('photoInput').value='';$('photoInput').disabled=false;
  $('photoStatus').textContent=[added?added+(added===1?' photo':' photos')+' added. Choose “Our photos” under Choose a look.':'',...new Set(problems)].filter(Boolean).join(' ');
  exchange();
};
$('photoGrid').onclick=event=>{
  const id=event.target.closest('[data-photo]')?.dataset.photo;
  if(id&&confirm('Remove this photo for the whole household?'))act('/api/photos/remove',{id},'Photo removed');
};
/* The page chose its look before it knew about this one. */
if((new URLSearchParams(location.search).get('theme')||data.theme)==='photos')setTheme('photos',false);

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
if(address.searchParams.has('bills')){
  const added=Number(address.searchParams.get('bills'))||0;
  address.searchParams.delete('bills');
  history.replaceState(null,'',address);
  toast('Email connected. '+billNews(added));
}
exchange();
setInterval(()=>{if(!document.hidden)exchange()},EVERY);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)exchange()});
addEventListener('online',exchange);
})();
