import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { STARTERS, fromStarter } from '../../road-trip/starters.mjs';
import { makeDemo } from '../../road-trip/demo.mjs';
import { applyTripChanges, fuelUse, measure, newTrips } from '../../road-trip/trip.mjs';
import { readDiagnostics } from '../victron.mjs';
import { Client, startHub } from './helpers.mjs';

const actor = { role: 'member', name: 'Alex' };
let made = 0;
const change = item => ({ changeId: `c${(made += 1)}`, ...item });
const iso = at => new Date(at).toISOString();
const colorado = () => fromStarter(STARTERS[0], 'co');
const picture = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 1, 2, 9, 9, 0xff, 0xd9]).toString('base64');

const record = (path, rawValue, more = {}) => ({ dbusServiceType: 'system', dbusPath: path, rawValue, timestamp: 1_798_000_000, Device: 'System overview', ...more });
const diagnostics = [
  record('/Dc/Battery/Soc', '76'),
  record('/Dc/Battery/Voltage', 13.2),
  record('/Dc/Battery/Power', '-140'),
  record('/Dc/Pv/Power', '320'),
  record('/Ac/Consumption/L1/Power', '200'),
  record('/Ac/Consumption/L2/Power', '60'),
  record('/Ac/Grid/L1/Power', null),
];
function pretendVictron({ sites = [{ idSite: 7, name: 'Trailer' }], records = diagnostics, status = 200 } = {}) {
  const calls = [];
  const request = async (url, options) => {
    const path = new URL(url).pathname.replace('/v2/', '');
    calls.push(path);
    assert.equal(options.headers['X-Authorization'], 'Token secret-token-secret-token');
    assert.equal(options.method, undefined, 'it only reads');
    if (status !== 200) return Response.json({}, { status });
    if (path === 'users/me') return Response.json({ success: true, user: { id: 5 } });
    if (path === 'users/5/installations') return Response.json({ records: sites });
    return Response.json({ success: true, records });
  };
  return { calls, request };
}

async function withHub(options, work) {
  const hub = await startHub(options);
  try {
    const alex = new Client(hub);
    await alex.signIn();
    await work(hub, alex);
  } finally { await hub.stop(); }
}
async function pairTv(hub, member) {
  const tv = new Client(hub);
  const { body } = await tv.post('/api/pair/start');
  await member.post('/api/pair/approve', { code: body.code });
  await tv.post('/api/pair/poll');
  return tv;
}

test('progress follows positions, and arriving ticks off a stop', () => {
  const trips = newTrips();
  const start = Date.parse('2027-01-10T14:00:00Z');
  const run = (...items) => assert.deepEqual(applyTripChanges(trips, items.map(change), actor), []);
  run({ op: 'save', trip: colorado() }, { op: 'point', trip: 'co', lat: 32.367, lon: -86.3, at: iso(start) });
  assert.equal(trips.list[0].track.length, 0, 'nothing is recorded before the trip starts');
  run({ op: 'start', trip: 'co', at: iso(start) }, { op: 'point', trip: 'co', lat: 35.15, lon: -90.05, at: iso(start + 7e6) });
  const [trip] = trips.list;
  assert.ok(trip.stops[3].reached, 'Memphis');
  let state = measure(trip);
  assert.ok(state.total > 1350 && state.total < 1550, `about 1,450 road miles, not ${state.total}`);
  assert.equal(state.ahead[0].stop.id, 'little-rock');
  run({ op: 'point', trip: 'co', lat: 35.35, lon: -99.6, at: iso(start + 9e6) });
  state = measure(trip);
  assert.equal(state.ahead.at(-1).stop.id, 'colorado-springs');
  assert.ok(state.done > state.marks[6] && state.done < state.marks[7], 'between Oklahoma City and Amarillo');
  // An older position that arrives late must not move the rig back.
  run({ op: 'point', trip: 'co', lat: 34.258, lon: -88.703, at: iso(start + 5e6) });
  assert.equal(measure(trip).done, state.done);
});

