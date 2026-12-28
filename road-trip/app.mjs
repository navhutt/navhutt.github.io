import { demoPower, makeDemo, placeDemo } from './demo.mjs';
import { drawMap, drawProfile, LETTER } from './map.mjs';
import { STARTERS, fromStarter } from './starters.mjs';
import { applyTripChanges, fuelUse, KINDS, measure, miles, newTrips } from './trip.mjs';

const LIVE = document.documentElement.dataset.mode === 'live';
const MINUTE = 60_000;
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const count = value => Math.round(value).toLocaleString('en-US');
const plural = (value, word) => `${count(value)} ${word}${Math.round(value) === 1 ? '' : 's'}`;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
const clock = at => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const dayName = at => new Date(at).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const money = value => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const shortName = name => name.replace(/, [A-Z]{2}$/, '');
function ago(at) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(at)) / MINUTE));
  if (minutes < 2) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

/* ---- What this device remembers ---- */

const memory = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(`road-trip-${key}`)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`road-trip-${key}`, JSON.stringify(value)); } catch { /* The app works without it. */ }
  },
  clear() {
    for (const key of ['view', 'outbox', 'chosen', 'sharing']) try { localStorage.removeItem(`road-trip-${key}`); } catch { /* Same. */ }
  },
};

/** Photos wait here for a signal. They are too large for localStorage. */
const waiting = {
  open: () => new Promise((resolve, reject) => {
    const request = indexedDB.open('road-trip', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('photos', { keyPath: 'sent' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }),
  async run(mode, work) {
    const base = await waiting.open();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = base.transaction('photos', mode);
        const request = work(transaction.objectStore('photos'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
      });
    } finally { base.close(); }
  },
  all: () => waiting.run('readonly', store => store.getAll()).catch(() => []),
  add: photo => waiting.run('readwrite', store => store.put(photo)),
  drop: sent => waiting.run('readwrite', store => store.delete(sent)),
  clear: () => waiting.run('readwrite', store => store.clear()).catch(() => {}),
};

/* ---- The trips ---- */

let view = LIVE ? memory.get('view', null) : { me: { role: 'member', name: 'Sam' }, power: { name: 'Sample trailer' } };
let outbox = LIVE ? memory.get('outbox', []) : [];
let trips = LIVE ? newTrips() : makeDemo();
let unsent = [];
let chosen = memory.get('chosen', '');
let power = LIVE ? null : demoPower();
let powerError = '';
let weather = null;
let near = false;
let offline = false;
let busy = false;

const isMember = () => view?.me?.role === 'member';
const me = () => ({ role: view?.me?.role || 'member', name: view?.me?.name || '' });
const trip = () => trips.list.find(item => item.id === chosen) || trips.list.find(item => item.started && !item.ended) || trips.list[0];
const rolling = item => Boolean(item?.started && !item.ended);

/** The server's trips with this device's unsent changes on top. */
function rebuild() {
  if (!LIVE) return;
  trips = { ...newTrips(), list: structuredClone(view?.trips || []) };
  for (let i = 0; i < outbox.length; i += 200) applyTripChanges(trips, outbox.slice(i, i + 200), me());
  for (const photo of unsent) {
    const home = trips.list.find(item => item.id === photo.trip);
    if (home) home.log.push({ id: photo.sent, kind: 'photo', at: photo.at, by: me().name, shape: photo.shape, text: photo.text, src: `data:image/jpeg;base64,${photo.small}`, waiting: true });
  }
  for (const item of trips.list) item.log.sort((a, b) => a.at.localeCompare(b.at));
}

function change(...changes) {
  const batch = changes.map(item => ({ changeId: newId(), ...item }));
  if (LIVE) {
    // Try it here first, so a mistake is reported at once instead of after the next signal.
    const [refused] = applyTripChanges(structuredClone(trips), batch, me());
    if (refused) return toast(refused.message), false;
    outbox.push(...batch);
    memory.set('outbox', outbox);
    rebuild();
    exchange();
  } else {
    const [refused] = applyTripChanges(trips, batch, me());
    if (refused) return toast(refused.message), false;
  }
  render();
  return true;
}

async function request(path, body) {
  let response;
  try {
    response = await fetch(path, {
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(body?.full ? 120_000 : 25_000),
    });
  } catch { throw Error('No connection'); }
  if (response.status === 204) return null;
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  if (response.status === 401) {
    // Signed out, here or from another device. Nothing of the trip stays behind on this one.
    memory.clear();
    await waiting.clear();
    location.reload();
  }
  throw Object.assign(Error(answer.error || 'The server did not answer properly.'), { status: response.status, code: answer.code });
}

let again = false;
async function exchange() {
  if (!LIVE) return;
  if (busy) return void (again = true);
  busy = true;
  try {
    do {
      again = false;
      const batch = outbox.slice(0, 200);
      const drop = () => {
        const sent = new Set(batch.map(item => item.changeId));
        outbox = outbox.filter(item => !sent.has(item.changeId));
        memory.set('outbox', outbox);
      };
      let answer;
      try {
        answer = batch.length ? await request('/api/road-trip/changes', { changes: batch }) : await request(`/api/road-trip?rev=${view?.rev ?? ''}`);
        if (batch.length) drop();
      } catch (error) {
        // A batch the server will never take would block everything after it.
        if (batch.length && [400, 403, 413].includes(error.status)) drop();
        throw error;
      }
      if (answer?.refused?.length) toast(answer.refused[0].message);
      if (answer) {
        view = answer;
        memory.set('view', view);
      }
      offline = false;
      await sendPhotos();
    } while (again || outbox.length);
  } catch (error) {
    offline = !error.status;
    if (error.status) toast(error.message);
  } finally {
    busy = false;
    rebuild();
    render();
  }
}

async function sendPhotos() {
  for (const photo of await waiting.all()) {
    try {
      await request('/api/road-trip/photos/add', photo);
    } catch (error) {
      if (![400, 404, 409, 413].includes(error.status)) throw error;
      toast(error.message);
      // A full journal can be emptied, so that photo is kept for later.
      if (error.status === 409) continue;
    }
    await waiting.drop(photo.sent);
    again = true;
  }
  unsent = await waiting.all();
}

/* ---- Where the rig is ---- */

let watch = null;
let lock = null;
let lastPoint = null;
function locate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(Error('This device cannot say where it is.'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude }),
      error => reject(Error(error.code === 1 ? 'Location is switched off for this page. Allow it in your browser settings.' : 'This device could not find its location.')),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: MINUTE },
    );
  });
}
function takePoint({ lat, lon }, force) {
  const now = Date.now();
  if (!rolling(trip())) return;
  if (!force && lastPoint && (now - lastPoint.at < 3 * MINUTE || miles(lastPoint, { lat, lon }) < 2)) return;
  lastPoint = { lat, lon, at: now };
  change({ op: 'point', trip: trip().id, lat, lon, at: new Date(now).toISOString() });
}
async function keepAwake() {
  if (watch !== null && !document.hidden) lock = await navigator.wakeLock?.request('screen').catch(() => null);
}
function share(on) {
  memory.set('sharing', on);
  if (on && watch === null && navigator.geolocation) {
    watch = navigator.geolocation.watchPosition(({ coords }) => takePoint({ lat: coords.latitude, lon: coords.longitude }), error => {
      if (error.code !== 1) return;
      share(false);
      toast('Location is switched off for this page. Allow it in your browser settings.');
    }, { enableHighAccuracy: true, maximumAge: MINUTE });
    keepAwake();
  }
  if (!on && watch !== null) {
    navigator.geolocation.clearWatch(watch);
    watch = null;
    lock?.release();
    lock = null;
  }
  render();
}

