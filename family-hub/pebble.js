'use strict';
/* Pebble: a small visitor who turns up a few times a day. Original drawing and lines, no outside artwork.
   Five quick taps on the house logo call him at once. Runs after the main script in index.html and reads its state. */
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
let nextVisit=0,visibleSince=Date.now(),visitor=null,lastLine=-1,taps=[];
function plan(from,to){nextVisit=Date.now()+(from+Math.random()*(to-from))*MINUTE;try{localStorage.setItem(KEY,String(nextVisit))}catch{}}
function busy(){return document.hidden||privacy||!!visitor||!!document.querySelector('dialog[open]')||/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName||'')}
function pickLine(){let i;do i=Math.floor(Math.random()*LINES.length);while(i===lastLine);lastLine=i;return LINES[i]}
function visit(speaks){
  const stay=speaks?13:5;
  visitor=document.createElement('div');
  visitor.className=speaks?'pebble':'pebble shy';
  visitor.setAttribute('aria-hidden','true');
  visitor.style.setProperty('--stay',stay+'s');
  // The clock sits on the left of the art view, so he keeps to the right there.
  visitor.dataset.side=!ambientActive&&Math.random()<.5?'left':'right';
  visitor.innerHTML=ART;
  if(speaks){const say=document.createElement('p'),note=document.createElement('span');note.textContent='♪♫';say.append(note,pickLine());visitor.append(say)}
  document.body.append(visitor);
  setTimeout(()=>{visitor.remove();visitor=null},stay*1000);
}
function check(){
  if(Date.now()<nextVisit||Date.now()-visibleSince<SETTLE||busy())return;
  plan(120,360);
  visit(Math.random()<.7);
}
try{nextVisit=Number(localStorage.getItem(KEY))||0}catch{}
if(!nextVisit)plan(5,30);
setInterval(check,5000);
document.addEventListener('visibilitychange',()=>{visibleSince=Date.now()});
document.querySelector('.mark').addEventListener('click',()=>{
  const now=Date.now();
  taps=[...taps.filter(t=>now-t<3000),now];
  if(taps.length>=5&&!busy()){taps=[];visit(true)}
});
})();