test('editing a route keeps arrivals, repeats do nothing, and bad changes are refused', () => {
  const trips = newTrips();
  const add = change({ op: 'save', trip: colorado() });
  applyTripChanges(trips, [add, add, change({ op: 'start', trip: 'co', at: iso(0) }), change({ op: 'reach', trip: 'co', stop: 'tupelo', at: iso(1e6) })], actor);
  applyTripChanges(trips, [change({ op: 'save', trip: { ...colorado(), name: 'Rockies', dogs: ['Rex'] } })], actor);
  assert.equal(trips.list.length, 1);
  assert.equal(trips.list[0].name, 'Rockies');
  assert.equal(trips.list[0].started, iso(0));
  assert.equal(trips.list[0].stops[2].reached, iso(1e6));
  const bad = [
    { op: 'save', trip: { ...colorado(), stops: [{ id: 'x', name: 'X', kind: 'stop', lat: 200, lon: 0 }] } },
    { op: 'save', trip: { ...colorado(), leave: 'soon' } },
    { op: 'log', trip: 'co', entry: { id: 'p', kind: 'photo', at: iso(0) } },
    { op: 'log', trip: 'co', entry: { id: 'f', kind: 'fuel', at: iso(0), gallons: -4 } },
    { op: 'constructor', trip: 'co' },
  ];
  assert.equal(applyTripChanges(trips, bad.map(change), actor).length, bad.length);
});

test('miles a gallon leaves out the first tank', () => {
  const fill = (gallons, odometer) => ({ kind: 'fuel', gallons, price: 4, odometer });
  assert.equal(fuelUse([fill(30, 1000), fill(20, 1220), fill(10, 1330)]).mpg, 11);
  assert.equal(fuelUse([fill(30, 1000)]).mpg, 0);
});

test('the demo starts partway through its trip', () => {
  const state = measure(makeDemo().list[0]);
  assert.ok(state.done > 0.5 * state.total && state.done < state.total);
});