/* ---- Outside answers ---- */

async function loadPower() {
  if (!LIVE || !view?.power) return;
  try {
    power = await request('/api/road-trip/power');
    powerError = '';
  } catch (error) { powerError = error.message; }
  render();
}

let weatherKey = '';
async function loadWeather() {
  const next = trip() && measure(trip()).ahead[0]?.stop;
  const key = next ? `${next.id} ${Math.floor(Date.now() / (30 * MINUTE))}` : '';
  if (key === weatherKey) return;
  weatherKey = key;
  weather = null;
  if (!next) return;
  try {
    const query = `latitude=${next.lat.toFixed(2)}&longitude=${next.lon.toFixed(2)}&current=temperature_2m&daily=temperature_2m_max,temperature_2m_min,wind_gusts_10m_max,precipitation_probability_max&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=1`;
    const answer = await (await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, { signal: AbortSignal.timeout(15_000) })).json();
    if (weatherKey === key) weather = { name: shortName(next.name), now: answer.current.temperature_2m, high: answer.daily.temperature_2m_max[0], low: answer.daily.temperature_2m_min[0], gusts: answer.daily.wind_gusts_10m_max[0], rain: answer.daily.precipitation_probability_max[0] };
    render();
  } catch { /* The page is complete without weather. */ }
}

/* ---- Drawing ---- */

const button = (label, act, kind = '', more = '') => `<button class="btn ${kind}" type="button" data-act="${act}" ${more}>${label}</button>`;
const fact = (label, value, note = '') => `<div><dt>${label}</dt><dd>${value}${note && `<small>${note}</small>`}</dd></div>`;
const photoSource = (entry, size) => entry.src || `/trip-photos/${entry.id}-${size}.jpg`;
/** The nearest stop's name, unless the entry was made far from all of them. */
function placeName(item, entry) {
  if (entry.lat === undefined) return '';
  const [best] = item.stops.map(stop => ({ stop, far: miles(stop, entry) })).sort((a, b) => a.far - b.far);
  return !best || best.far > 60 ? '' : (best.far > ARRIVED ? 'Near ' : '') + shortName(best.stop.name);
}
const ARRIVED = 12;

