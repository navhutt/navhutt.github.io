'use strict';
/* The moving parts of the illustrated skies. Runs after the main script, and draws only what the current theme shows. */
(()=>{
const CELLS=Array.from({length:13},(_,i)=>i),
  top=t=>[(1-t)**3*8+3*(1-t)**2*t*38+3*(1-t)*t*t*202+t**3*232,(1-t)**3*84+3*(1-t)**2*t*-4+3*(1-t)*t*t*-4+t**3*84],
  low=t=>[(1-t)**3*8+3*(1-t)**2*t*46+3*(1-t)*t*t*194+t**3*232,(1-t)**3*84+3*(1-t)**2*t*36+3*(1-t)*t*t*36+t**3*84],
  at=p=>p.map(v=>v.toFixed(1)).join(' ');
/* A paramotor seen from the front: wing, lines, then the pilot in front of a caged propeller. */
function glider(colors,stay=''){
  const wing=CELLS.map(i=>{const a=i/13,b=(i+1)/13;return '<path d="M'+at(top(a))+'L'+at(top(b))+'L'+at(low(b))+'L'+at(low(a))+'Z" fill="'+colors[Math.min(i,12-i)%colors.length]+'"/>'}).join('');
  const lines=[.06,.16,.27,.38].map(t=>'M'+at(low(t))+'L112 196M'+at(low(1-t))+'L128 196').join('');
  return '<div class="glider '+stay+'"><svg viewBox="0 0 240 262"><path d="'+lines+'" stroke="#2a2140" stroke-width=".8" opacity=".65" fill="none"/><g stroke="#2a2140" stroke-opacity=".28" stroke-width=".8">'+wing+'</g><path d="M8 84C38-4 202-4 232 84" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="2.4"/>'+
    '<circle cx="120" cy="212" r="28" fill="#ffe9cf" fill-opacity=".16" stroke="#2a2140" stroke-width="2.6"/><g class="prop"><circle cx="120" cy="212" r="26" fill="none"/><path d="M120 187V237" stroke="#2a2140" stroke-width="4" stroke-linecap="round" opacity=".55"/></g>'+
    '<path d="M112 196 108 212M128 196l4 16" stroke="#2a2140" stroke-width="2"/><path d="M109 206q11-7 22 0l2 21q-13 6-26 0Z" fill="#263a63"/><path d="M110 225q-3 12-2 22M130 225q3 12 2 22" stroke="#1d2140" stroke-width="6.5" stroke-linecap="round" fill="none"/><path d="M110 209 104 197M130 209l6-12" stroke="#263a63" stroke-width="5" stroke-linecap="round"/><circle cx="120" cy="197" r="8" fill="#ff7a45"/><path d="M113.500 198h13" stroke="#1d2140" stroke-width="4" stroke-linecap="round"/></svg></div>';
}
const SCENES={
  flight:()=>glider(['#ff6b3d','#ff6b3d','#fff4e2','#ffb03a','#12a5a0'])+glider(['#5b5fd6','#8f8bf0','#fff4e2'],'back'),
  aurora:()=>'<div class="curtain" style="--left:2vw;--time:17s;--delay:-6s"></div><div class="curtain" style="--left:34vw;--time:23s;--delay:-15s"></div><div class="curtain" style="--left:62vw;--time:19s;--delay:-2s"></div><div class="shooting"></div>',
};
const layers=['dashboardEffects','artEffects'].map(id=>{const layer=document.createElement('div');layer.className='scene-life';layer.setAttribute('aria-hidden','true');document.getElementById(id).before(layer);return layer});
function draw(){
  const scene=SCENES[document.documentElement.dataset.theme];
  layers.forEach((layer,art)=>{
    layer.innerHTML=scene?scene():'';
    layer.querySelectorAll('.glider').forEach((node,i)=>{
      const place=art?[['20vmin','9%','-6vh','95s','-34s'],['8vmin','30%','-4vh','150s','-96s']][i]:[['9.5vmin','1.2%','1vh','80s','-30s'],['max(38px,5vmin)','11%','-2vh','130s','-84s']][i];
      ['--w','--top','--climb','--time','--delay'].forEach((key,n)=>node.style.setProperty(key,place[n]));
    });
  });
}
new MutationObserver(draw).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
setTimeout(draw,60);
})();