test('members share trips, a TV follows along, and strangers see nothing', () => withHub({}, async (hub, alex) => {
  assert.equal((await new Client(hub).get('/api/road-trip')).status, 401);
  const stranger = await new Client(hub).fetch('/road-trip');
  assert.equal(stranger.status, 401);
  assert.match(await stranger.text(), /\/auth\/google\?for=trip/);
  const back = new Client(hub);
  assert.equal((await back.signIn(undefined, '/auth/google?for=trip')).headers.get('location'), '/road-trip');

  const page = await alex.fetch('/road-trip');
  const html = await page.text();
  assert.match(html, /data-mode="live"/);
  assert.doesNotMatch(html, /="\.\//);
  assert.match(page.headers.get('permissions-policy'), /geolocation=\(self\)/);
  assert.match((await alex.fetch('/')).headers.get('permissions-policy'), /geolocation=\(\)/);
  for (const [, address] of html.matchAll(/(?:src|href)="(\/road-trip\/[^"]+)"/g)) assert.equal((await alex.fetch(address)).status, 200, address);
  const worker = await alex.fetch('/road-trip/sw.js');
  assert.equal(worker.headers.get('service-worker-allowed'), '/road-trip');
  const source = await worker.text();
  assert.match(source, /const PAGE = '\/road-trip'/);
  for (const [, name] of source.match(/const FILES = \[([^\]]*)/)[1].matchAll(/'\.(\/[^']+)'/g)) assert.equal((await alex.fetch(`/road-trip${name}`)).status, 200, name);
  assert.match(await (await alex.fetch('/road-trip/trip.mjs')).headers.get('content-type'), /javascript/);

  const hubRev = (await alex.get('/api/state')).body.rev;
  const { status, body } = await alex.post('/api/road-trip/changes', { changes: [change({ op: 'save', trip: colorado() })] });
  assert.equal(status, 200);
  assert.equal(body.trips[0].name, 'Colorado');
  assert.equal((await alex.get(`/api/road-trip?rev=${body.rev}`)).status, 204);
  assert.equal((await alex.get('/api/state')).body.rev, hubRev, 'the Family Hub has nothing new to load');

  const tv = await pairTv(hub, alex);
  assert.equal((await tv.get('/api/road-trip')).body.trips.length, 1);
  assert.equal((await tv.post('/api/road-trip/changes', { changes: [change({ op: 'delete', trip: 'co' })] })).status, 403);
  assert.equal((await alex.post('/api/road-trip/changes', { changes: 'x' })).status, 400);
}));

test('trip photos are private, sent once, and go when the trip goes', () => withHub({}, async (hub, alex) => {
  await alex.post('/api/road-trip/changes', { changes: [change({ op: 'save', trip: colorado() })] });
  const upload = { trip: 'co', sent: 'phone-1', at: iso(0), text: 'Lunch', shape: 1.5, full: picture, small: picture };
  const first = await alex.post('/api/road-trip/photos/add', upload);
  assert.equal(first.status, 200);
  assert.equal((await alex.post('/api/road-trip/photos/add', upload)).body.id, first.body.id);
  assert.equal((await alex.post('/api/road-trip/photos/add', { ...upload, trip: 'gone' })).status, 404);
  assert.equal((await alex.post('/api/road-trip/photos/add', { ...upload, sent: 'phone-2', at: 'never' })).status, 400);
  const [trip] = (await alex.get('/api/road-trip')).body.trips;
  assert.equal(trip.log.length, 1);
  assert.deepEqual((await alex.get('/api/state')).body.photos, [], 'they stay out of the picture frame');
  const address = `/trip-photos/${first.body.id}-small.jpg`;
  assert.equal((await alex.fetch(address)).status, 200);
  assert.equal((await alex.fetch(address.replace('trip-', ''))).status, 404);
  assert.equal((await new Client(hub).fetch(address)).status, 401);
  await alex.post('/api/road-trip/changes', { changes: [change({ op: 'delete', trip: 'co' })] });
  assert.equal((await alex.fetch(address)).status, 404);
}));

test('Victron values are picked out by address, and missing ones stay empty', () => {
  const { soc, volts, battery, solar, loads, shore, generator, lat, at } = readDiagnostics(diagnostics);
  assert.deepEqual([soc, volts, battery, solar, loads, shore, generator, lat], [76, 13.2, -140, 320, 260, null, null, null]);
  assert.equal(at, iso(1_798_000_000_000));
  assert.equal(readDiagnostics([{ code: 'bs', Device: 'System overview', rawValue: '55' }]).soc, 55);
  assert.equal(readDiagnostics(undefined).soc, null);
});

test('Victron is connected once, sealed, and asked at most once a minute', async () => {
  const victron = pretendVictron({ sites: [{ idSite: 7, name: 'Trailer' }, { idSite: 8, name: 'Cabin' }] });
  await withHub({ victronRequest: victron.request }, async (hub, alex) => {
    assert.equal((await alex.get('/api/road-trip/power')).status, 409);
    assert.equal((await alex.post('/api/road-trip/power/connect', { token: 'short' })).status, 400);
    const token = 'secret-token-secret-token';
    const asked = await alex.post('/api/road-trip/power/connect', { token });
    assert.deepEqual(asked.body.choose.map(site => site.name), ['Trailer', 'Cabin']);
    assert.equal((await alex.post('/api/road-trip/power/connect', { token, site: 7 })).body.name, 'Trailer');
    assert.doesNotMatch(JSON.stringify(await hub.household.read()), /secret-token/);
    assert.deepEqual((await alex.get('/api/road-trip')).body.power, { name: 'Trailer' });
    const answers = await Promise.all([alex.get('/api/road-trip/power'), alex.get('/api/road-trip/power')]);
    assert.ok(answers.every(answer => answer.body.soc === 76));
    assert.equal(victron.calls.filter(path => path === 'installations/7/diagnostics').length, 1);
    await alex.post('/api/road-trip/power/disconnect');
    assert.equal((await hub.household.read()).victron, null);
  });
});

test('a refused Victron token is explained, and never signs anyone out', () => withHub({ victronRequest: pretendVictron({ status: 401 }).request }, async (hub, alex) => {
  const answer = await alex.post('/api/road-trip/power/connect', { token: 'secret-token-secret-token' });
  assert.equal(answer.status, 409);
  assert.match(answer.body.error, /access token/);
}));

test('a GPS receiver on the trailer adds positions only while a trip is under way', async () => {
  const gps = (path, value) => record(path, value, { dbusServiceType: 'gps', Device: 'GPS' });
  const records = [...diagnostics, gps('/Position/Latitude', '35.149'), gps('/Position/Longitude', '-90.049')];
  let clock = Date.now();
  await withHub({ now: () => clock, victronRequest: pretendVictron({ records }).request }, async (hub, alex) => {
    await alex.post('/api/road-trip/power/connect', { token: 'secret-token-secret-token' });
    await alex.post('/api/road-trip/changes', { changes: [change({ op: 'save', trip: colorado() })] });
    const track = async () => {
      const { body } = await alex.get('/api/road-trip/power');
      assert.equal(body.lat, undefined);
      await new Promise(resolve => setTimeout(resolve, 60));
      return (await alex.get('/api/road-trip')).body.trips[0].track.length;
    };
    assert.equal(await track(), 0);
    await alex.post('/api/road-trip/changes', { changes: [change({ op: 'start', trip: 'co', at: iso(clock - 1000) })] });
    clock += 61_000;
    assert.equal(await track(), 1);
    clock += 61_000;
    assert.equal(await track(), 1, 'at most every five minutes');
  });
});

test('no household details are in the public starters', async () => {
  const source = await readFile(new URL('../../road-trip/starters.mjs', import.meta.url), 'utf8');
  assert.match(source, /stand-in/);
  assert.ok(STARTERS.every(starter => starter.stops[0].name === 'Montgomery, AL'));
});
