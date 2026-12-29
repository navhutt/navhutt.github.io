'use strict';
/* Small visitors who turn up now and then. Original drawings and lines, no outside artwork.
   Five quick taps on the house logo call the next one at once. Opening the page with ?dangler=off stops the dangling one
   on that device, and ?dangler=on brings him back. Runs after the main script in index.html and reads its state. */
(()=>{
const KEY='jnai-family-hub-pebble',MINUTE=60000,SETTLE=20000;
const LINES=[
  'I love my wife. Is fact.',
  'Wife awesome. Awesome awesome awesome.',
  'Question: who is best human? Answer: wife.',
  'I check math again. Wife still best.',
  'Wife smile. Whole room get warm. Good good good.',
  'Many stars. I look at all. Wife is favorite.',
  'You are tired, question? Sit. Husband do dishes.',
  'Wife make home happy. Is best engineering.',
  'I am rock. Still, heart go soft for wife.',
  'You drink water today, question? Wife is important.',
  'Husband very lucky. Husband know this.',
  'Hug wife now. Is urgent science.'
];
const ART=`<svg viewBox="0 0 200 160" aria-hidden="true">
<g fill="none" stroke-linecap="round" stroke-linejoin="round">
<g stroke="#3b2a20" stroke-width="19"><path d="M62 92 28 74 18 136"/><path d="M78 104 58 112 52 150"/><path d="M122 104 142 112 148 150"/><path d="M100 106V150"/></g>
<g stroke="#8d6a4e" stroke-width="13"><path d="M62 92 28 74 18 136"/><path d="M78 104 58 112 52 150"/><path d="M122 104 142 112 148 150"/><path d="M100 106V150"/></g>
<g stroke="#3b2a20" stroke-width="8"><path d="M18 138 8 152M18 138v16M18 138l10 14M52 148l-8 10M52 148l8 10M148 148l-8 10M148 148l8 10M100 148l-8 10M100 148l8 10"/></g>
<g class="wave"><path d="M138 90 172 72 178 30" stroke="#3b2a20" stroke-width="19"/><path d="M138 90 172 72 178 30" stroke="#8d6a4e" stroke-width="13"/><path d="M178 28 166 10M178 28l2-22M178 28l14-15" stroke="#3b2a20" stroke-width="13"/><path d="M178 28 166 10M178 28l2-22M178 28l14-15" stroke="#a9825f" stroke-width="7"/></g>
</g>
<path d="M56 84 66 50 98 34 132 48 146 82 126 112 78 114Z" fill="#a07a59" stroke="#3b2a20" stroke-width="5" stroke-linejoin="round"/>
<path d="M66 50 98 34 132 48 104 64Z" fill="#cba27a"/><path d="M104 64 132 48 146 82 118 88Z" fill="#8d6a4e"/><path d="M56 84 66 50 104 64 84 90Z" fill="#b58d68"/><path d="M84 90 118 88 126 112 78 114Z" fill="#7a5a42"/>
<path d="M76 68l9 4M112 54l8-4M126 74l7 4M70 80l6 2M94 100l9 1" stroke="#5c4231" stroke-width="3" stroke-linecap="round"/>
</svg>`;
const CHARLIE_LINES=[
  'Charlie here. Walked all the way from Wyoming.',
  'Big sky. Big heart. Big Charlie.',
  'Hrmph. That means I love you.',
  'Nice herd you have here.',
  'I brought snacks. It is grass.',
  'Storm coming? Face it together. Bison rule.',
  'No rush. Best things move slow.',
  'I do not fit through the door. I came anyway.',
  // True ones, from terrybisonranch.com, cheyenne.org, nps.gov and doi.gov.
  'My ranch sits right on the Wyoming and Colorado line. I snack in both states.',
  'My ranch gave wagon tours in 1993. We charged the wagons. Now there is a train.',
  'Ride the train at my ranch and you can feed us by hand. I recommend this.',
  'More than two thousand bison at my ranch. I know all the good ones.',
  'I can run 35 miles an hour. I choose not to.',
  'Big bull bison: two thousand pounds, six feet tall. All of it charm.',
  'Bison babies are orange. People call them red dogs. Do not tell Barry.',
  'I am the national mammal since 2016. No autographs before breakfast.',
  'Biggest land mammal in North America. Also the most huggable. Do not test this.',
  'If my tail goes straight up, give me room. That is not a wave.'
];
const CHARLIE=`<svg viewBox="0 0 270 190" aria-hidden="true"><g stroke="#2a1a12" stroke-width="4" stroke-linejoin="round" stroke-linecap="round">
<path class="tail" d="M246 78q17 8 13 38" fill="none" stroke-width="7"/><path d="M259 112l-5 17 11-3Z" fill="#2a1a12"/>
<g fill="#4a3022"><path class="leg b" d="M204 118l4 60h17l5-64Z"/><path class="leg a" d="M108 126l2 52h17l5-54Z"/></g>
<path d="M66 84C76 34 116 8 150 28c20 12 34 26 58 28 28 3 42 20 40 46-2 26-22 36-52 34-40-2-70 8-98-4Z" fill="#7a4e32"/>
<g fill="#5e3d29"><path class="leg a" d="M186 122l5 56h18l6-62Z"/><path class="leg b" d="M84 126l3 52h18l6-54Z"/></g>
<path d="M60 88C66 38 106 6 144 26c14 8 10 34 2 54-8 22-10 46-30 58-14 8-30 4-44-6Z" fill="#54331f"/>
<path d="M26 92C24 62 52 44 78 56c22 10 28 36 20 58-6 18-18 30-32 36l-8 22-9-19C34 146 27 122 26 92Z" fill="#3d2517"/>
<path d="M36 70C18 66 12 50 18 38c4 12 14 16 28 18Z" fill="#f0e2c4"/><path d="M80 62c18-2 24-16 20-30-6 10-14 14-28 16Z" fill="#f0e2c4"/>
<path d="M30 58q8-16 26-14 18-4 28 14-10-4-14 2-6-6-13 0-8-6-13 0-6-5-14-2Z" fill="#6b4429"/>
<ellipse cx="52" cy="122" rx="20" ry="15" fill="#6d4b38"/></g>
<g fill="#1a0f0a"><ellipse cx="44" cy="121" rx="3.500" ry="4.500"/><ellipse cx="60" cy="121" rx="3.500" ry="4.500"/><circle cx="41" cy="88" r="5"/><circle cx="68" cy="88" r="5"/></g><g fill="#fff"><circle cx="42.500" cy="86" r="1.800"/><circle cx="69.500" cy="86" r="1.800"/></g>
<path d="M44 130q8 6 16 0" fill="none" stroke="#1a0f0a" stroke-width="2.500" stroke-linecap="round"/><path d="M118 44q10 6 8 18M134 40q8 8 4 22M108 66q8 6 6 16" fill="none" stroke="#7a4e32" stroke-width="3.500" stroke-linecap="round"/></svg>`;
const BARRY_LINES=[
  'Barry here. Ball?',
  'Throw it. Throw it. Throw it. Please.',
  'I am a very serious guard dog. Look, a ball!',
  'I brought it back. You may throw it again.',
  'You said walk. I heard ball.',
  'Meeting over. Time for ball.',
  'I checked the calendar. It says play with Barry.',
  'Drop it? No. Throw it? Yes.'
];
const BARRY_STICK_LINES=[
  'Best stick in the whole world. Found it myself.',
  'This is my stick. We can share. You throw.',
  'It is not a branch. It is a stick with ambition.',
  'Barry report: one stick, zero worries.'
];
const BALL='<circle cx="0" cy="0" r="12" fill="#cfe34a" stroke="#4d5a12" stroke-width="3"/><path d="M-9-7q9 7 0 15M9-7q-9 7 0 15" fill="none" stroke="#fff" stroke-width="2.500"/>';
const STICK='<path d="M-32 4 30-4M6-1l9-12" fill="none" stroke="#3b2413" stroke-width="11" stroke-linecap="round"/><path d="M-32 4 30-4M6-1l9-12" fill="none" stroke="#94683f" stroke-width="6" stroke-linecap="round"/>';
const barryArt=toy=>`<svg viewBox="0 0 250 180" aria-hidden="true"><g stroke="#20160f" stroke-width="4" stroke-linejoin="round" stroke-linecap="round">
<path class="tail" d="M208 88c20-2 36-16 36-42 8 30 0 62-34 66Z" fill="#33271f"/>
<g fill="#a8713c"><path class="leg b" d="M196 104c12 10 14 26 6 38l4 28h-16l-6-30-8-26Z"/><path class="leg a" d="M112 116l-2 54H94l4-56Z"/></g>
<path d="M88 72c30-10 76-10 108-2 22 6 28 26 20 46-6 12-26 12-44 8-22 6-46 12-66 8-22-6-30-42-18-60Z" fill="#cf9350"/>
<path d="M98 68c30-8 70-8 98 2 18 6 24 20 20 34-20-8-34 4-56 2-26-2-50-8-62-38Z" fill="#33271f"/>
<g fill="#cf9350"><path class="leg a" d="M182 104c18 4 22 22 10 38l2 28h-17l-5-32-8-20Z"/><path class="leg b" d="M94 112l-6 58H72l6-62Z"/></g>
<g class="head"><path d="M70 62c18-10 40-2 42 16 0 22-12 40-28 44-14-4-24-22-26-40Z" fill="#cf9350"/><path d="M92 58c14 4 22 12 20 26-2 10-8 18-14 24 0-18-2-34-14-44Z" fill="#33271f"/>
<path d="M80 40 92 4c12 10 18 28 14 46Z" fill="#33271f"/><path d="M56 38 58 2c14 8 22 22 22 40Z" fill="#33271f"/><path d="M63 32 63 15c7 6 10 14 11 23Z" fill="#d99a82" stroke="none"/>
<path d="M50 46c10-14 46-16 56 4 6 16-4 34-22 36-12 6-26 8-40 6-12-2-22-6-24-14 0-8 8-12 20-14 2-8 4-12 10-18Z" fill="#cf9350"/>
<path d="M20 78c0-8 8-12 20-14 10 0 20 4 24 12-6 10-10 14-20 16-12-2-22-6-24-14Z" fill="#33271f"/>
<path class="tongue" d="M44 90q0 18 10 18 10-2 6-20Z" fill="#f07f8f" stroke-width="3"/>
<path d="M26 82q18 10 40 2" fill="none"/><g class="held" transform="translate(38 92)">${toy}</g></g></g>
<g class="head"><ellipse cx="21" cy="71" rx="7" ry="5.500" fill="#0e0906"/><circle cx="60" cy="56" r="5.500" fill="#0e0906"/><circle cx="58" cy="54" r="2" fill="#fff"/><path d="M54 45q6-4 11-1" fill="none" stroke="#33271f" stroke-width="4" stroke-linecap="round"/></g></svg>`;
const DANGLER=`<svg viewBox="0 0 120 110" aria-hidden="true"><g class="legs" fill="none" stroke="#3a2f55" stroke-width="4.500" stroke-linecap="round" stroke-linejoin="round"><path d="M42 50 22 34 12 48M40 58 16 54 6 70M42 66 20 72 14 90M48 72 34 86 34 102M78 50 98 34 108 48M80 58 104 54 114 70M78 66 100 72 106 90M72 72 86 86 86 102"/></g>
<circle cx="60" cy="58" r="26" fill="#5a4a86"/><path d="M38 44q4-8 10-10M44 80q-5-3-8-9M80 76q-4 5-9 7" stroke="#8c7cc0" stroke-width="3" stroke-linecap="round" fill="none"/>
<g fill="#fff" stroke="#3a2f55" stroke-width="2"><circle cx="49" cy="52" r="13"/><circle cx="73" cy="52" r="13"/></g><g class="pupils" fill="#17122a"><circle cx="51" cy="56" r="6"/><circle cx="71" cy="56" r="6"/></g>
<path d="M50 71q10 9 20 0" stroke="#17122a" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M60 84l-11-6v12Zl11-6v12Z" fill="#ff7a90"/></svg>`;
const HERO=`<svg viewBox="0 0 220 190" aria-hidden="true"><g stroke="#33213a" stroke-width="3.500" stroke-linejoin="round" stroke-linecap="round">
<path class="cape" d="M136 78c26 4 52 26 78 22-14 22-34 44-72 44Z" fill="#e0425e"/>
<path d="M118 132l-6 44h16l8-36 10 36h16l-8-48Z" fill="#33467c"/><path d="M106 178h22M142 178h22" stroke-width="9"/>
<path d="M108 86q20-12 40 0l6 48q-26 10-50 0Z" fill="#2fa58f"/><path d="M128 96l4 8 9 1-7 6 2 9-8-5-8 5 2-9-7-6 9-1Z" fill="#ffd45c" stroke-width="2"/>
<path class="hair" d="M146 34c24-2 34 14 30 36-10-4-18-12-26-20Z" fill="#6a3f28"/><circle cx="126" cy="50" r="27" fill="#f3c6a0"/><path d="M99 46c0-26 24-34 42-26 14 6 18 22 12 38-6-10-14-16-22-18-10 6-20 8-32 6Z" fill="#6a3f28"/>
<path d="M98 48h22v9q-10 7-20 0ZM124 48h22v9q-10 7-20 0Z" fill="#1d1a2c"/><path d="M108 66q9 8 19 1" fill="none"/>
<path d="M142 94q-14 26-46 18" fill="none" stroke-width="15"/><path d="M142 94q-14 26-46 18" fill="none" stroke="#f3c6a0" stroke-width="9"/>
<path d="M44 100h54v14H44Z" fill="#8b93a7"/><path d="M34 96h12v22H34Z" fill="#ffb03a"/><path d="M70 114v14h14v-14" fill="#5d6478"/></g></svg>`;
const FLAME=`<svg viewBox="0 0 200 90" aria-hidden="true" preserveAspectRatio="none"><path d="M200 45C160 20 120 30 92 8 88 24 60 14 34 4c8 16-12 22-34 20 14 10 14 22 2 34 22-4 38 2 34 24 24-8 40-12 56-2 30-18 70-12 108-35Z" fill="#ff6a2b"/><path d="M200 45C160 32 126 40 98 26c0 10-24 8-48 4 6 10-6 14-20 16 14 4 20 10 14 22 20-8 40-4 54-6 30-8 66-6 102-17Z" fill="#ffc23d"/><path d="M200 45c-40-6-66-2-92-6 0 6-16 8-28 8 12 2 20 6 26 8 26-6 60-4 94-10Z" fill="#fff4c4"/></svg>`;
let nextVisit=0,visibleSince=Date.now(),visitor=null,lastLine=-1,taps=[],turn=0,lastTouch=0;
function plan(from,to){nextVisit=Date.now()+(from+Math.random()*(to-from))*MINUTE;try{localStorage.setItem(KEY,String(nextVisit))}catch{}}
function busy(){return document.hidden||privacy||!!visitor||!!document.querySelector('dialog[open]')||/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName||'')}
function pickLine(){let i;do i=Math.floor(Math.random()*LINES.length);while(i===lastLine);lastLine=i;return LINES[i]}
function appear(className,seconds,html,line){
  visitor=document.createElement('div');
  visitor.className=className;
  visitor.setAttribute('aria-hidden','true');
  visitor.style.setProperty('--stay',seconds+'s');
  visitor.innerHTML=html;
  if(line){const say=document.createElement('p');say.append(...line);visitor.append(say)}
  document.body.append(visitor);
  const mine=visitor;
  mine.leave=setTimeout(()=>dismiss(mine),seconds*1000);
}
function dismiss(who){clearTimeout(who.leave);who.remove();if(visitor===who)visitor=null}
function visit(speaks){
  const note=document.createElement('span');note.textContent='♪♫';
  appear(speaks?'pebble':'pebble shy',speaks?13:5,ART,speaks&&[note,pickLine()]);
  // The clock sits on the left of the art view, so he keeps to the right there.
  visitor.dataset.side=!ambientActive&&Math.random()<.5?'left':'right';
}
function charlie(){appear('charlie',17,CHARLIE,[CHARLIE_LINES[Math.floor(Math.random()*CHARLIE_LINES.length)]])}
/* The family's German shepherd. His toy flies in, he runs after it, shows it off and carries it home. */
function barry(){
  const stick=Math.random()<.4,toy=stick?STICK:BALL,lines=stick?BARRY_STICK_LINES:BARRY_LINES;
  appear('barry',15,'<svg class="toy" viewBox="-40 -20 80 40" aria-hidden="true"><g class="spin">'+toy+'</g></svg><div class="dog">'+barryArt(toy)+'</div>',[lines[Math.floor(Math.random()*lines.length)]]);
}
/* The dangling visitor is a rare joke: about every week or two, by day, and never while someone is busy with the app. */
const DANGLER_KEY='jnai-family-hub-dangler',DAYS=DAY;
function planDangler(from,to){keepDangler(String(Date.now()+(from+Math.random()*(to-from))*DAYS))}
function keepDangler(value){try{localStorage.setItem(DANGLER_KEY,value)}catch{}}
function danglerDue(){
  let when=null;try{when=localStorage.getItem(DANGLER_KEY)}catch{return false}
  if(when==='off')return false;
  if(!when){planDangler(3,7);return false}
  const hour=new Date().getHours();
  return Date.now()>=Number(when)&&hour>=10&&hour<20&&Date.now()-lastTouch>MINUTE&&tab!=='family'&&!calm();
}
const calm=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function dangle(){appear('dangler',11,'<div class="drop"><i></i>'+DANGLER+'</div>');visitor.ready=Date.now()+1200}
/* Someone starts using the app while he hangs there: help arrives. Their tap still does what it was meant to do. */
function rescue(){
  const who=visitor;
  if(!who?.classList.contains('dangler')||who.classList.contains('caught')||Date.now()<who.ready)return;
  clearTimeout(who.leave);
  who.classList.add('caught');
  who.insertAdjacentHTML('beforeend','<div class="hero-help"><div class="flame">'+FLAME+'</div>'+HERO+'</div>');
  who.leave=setTimeout(()=>dismiss(who),4600);
}
for(const kind of ['pointerdown','keydown'])document.addEventListener(kind,()=>{lastTouch=Date.now();rescue()},{passive:true,capture:true});
function check(){
  if(Date.now()-visibleSince<SETTLE||busy())return;
  if(danglerDue()){planDangler(7,14);return dangle()}
  if(Date.now()<nextVisit)return;
  plan(120,360);
  const pick=Math.random();
  pick<.4?barry():pick<.65?charlie():visit(Math.random()<.7);
}
const choice=new URLSearchParams(location.search).get('dangler');
if(choice==='off')keepDangler('off');
if(choice==='on')planDangler(3,7);
try{nextVisit=Number(localStorage.getItem(KEY))||0}catch{}
if(!nextVisit)plan(5,30);
setInterval(check,5000);
document.addEventListener('visibilitychange',()=>{visibleSince=Date.now()});
document.querySelector('.mark').addEventListener('click',()=>{
  const now=Date.now();
  taps=[...taps.filter(t=>now-t<3000),now];
  if(taps.length>=5&&!busy()){taps=[];[barry,()=>visit(true),charlie,dangle][turn++%4]()}
});
})();
