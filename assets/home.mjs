import { AGENTS } from '../agent-lab/data.mjs';
import { createLab } from '../agent-lab/engine.mjs';

const ASKS = ['Give me an operations briefing', 'Who approves a $30,000 invoice?', 'Read MSG-303'];
const $ = (id) => document.getElementById(id);

for (const agent of AGENTS) {
  const item = document.createElement('li');
  item.textContent = agent.short;
  item.dataset.agent = agent.id;
  $('who').append(item);
}

function show(question) {
  const { answer, trace } = createLab().ask(question);
  $('q').textContent = question;
  $('a').textContent = answer;
  $('t').textContent = trace.findLast((s) => s.kind === 'guard')?.text ?? trace[0].text;
  for (const item of $('who').children) item.classList.toggle('on', trace[0].agents.includes(item.dataset.agent));
}

for (const question of ASKS) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.className = 'chip';
  button.textContent = question;
  button.addEventListener('click', () => show(question));
  item.append(button);
  $('asks').append(item);
}
show(ASKS[1]);