function drawSign(item, state) {
  const row = ({ stop, miles: far }) => `<li><span>${esc(shortName(stop.name))}</span><b>${count(far)}</b></li>`;
  if (!item.started) {
    const days = item.leave ? Math.round((new Date(`${item.leave}T00:00`) - new Date().setHours(0, 0, 0, 0)) / 86_400_000) : -1;
    const lead = days > 0 ? `${plural(days, 'day')} to go` : days === 0 ? 'Leaving today' : 'Ready when you are';
    const end = item.stops.at(-1);
    return `<div><p class="big" style="border:0;margin:0;padding:0">${lead}</p><p><span>${item.stops.length > 1 ? `${esc(shortName(item.stops[0].name))} to ${esc(shortName(end.name))}` : 'Add stops to see the route'}</span><span class="num">About ${count(state.total)} miles</span></p></div>`;
  }
  const end = state.ahead.at(-1);
  const shown = state.ahead.length > 3 ? [...state.ahead.slice(0, 2), end] : state.ahead;
  if (item.ended || !shown.length) {
    const days = Math.max(1, Math.ceil((Date.parse(item.ended || new Date()) - Date.parse(item.started)) / 86_400_000));
    return `<div><p class="big" style="border:0;margin:0;padding:0">${item.ended ? 'Trip finished' : 'You made it'}</p><p><span class="num">About ${count(state.done)} miles</span><span>${plural(days, 'day')}</span></p></div>`;
  }
  return `<div><ol aria-label="Miles to the next stops">${shown.map(row).join('')}</ol><p class="num"><span>${count(state.done)} of ${count(state.total)} miles</span><span>${Math.round((state.done / state.total) * 100)}% there</span></p></div>`;
}

function drawDrive(item, state) {
  const next = state.ahead[0]?.stop;
  const lastDogs = item.log.filter(entry => entry.kind === 'dogs').at(-1);
  const since = lastDogs?.at || (rolling(item) ? item.started : '');
  const thirsty = rolling(item) && item.dogs.length && Date.now() - Date.parse(since) > 180 * MINUTE;
  const pack = item.dogs.length ? item.dogs.join(' and ').replace(/ and (?=.* and )/g, ', ') : '';
  const parts = [];
  if (rolling(item) && weather?.gusts >= 35) parts.push(`<p class="caution">Gusts to ${count(weather.gusts)} mph today at ${esc(weather.name)}. Check it before you tow.</p>`);
  if (!item.started) parts.push(`<div class="stack edit">${button('Start the trip', 'start', 'main')}${LIVE ? button('Set the start to where I am', 'home') : ''}<p class="soft small">Starting turns on progress, the journal and arrival checks.</p></div>`);
  if (rolling(item)) {
    parts.push(`<div class="quick edit">
      ${next ? `<a class="btn main wide" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${next.lat},${next.lon}">Directions to ${esc(shortName(next.name))}</a>` : button('Finish the trip', 'finish', 'main wide')}
      ${button('Check in here', 'checkin')}${button('Add photos', 'photo')}${button('Log fuel', 'fuel')}${item.dogs.length ? button('Dogs are out', 'dogs') : button('Write a note', 'note')}</div>`);
    parts.push(`<dl class="facts">
      ${pack ? fact(`${esc(pack)} last out`, `<span${thirsty ? ' style="background:var(--yellow);color:#15201c;border-radius:6px;padding:.15em .35em 0"' : ''}>${esc(ago(since).replace(' ago', ''))}</span>`, thirsty ? 'Time for a dog stop' : lastDogs ? `At ${clock(since)}` : 'Since you set off') : ''}
      ${weather ? fact(`${esc(weather.name)} today`, `${count(weather.high)}°`, `Low ${count(weather.low)}°, gusts to ${count(weather.gusts)} mph, ${count(weather.rain)}% chance of rain`) : ''}
      ${power ? fact('Trailer battery', power.soc === null ? '–' : `${count(power.soc)}%`, flow(power)) : ''}
      ${state.seen ? fact('Last position', esc(ago(state.seen)), `At ${clock(state.seen)}`) : ''}</dl>`);
    if (LIVE) parts.push(`<div class="stack edit">${button(watch === null ? 'Follow this phone' : 'Stop following this phone', 'share', watch === null ? '' : 'main', `aria-pressed="${watch !== null}"`)}<p class="soft small">${watch === null ? 'Records the drive while this page stays open on the screen. Phones stop web pages once they lock or switch apps, so otherwise check in at stops.' : 'Following. Keep this page open and the phone plugged in.'}</p></div>`);
  }
  if (item.ended) parts.push(`<div class="edit">${button('Carry on with this trip', 'resume')}</div>`);
  parts.push('<p class="soft small">Miles are estimates between stops. Directions open Google Maps, which does not know the height, weight or propane of a trailer.</p>');
  return parts.join('');
}

function flow({ battery, solar }) {
  const parts = [];
  if (battery !== null) parts.push(battery > 15 ? `Charging at ${count(battery)} W` : battery < -15 ? `Using ${count(-battery)} W` : 'Resting');
  if (solar > 0) parts.push(`solar ${count(solar)} W`);
  return parts.join(', ');
}

function drawStops(item, state) {
  const rows = item.stops.map((stop, index) => {
    const been = index <= state.last;
    const leg = index ? `${count(state.marks[index] - state.marks[index - 1])} miles from ${esc(shortName(item.stops[index - 1].name))}` : 'Start';
    const when = stop.reached && item.started ? `Reached ${new Date(stop.reached).toLocaleDateString('en-US', { weekday: 'short' })} ${clock(stop.reached)}` : been && index ? 'Passed' : leg;
    return `<li class="${been && item.started ? 'been' : ''}"><span class="pic ${stop.kind}" aria-label="${KINDS[stop.kind]}">${LETTER[stop.kind]}</span><div><h3>${esc(stop.name)}</h3><small class="num">${when}, ${count(stop.ft)}&nbsp;ft</small></div><button class="edit" type="button" data-act="stop" data-id="${esc(stop.id)}" aria-label="Change ${esc(stop.name)}">Change</button></li>`;
  }).join('');
  return `<div class="row" style="justify-content:space-between"><h2>${plural(item.stops.length, 'stop')}, ${count(state.total)} miles</h2></div>
    <ol class="route">${rows}</ol><div class="row edit">${button('Add a stop', 'addstop', 'main')}${button('Trip details', 'details')}</div>`;
}

function drawJournal(item) {
  const add = `<div class="row edit">${button('Add photos', 'photo', 'main')}${button('Write a note', 'note')}</div>`;
  if (!item.log.length) return `<h2>Journal</h2><p>Photos, notes, fuel and dog stops collect here, day by day.</p>${add}`;
  const days = new Map();
  for (const entry of [...item.log].reverse()) {
    const day = dayName(entry.at);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(entry);
  }
  const what = entry => entry.kind === 'fuel'
    ? `<span class="num">Fuel, ${entry.gallons} gal${entry.price ? ` at ${money(entry.price)}` : ''}</span>`
    : entry.kind === 'dogs' ? `Dog stop${item.dogs.length ? ` for ${esc(item.dogs.join(', '))}` : ''}` : esc(entry.text);
  const blocks = [...days].map(([day, entries]) => {
    const shots = entries.filter(entry => entry.kind === 'photo');
    const rest = entries.filter(entry => entry.kind !== 'photo');
    return `<div><h3>${day}</h3><div class="stack">${shots.length ? `<div class="shots">${shots.map((entry, index) => {
      const words = [entry.text, placeName(item, entry), entry.waiting ? 'Waiting for signal' : ''].filter(Boolean).reduce((all, part) => all + (/[.!?]$/.test(all) ? ' ' : '. ') + part, '').slice(2);
      return `<button type="button" class="shot ${index === 0 && shots.length % 2 ? 'lead' : ''}" data-act="view" data-id="${esc(entry.id)}"><img loading="lazy" src="${esc(photoSource(entry, index === 0 && shots.length % 2 ? 'full' : 'small'))}" alt="${esc(entry.text || 'Trip photo')}">${words ? `<span>${esc(words)}</span>` : ''}</button>`;
    }).join('')}</div>` : ''}<ol>${rest.map(entry => `<li class="entry"><time>${clock(entry.at)}</time><div>${what(entry)}</div><button class="edit" type="button" data-act="unlog" data-id="${esc(entry.id)}" aria-label="Remove this entry">Remove</button></li>`).join('')}</ol></div></div>`;
  }).join('');
  return `<h2>Journal</h2>${add}<div class="tape">${blocks}</div>`;
}

function drawRig(item) {
  const use = fuelUse(item.log);
  const watts = value => (value === null ? '–' : `${count(value)} W`);
  let electric;
  if (view?.power && power) {
    const old = power.at && Date.now() - Date.parse(power.at) > 60 * MINUTE;
    electric = `${old ? `<p class="caution">These values are from ${esc(ago(power.at))}. The trailer may be offline.</p>` : ''}
      <div class="battery"><strong>${power.soc === null ? '–' : `${count(power.soc)}%`}</strong><div class="cell ${power.soc !== null && power.soc < 25 ? 'low' : ''}"><i style="width:${Math.max(2, Math.min(100, power.soc ?? 0))}%"></i></div></div>
      <p>${[flow({ ...power, solar: 0 }), power.volts === null ? '' : `${power.volts.toFixed(1)} V`].filter(Boolean).join(', ')}</p>
      <dl class="facts">${fact('Solar', watts(power.solar))}${fact('Being used', watts(power.loads))}${fact(power.generator > 0 ? 'Generator' : 'Shore power', watts(power.generator > 0 ? power.generator : power.shore))}</dl>
      <p class="soft small">${esc(power.name)}${power.at ? `, updated ${esc(ago(power.at))}` : ''}. Read-only.</p>
      ${LIVE ? `<div class="edit">${button('Disconnect Victron', 'unpower')}</div>` : ''}`;
  } else if (view?.power) electric = `<p>${esc(powerError || 'Asking Victron…')}</p>${powerError ? `<div class="row edit">${button('Try again', 'repower')}${button('Connect again', 'power')}</div>` : ''}`;
  else electric = `<p>See the battery, solar and loads of the trailer. It needs a Victron GX device that reports to the VRM portal.</p><div class="edit">${button('Connect Victron', 'power', 'main')}</div>`;
  return `<div class="stack"><h2>Trailer power</h2>${electric}</div>
    <div class="stack"><h2>Fuel</h2>${use.count ? `<dl class="facts">${fact('Towing', use.mpg ? `${use.mpg.toFixed(1)} mpg` : '–', use.mpg ? '' : 'Needs two fill-ups with odometer readings')}${fact('Spent', money(use.spent), `${use.gallons.toFixed(1)} gallons`)}</dl>` : '<p>Log each fill-up to see miles a gallon and what the trip costs.</p>'}<div class="edit">${button('Log fuel', 'fuel')}</div></div>
    <div class="stack"><h2>${esc(item.rig || 'Rig')}</h2><p class="soft">${item.dogs.length ? `On board: ${esc(item.dogs.join(', '))}` : 'No dogs listed yet.'}</p><div class="edit">${button('Trip details', 'details')}</div></div>`;
}

let drawn = {};
/** Leaves a panel alone when nothing in it changed, so scrolling and focus stay put. */
function put(id, html) {
  if (drawn[id] === html) return;
  drawn[id] = html;
  $(id).innerHTML = html;
}

function render() {
  const item = trip();
  document.body.classList.toggle('viewer', LIVE && Boolean(view) && !isMember());
  $('road').hidden = !item;
  document.querySelector('nav').hidden = !item;
  $('pick').hidden = !item;
  if (!item) {
    document.body.dataset.tab = 'drive';
    put('drive', LIVE && !view ? `<p>${offline ? 'No connection. Your trips will show once there is a signal.' : 'Loading your trips…'}</p>` : `<h2>Where to?</h2><div class="list">${STARTERS.map((starter, index) => `<button type="button" class="edit" data-act="starter" data-id="${index}">${esc(starter.name)}<small>${esc(starter.about)}</small></button>`).join('')}<button type="button" class="edit" data-act="starter" data-id="blank">Blank trip<small>Add your own stops</small></button></div><p class="soft small">Every stop can be changed afterwards.</p>`);
    $('status').textContent = '';
    return;
  }
  const state = measure(item);
  $('tripName').textContent = item.name;
  const held = outbox.length + unsent.length;
  $('status').textContent = LIVE ? (offline ? `Offline${held ? `, ${held} to send` : ''}` : rolling(item) && state.seen ? `Seen ${ago(state.seen)}` : '') : 'Demo with an invented trip';
  put('sign', drawSign(item, state));
  put('drive', drawDrive(item, state));
  put('stops', drawStops(item, state));
  put('journal', drawJournal(item));
  put('rig', drawRig(item));
  for (const tab of document.querySelectorAll('nav [data-tab]')) tab.toggleAttribute('aria-current', tab.dataset.tab === document.body.dataset.tab);
  $('zoom').hidden = !item.started || !state.spot;
  $('zoom').textContent = near ? 'Whole trip' : 'Zoom to the rig';
  $('climb').hidden = item.stops.length < 2;
  $('drag').hidden = LIVE;
  if (!LIVE) $('drag').value = Math.round((state.done / (state.total || 1)) * 1000);
  $('climbNote').textContent = LIVE ? 'Heights are those of the stops. The road between them is drawn straight.' : 'Drag the truck to drive the demo route.';
  drawMap($('map'), item, state, near && item.started);
  drawProfile($('profile'), item, state);
  loadWeather();
}

/* ---- Sheets ---- */

function sheet(title, body, submit) {
  const box = $('sheet');
  box.innerHTML = `<div class="sheetTop"><h2 id="sheetTitle">${esc(title)}</h2><button type="button" data-act="close">Close</button></div>${body}`;
  const form = box.querySelector('form');
  if (form && submit) form.onsubmit = async event => {
    event.preventDefault();
    const send = form.querySelector('[type=submit]');
    send.disabled = true;
    try {
      if ((await submit(Object.fromEntries(new FormData(form)), event.submitter)) !== false) box.close();
    } catch (error) { toast(error.message); } finally { send.disabled = false; }
  };
  if (!box.open) box.showModal();
  return box;
}
const field = (label, name, more = '') => `<label>${label}<input name="${name}" autocomplete="off" ${more}></label>`;
const submit = label => `<button class="btn main" type="submit">${label}</button>`;
/** Asks before anything that cannot be undone. */
const sure = (title, words, label, work) => sheet(title, `<form><p>${esc(words)}</p><button class="btn warn" type="submit">${label}</button></form>`, work);
const save = (item, changes) => change({ op: 'save', trip: { ...item, ...changes } });
const logEntry = entry => change({ op: 'log', trip: trip().id, entry: { id: newId(), at: new Date().toISOString(), ...entry } });
/** An entry is worth keeping without its place, so this never waits long or fails. */
async function here() {
  if (!LIVE) return measure(trip()).spot || {};
  return Promise.race([locate().catch(() => ({})), new Promise(resolve => setTimeout(resolve, 6000, {}))]);
}

async function findPlaces(words) {
  // The service knows towns, and does not understand "Pueblo, CO".
  const [name, region = ''] = words.split(',').map(part => part.trim());
  let answer;
  try {
    answer = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=20&countryCode=US&name=${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(15_000) })).json();
  } catch { throw Error('Place search needs a connection.'); }
  const found = (answer.results || []).map(item => ({ name: `${item.name}, ${STATE_CODES[item.admin1] || item.admin1 || 'US'}`, county: item.admin2 || '', lat: item.latitude, lon: item.longitude, ft: Math.round((item.elevation || 0) * 3.28084) }));
  const exact = region && found.filter(item => item.name.toLowerCase().endsWith(`, ${(STATE_CODES[region] || region).toLowerCase()}`));
  return (exact?.length ? exact : found).slice(0, 6);
}
const STATE_CODES = Object.fromEntries('Alabama AL,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,Florida FL,Georgia GA,Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY'.split(',').map(pair => [pair.slice(0, -3), pair.slice(-2)]));

const kindOptions = kind => Object.entries(KINDS).map(([key, label]) => `<option value="${key}" ${key === kind ? 'selected' : ''}>${label}</option>`).join('');
const orderOptions = (stops, chosenIndex) => ['At the start', ...stops.map(stop => `After ${shortName(stop.name)}`)].map((label, index) => `<option value="${index}" ${index === chosenIndex ? 'selected' : ''}>${esc(label)}</option>`).join('');

/** Puts a new stop where it adds the fewest miles. */
function bestSlot(stops, spot) {
  if (stops.length < 2) return stops.length;
  const costs = stops.slice(1).map((stop, index) => miles(stops[index], spot) + miles(spot, stop) - miles(stops[index], stop));
  return costs.indexOf(Math.min(...costs)) + 1;
}

function addStop() {
  const item = trip();
  const place = spot => sheet('Add a stop', `<form>${field('Name', 'name', `required maxlength="80" value="${esc(spot.name)}"`)}
    <div class="pair"><label>Kind<select name="kind">${kindOptions('stop')}</select></label><label>Where in the route<select name="slot">${orderOptions(item.stops, bestSlot(item.stops, spot))}</select></label></div>${submit('Add stop')}</form>`, data => {
    const stops = [...trip().stops];
    stops.splice(Number(data.slot), 0, { id: newId(), name: data.name, kind: data.kind, lat: spot.lat, lon: spot.lon, ft: spot.ft });
    return save(trip(), { stops });
  });
  const box = sheet('Add a stop', `<form>${field('Town or city', 'words', 'required minlength="2" enterkeyhint="search" placeholder="Pueblo, CO"')}${submit('Search')}</form><div class="list" id="found"></div>${LIVE ? `<p style="margin-top:1rem">${button('Use where I am now', 'none', '', 'id="useHere"')}</p>` : ''}`, async ({ words }) => {
    const found = await findPlaces(words);
    $('found').innerHTML = found.length ? found.map((spot, index) => `<button type="button" data-spot="${index}">${esc(spot.name)}<small>${esc(spot.county)}</small></button>`).join('') : '<p>No town by that name. Try the nearest larger one.</p>';
    $('found').onclick = event => {
      const pickOne = event.target.closest('[data-spot]');
      if (pickOne) place(found[Number(pickOne.dataset.spot)]);
    };
    return false;
  });
  const useHere = box.querySelector('#useHere');
  if (useHere) useHere.onclick = async () => {
    useHere.disabled = true;
    try { place({ name: 'Here', ft: 0, ...(await locate()) }); } catch (error) { toast(error.message); useHere.disabled = false; }
  };
}

function changeStop(stopId) {
  const item = trip();
  const index = item.stops.findIndex(stop => stop.id === stopId);
  const stop = item.stops[index];
  const others = item.stops.filter(other => other !== stop);
  const box = sheet(stop.name, `<form>${field('Name', 'name', `required maxlength="80" value="${esc(stop.name)}"`)}
    <div class="pair"><label>Kind<select name="kind">${kindOptions(stop.kind)}</select></label><label>Where in the route<select name="slot">${orderOptions(others, index)}</select></label></div>
    ${submit('Save')}</form><div class="row" style="margin-top:.8rem">${LIVE && index === 0 && !item.started ? button('Start from where I am', 'none', '', 'data-do="here"') : ''}${item.started ? button(stop.reached ? 'Not there yet' : 'Mark as reached', 'none', '', 'data-do="reach"') : ''}${button('Remove stop', 'none', 'warn', 'data-do="remove"')}</div>`, data => {
    const stops = trip().stops.filter(other => other.id !== stopId);
    stops.splice(Number(data.slot), 0, { ...stop, name: data.name, kind: data.kind });
    return save(trip(), { stops });
  });
  box.querySelector('.row').onclick = async event => {
    const act = event.target.dataset.do;
    if (!act) return;
    if (act === 'remove') save(trip(), { stops: others });
    if (act === 'reach') change({ op: 'reach', trip: item.id, stop: stopId, at: stop.reached ? '' : new Date().toISOString() });
    if (act === 'here') {
      try {
        const spot = await locate();
        save(trip(), { stops: trip().stops.map(other => (other.id === stopId ? { ...other, ...spot, name: 'Home' } : other)) });
      } catch (error) { return toast(error.message); }
    }
    box.close();
  };
}

function details() {
  const item = trip();
  const box = sheet('Trip details', `<form>${field('Trip name', 'name', `required maxlength="60" value="${esc(item.name)}"`)}${field('Truck and trailer', 'rig', `maxlength="80" value="${esc(item.rig)}" placeholder="F-250 and travel trailer"`)}
    ${field('Dogs, separated by commas', 'dogs', `maxlength="250" value="${esc(item.dogs.join(', '))}"`)}${field('Leaving on', 'leave', `type="date" value="${esc(item.leave)}"`)}${submit('Save')}</form>
    <div class="row" style="margin-top:.8rem">${rolling(item) ? button('Finish the trip', 'finish') : ''}${button('Delete trip', 'delete', 'warn')}</div>`, data => save(trip(), { name: data.name, rig: data.rig, leave: data.leave, dogs: data.dogs.split(',').map(name => name.trim()).filter(Boolean) }));
  return box;
}

function connectPower() {
  const send = async (token, site) => {
    const answer = await request('/api/road-trip/power/connect', { token, site });
    if (answer.choose) {
      const box = sheet('Which installation?', `<div class="list">${answer.choose.map(item => `<button type="button" data-site="${item.id}">${esc(item.name)}</button>`).join('')}</div>`);
      box.querySelector('.list').onclick = event => {
        const wanted = event.target.dataset.site;
        if (wanted) send(token, Number(wanted)).then(() => box.close()).catch(error => toast(error.message));
      };
      return false;
    }
    toast(`Connected to ${answer.name}`);
    power = null;
    await exchange();
    loadPower();
    return true;
  };
  sheet('Connect Victron', `<form><p>In the VRM portal, open Preferences, Integrations, Access tokens, and make a token named Road Trip. Paste it here. The server keeps it encrypted and only ever reads with it.</p>
    <label>Access token<input name="token" type="password" required autocomplete="off" spellcheck="false"></label>${submit('Connect')}</form>`, data => send(data.token));
}

/* ---- Photos ---- */

function openPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const picture = new Image();
    reader.onerror = picture.onerror = () => reject(Error(`This device could not open ${file.name}`));
    picture.onload = () => resolve(picture);
    reader.onload = () => (picture.src = reader.result);
    reader.readAsDataURL(file);
  });
}
/** Redraws the photo smaller. That also leaves its hidden details, such as the exact place, behind. */
function shrink(picture, longest, quality) {
  const scale = Math.min(1, longest / Math.max(picture.naturalWidth, picture.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(picture.naturalWidth * scale);
  canvas.height = Math.round(picture.naturalHeight * scale);
  canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality).split(',')[1];
}
$('photoInput').onchange = async () => {
  const files = [...$('photoInput').files];
  $('photoInput').value = '';
  if (!files.length) return;
  const item = trip();
  const spot = await here();
  const added = [];
  for (const file of files) {
    try {
      const picture = await openPhoto(file);
      const taken = file.lastModified && file.lastModified <= Date.now() ? file.lastModified : Date.now();
      // Only a photo taken just now was taken where the phone is.
      const place = Date.now() - taken < 20 * MINUTE && spot.lat !== undefined ? { lat: spot.lat, lon: spot.lon } : {};
      const photo = { sent: newId(), trip: item.id, at: new Date(taken).toISOString(), text: '', shape: picture.naturalWidth / picture.naturalHeight, ...place, small: shrink(picture, 640, 0.74), full: shrink(picture, 1800, 0.82) };
      if (LIVE) await waiting.add(photo);
      else item.log.push({ id: photo.sent, kind: 'photo', at: photo.at, by: 'Sam', shape: photo.shape, text: '', ...place, src: `data:image/jpeg;base64,${photo.full}` });
      added.push(photo);
    } catch (error) { toast(error.message); }
  }
  if (!added.length) return;
  item.log.sort((a, b) => a.at.localeCompare(b.at));
  unsent = LIVE ? await waiting.all() : [];
  rebuild();
  openTab('journal');
  if (!LIVE) return toast(`${plural(added.length, 'photo')} added. The demo forgets them when you leave.`);
  // Held back until the caption is written or skipped, so the photo is sent once, complete.
  const box = sheet(added.length > 1 ? `Caption for ${added.length} photos` : 'Add a caption', `<form>${field('Caption, if you like', 'text', 'maxlength="200"')}${submit('Add to the journal')}</form>`, async ({ text }) => {
    if (text.trim()) for (const photo of added) await waiting.add({ ...photo, text: text.trim() });
  });
  box.addEventListener('close', exchange, { once: true });
};

/* ---- Buttons ---- */

const now = () => new Date().toISOString();
const acts = {
  close: () => $('sheet').close(),
  start() {
    change({ op: 'start', trip: trip().id, at: now() }, ...(trip().stops[0] ? [{ op: 'reach', trip: trip().id, stop: trip().stops[0].id, at: now() }] : []));
    toast('Safe travels');
  },
  async home(target) {
    target.disabled = true;
    try {
      const spot = await locate();
      const [first, ...rest] = trip().stops;
      save(trip(), { stops: [{ ...(first || { id: newId(), ft: 0 }), ...spot, name: 'Home', kind: 'start' }, ...rest] });
      toast('The route now starts here');
    } catch (error) { toast(error.message); }
    target.disabled = false;
  },
  resume: () => change({ op: 'start', trip: trip().id, at: trip().started }),
  finish: () => sure('Finish the trip?', 'Progress stops here. The journal stays, and you can carry on later.', 'Finish the trip', () => { share(false); return change({ op: 'finish', trip: trip().id, at: now() }); }),
  delete: () => sure(`Delete ${trip().name}?`, 'Its stops, journal and photos are deleted for everyone.', 'Delete trip', () => change({ op: 'delete', trip: trip().id })),
  async checkin(target) {
    target.disabled = true;
    try {
      if (LIVE) takePoint(await locate(), true);
      else logEntry({ kind: 'note', text: 'Checked in', ...measure(trip()).spot });
      toast('Checked in');
    } catch (error) { toast(error.message); }
    target.disabled = false;
  },
  share: () => share(watch === null),
  photo: () => $('photoInput').click(),
  async dogs() {
    logEntry({ kind: 'dogs', ...(await here()) });
    toast('Dog stop logged');
  },
  fuel: () => sheet('Log fuel', `<form><div class="pair">${field('Gallons', 'gallons', 'type="number" inputmode="decimal" step="any" min="0.1" max="200" required')}${field('Price a gallon', 'price', 'type="number" inputmode="decimal" step="any" min="0" max="30"')}</div>${field('Odometer', 'odometer', 'type="number" inputmode="numeric" step="1" min="0" max="2000000"')}<p class="soft small">Fill to the top each time, and miles a gallon come out right.</p>${submit('Save')}</form>`, async data => logEntry({ kind: 'fuel', gallons: Number(data.gallons), price: Number(data.price || 0), odometer: Number(data.odometer || 0), ...(await here()) })),
  note: () => sheet('Write a note', `<form><label>Note<textarea name="text" rows="4" required maxlength="500"></textarea></label>${submit('Save')}</form>`, async data => logEntry({ kind: 'note', text: data.text, ...(await here()) })),
  unlog: target => sure('Remove this entry?', 'It is removed for everyone.', 'Remove', () => change({ op: 'unlog', trip: trip().id, entry: target.dataset.id })),
  view(target) {
    const entry = trip().log.find(item => item.id === target.dataset.id);
    const box = sheet(entry.text || 'Photo', `<div class="body"><img src="${esc(photoSource(entry, 'full'))}" alt="${esc(entry.text || 'Trip photo')}"><p class="soft">${esc([placeName(trip(), entry), dayName(entry.at), clock(entry.at)].filter(Boolean).join(', '))}</p><div class="edit">${button('Remove photo', 'none', 'warn', 'id="dropPhoto"')}</div></div>`);
    box.querySelector('#dropPhoto').onclick = () => sure('Remove this photo?', 'It is removed for everyone.', 'Remove photo', async () => {
      if (entry.waiting) {
        await waiting.drop(entry.id);
        unsent = await waiting.all();
        rebuild();
      } else if (LIVE) {
        await request('/api/road-trip/photos/remove', { trip: trip().id, id: entry.id });
        await exchange();
      } else trip().log = trip().log.filter(item => item !== entry);
      render();
    });
  },
  stop: target => changeStop(target.dataset.id),
  addstop: addStop,
  details,
  power: connectPower,
  repower: loadPower,
  unpower: () => sure('Disconnect Victron?', 'The server deletes its copy of the access token. You can also revoke it in VRM.', 'Disconnect', async () => {
    await request('/api/road-trip/power/disconnect', {});
    power = null;
    await exchange();
  }),
  choose(target) {
    chosen = target.dataset.id;
    memory.set('chosen', chosen);
    near = false;
    $('sheet').close();
    render();
  },
  starter(target) {
    const starter = STARTERS[Number(target.dataset.id)] || { name: 'New trip', stops: [] };
    const fresh = { ...fromStarter(starter, newId()), ...(trip() ? { rig: trip().rig, dogs: trip().dogs } : {}) };
    chosen = fresh.id;
    memory.set('chosen', chosen);
    $('sheet').close();
    if (change({ op: 'save', trip: fresh })) details();
  },
};
$('pick').onclick = () => sheet('Trips', `<div class="list">${trips.list.map(item => `<button type="button" data-act="choose" data-id="${esc(item.id)}">${esc(item.name)}<small>${item.ended ? 'Finished' : item.started ? 'On the road' : 'Planned'}, about ${count(measure(item).total)} miles</small></button>`).join('')}</div>
  <div class="edit" style="margin-top:1.2rem"><h3>Plan another</h3><div class="list">${STARTERS.map((starter, index) => `<button type="button" data-act="starter" data-id="${index}">${esc(starter.name)}<small>${esc(starter.about)}</small></button>`).join('')}<button type="button" data-act="starter" data-id="blank">Blank trip</button></div></div>${LIVE ? '<p style="margin-top:1rem"><a href="/">Open Family Hub</a></p>' : ''}`);
document.addEventListener('click', event => {
  const target = event.target.closest('[data-act]');
  if (target && Object.hasOwn(acts, target.dataset.act)) acts[target.dataset.act](target);
});
function openTab(name) {
  document.body.dataset.tab = name;
  render();
  if (innerWidth < 900) scrollTo(0, 0);
}
document.querySelector('nav').onclick = event => {
  const tab = event.target.closest('[data-tab]');
  if (tab) openTab(tab.dataset.tab);
};
$('zoom').onclick = () => { near = !near; render(); };
$('drag').oninput = () => { placeDemo(trip(), $('drag').value / 1000); render(); };

let toastTimer;
function toast(words) {
  $('toast').textContent = words;
  $('toast').classList.add('on');
  // A dialog covers everything outside it, so the message moves in with it.
  ($('sheet').open ? $('sheet') : document.body).append($('toast'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 4000);
}
$('sheet').addEventListener('close', () => document.body.append($('toast')));

/* ---- Setting off ---- */

new ResizeObserver(render).observe($('road'));
setInterval(render, MINUTE);
if (LIVE) {
  waiting.all().then(list => { unsent = list; rebuild(); render(); exchange().then(loadPower); });
  setInterval(() => document.hidden || exchange(), 20_000);
  setInterval(() => document.hidden || loadPower(), MINUTE);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { exchange(); loadPower(); keepAwake(); } });
  addEventListener('online', exchange);
  if (memory.get('sharing', false)) share(true);
}
rebuild();
render();
navigator.serviceWorker?.register(LIVE ? '/road-trip/sw.js' : './sw.js', LIVE ? { scope: '/road-trip' } : {}).catch(() => {});
