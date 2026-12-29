import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, test } from 'node:test';
import { readConfig } from '../config.mjs';
import { savedFiles, stampWorker } from '../files.mjs';
import { PhotoBlobs } from '../photos.mjs';
import { stampPublic } from '../stamp.mjs';
import { Client, startHub } from './helpers.mjs';

const ALEX = { email: 'alex@example.com', given_name: 'Alex' };
const SAM = { email: 'sam@example.com', given_name: 'Sam' };
const add = (changeId, text, list = 'tasks') => ({ changeId, op: 'add', list, item: { id: `item-${changeId}`, text } });

let hub;
beforeEach(async () => {
  hub = await startHub();
});
const stopAfter = run => async () => {
  try {
    await run();
  } finally {
    await hub.stop();
  }
};
async function signedIn(person = ALEX) {
  const client = new Client(hub);
  const response = await client.signIn(person);
  assert.equal(response.status, 302);
  return client;
}
async function pairedTv(member) {
  const tv = new Client(hub);
  const { body } = await tv.post('/api/pair/start');
  assert.equal((await member.post('/api/pair/approve', { code: body.code.toLowerCase() })).status, 200);
  assert.equal((await tv.post('/api/pair/poll')).body.status, 'approved');
  return tv;
}

test('a visitor sees only the sign-in page', stopAfter(async () => {
  const visitor = new Client(hub);
  const page = await visitor.fetch('/');
  assert.equal(page.status, 401);
  assert.match(await page.text(), /Sign in with Google/);
  for (const path of ['/api/state', '/api/calendars', '/api/events', '/api/devices']) {
    assert.equal((await visitor.get(path)).status, 401, path);
  }
  for (const path of ['/api/changes', '/api/calendars', '/api/calendars/disconnect', '/api/devices/remove', '/api/pair/approve']) {
    assert.equal((await visitor.post(path)).status, 401, path);
  }
}));

test('only listed, verified Google accounts get in', stopAfter(async () => {
  const stranger = new Client(hub);
  assert.equal((await stranger.signIn({ email: 'stranger@example.com', given_name: 'X' })).status, 403);
  assert.equal((await stranger.get('/api/state')).status, 401);

  hub.fake.email_verified = false;
  const unverified = new Client(hub);
  assert.equal((await unverified.signIn(ALEX)).status, 403);
  assert.equal((await unverified.get('/api/state')).status, 401);
}));

test('sign-in uses PKCE and rejects an answer from another browser', stopAfter(async () => {
  const alex = await signedIn();
  const { asked, verifier } = hub.fake.lastExchange;
  assert.equal(asked.code_challenge, createHash('sha256').update(verifier).digest('base64url'));
  assert.equal((await alex.get('/api/state')).body.me.name, 'Alex');

  const start = await new Client(hub).fetch('/auth/google');
  const callback = (await fetch(start.headers.get('location'), { redirect: 'manual' })).headers.get('location');
  const other = new Client(hub);
  assert.equal((await other.fetch(callback)).status, 403);
  assert.equal((await other.get('/api/state')).status, 401);
}));

test('removing someone from the list ends their access', stopAfter(async () => {
  const sam = await signedIn(SAM);
  assert.equal((await sam.get('/api/state')).status, 200);
  hub.config.members.delete('sam@example.com');
  assert.equal((await sam.get('/api/state')).status, 401);
}));

test('two phones changing lists at once both keep their changes', stopAfter(async () => {
  const [alex, sam] = [await signedIn(ALEX), await signedIn(SAM)];
  await Promise.all([
    ...Array.from({ length: 10 }, (_, i) => alex.post('/api/changes', { changes: [add(`a${i}`, `Alex ${i}`)] })),
    ...Array.from({ length: 10 }, (_, i) => sam.post('/api/changes', { changes: [add(`s${i}`, `Sam ${i}`)] })),
  ]);
  const { body } = await alex.get('/api/state');
  assert.equal(body.shared.tasks.length, 20);
  assert.deepEqual(body.people, ['Alex', 'Sam']);
  assert.equal((await sam.get(`/api/state?rev=${body.rev}`)).status, 204);
}));

test('resending an applied change does nothing, even after someone removed the item', stopAfter(async () => {
  const alex = await signedIn();
  await alex.post('/api/changes', { changes: [add('one', 'Milk', 'shopping')] });
  await alex.post('/api/changes', { changes: [{ changeId: 'two', op: 'remove', list: 'shopping', id: 'item-one' }] });
  const { body } = await alex.post('/api/changes', { changes: [add('one', 'Milk', 'shopping')] });
  assert.deepEqual(body.shared.shopping, []);
}));

test('one refused change does not block the rest', stopAfter(async () => {
  const alex = await signedIn();
  const { status, body } = await alex.post('/api/changes', {
    changes: [add('bad', 'x'.repeat(101)), add('good', 'Bins'), { changeId: 'worse', op: 'add', list: 'sessions', item: { id: 'x' } }],
  });
  assert.equal(status, 200);
  assert.deepEqual(body.refused.map(item => item.changeId), ['bad', 'worse']);
  assert.deepEqual(body.shared.tasks.map(item => item.text), ['Bins']);
}));

test('writes need this site’s origin and JSON', stopAfter(async () => {
  const alex = await signedIn();
  const changes = { changes: [add('one', 'Milk')] };
  assert.equal((await alex.post('/api/changes', changes, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await alex.post('/api/changes', changes, { 'Content-Type': 'text/plain' })).status, 415);
  assert.deepEqual((await alex.get('/api/state')).body.shared.tasks, []);
}));

test('a paired TV can tick items off but not add, remove or manage', stopAfter(async () => {
  const alex = await signedIn();
  await alex.post('/api/changes', { changes: [add('one', 'Milk')] });
  const tv = await pairedTv(alex);
  const { body } = await tv.post('/api/changes', {
    changes: [
      { changeId: 't1', op: 'done', list: 'tasks', id: 'item-one', done: true },
      { changeId: 't2', op: 'remove', list: 'tasks', id: 'item-one' },
      add('t3', 'From the TV'),
    ],
  });
  assert.equal(body.me.role, 'display');
  assert.deepEqual(body.shared.tasks.map(({ text, done }) => [text, done]), [['Milk', true]]);
  assert.equal(body.refused.length, 2);
  assert.equal((await tv.get('/api/devices')).status, 403);
  assert.equal((await tv.post('/api/pair/approve', { code: 'BCDFGHJK' })).status, 403);
  assert.equal((await tv.post('/api/calendars/disconnect')).status, 403);
}));

test('a pairing code works once, only for the TV that showed it, and only when approved', stopAfter(async () => {
  const alex = await signedIn();
  const tv = new Client(hub);
  const { body } = await tv.post('/api/pair/start');
  assert.match(body.code, /^[A-Z0-9]{8}$/);
  assert.equal((await tv.post('/api/pair/poll')).body.status, 'waiting');
  assert.equal((await alex.post('/api/pair/approve', { code: 'WRONGONE' })).status, 404);
  assert.equal((await alex.post('/api/pair/approve', { code: body.code })).status, 200);
  assert.equal((await alex.post('/api/pair/approve', { code: body.code })).status, 404);
  assert.equal((await new Client(hub).post('/api/pair/poll')).body.status, 'expired');
  assert.equal((await tv.post('/api/pair/poll')).body.status, 'approved');
  assert.equal((await tv.get('/api/state')).status, 200);
}));

test('a member can remove a TV, and guessing codes is limited', stopAfter(async () => {
  const alex = await signedIn();
  const tv = await pairedTv(alex);
  const { body } = await alex.get('/api/devices');
  const device = body.items.find(item => item.role === 'display');
  await alex.post('/api/devices/remove', { id: device.id });
  assert.equal((await tv.get('/api/state')).status, 401);

  const statuses = [];
  for (let i = 0; i < 11; i += 1) statuses.push((await alex.post('/api/pair/approve', { code: 'BCDFGHJK' })).status);
  assert.equal(statuses.at(-1), 429);
}));

test('the calendar stays connected on the server and its permission never reaches a device', stopAfter(async () => {
  const alex = await signedIn();
  hub.fake.events['family@group'] = [
    { id: 'e1', summary: 'Dinner', description: 'private notes', start: { date: '2026-12-27' }, end: { date: '2026-12-28' } },
    { id: 'e2', summary: 'Secret', visibility: 'private', start: { date: '2026-12-27' }, end: { date: '2026-12-28' } },
    { id: 'e3', status: 'cancelled' },
  ];
  await alex.signIn({ email: 'household@example.com' }, '/auth/google?for=calendar');
  const { body: state } = await alex.get('/api/state');
  assert.deepEqual(state.calendar, {
    email: 'household@example.com',
    selected: ['alex@example.com', 'family@group'],
    needsReconnect: false,
  });
  assert.equal(state.me.email, 'alex@example.com');

  const tv = await pairedTv(alex);
  const range = 'from=2026-12-21T00:00:00Z&to=2026-12-28T00:00:00Z';
  const { body } = await tv.get(`/api/events?calendar=${encodeURIComponent('family@group')}&${range}`);
  assert.deepEqual(body.items.map(item => item.summary), ['Dinner', 'Busy']);
  assert.equal(JSON.stringify(body).includes('private notes'), false);

  const saved = await readFile(hub.config.dataFile, 'utf8');
  assert.equal(saved.includes('refresh-secret'), false);
  for (const cookie of alex.cookies.values()) assert.equal(saved.includes(cookie), false);
}));

test('when Google ends the permission, devices are told to reconnect', stopAfter(async () => {
  const alex = await signedIn();
  await alex.signIn(ALEX, '/auth/google?for=calendar');
  hub.fake.revokedGrant = true;
  const { status, body } = await alex.get('/api/events?calendar=x&from=2026-12-21T00:00:00Z&to=2026-12-28T00:00:00Z');
  assert.equal(status, 409);
  assert.equal(body.code, 'calendar_reconnect');
  assert.equal((await alex.get('/api/state')).body.calendar.needsReconnect, true);
}));

test('a refused calendar says why, and keeps the person signed in', stopAfter(async () => {
  const alex = await signedIn();
  const connect = async refusal => {
    hub.fake.refusal = refusal;
    const response = await alex.signIn(ALEX, '/auth/google?for=calendar');
    assert.equal(response.status, 502);
    return response.text();
  };
  assert.match(await connect({ errors: [{ reason: 'accessNotConfigured' }] }), /Calendar API is turned off/);
  assert.match(await connect({ details: [{ reason: 'SERVICE_DISABLED' }] }), /Calendar API is turned off/);
  assert.match(await connect({ errors: [{ reason: 'rateLimitExceeded' }] }), /busy/);
  assert.match(await connect({ errors: [{ reason: 'somethingNew' }] }), /403, somethingNew/);
  assert.match(await connect({ message: 'plain' }), /Try again/);
  const { status, body } = await alex.get('/api/state');
  assert.equal(status, 200);
  assert.equal(body.calendar, null);
}));

const PROJECT = '32c4c2bc-fe0d-461b-b51c-f3885afff2f0';
const connectNest = client => client.signIn(ALEX, `/auth/google?for=nest&project=${PROJECT}`);

test('members can connect Nest and set the thermostat', stopAfter(async () => {
  const alex = await signedIn();
  assert.equal((await alex.get('/api/home/devices')).body.code, 'nest_missing');
  assert.equal((await connectNest(alex)).headers.get('location'), '/smart-home');
  assert.equal((await alex.get('/api/state')).body.nest, true);

  const sam = await signedIn(SAM);
  const { body } = await sam.get('/api/home/devices');
  assert.deepEqual(body.devices.map(({ id, label, heatF }) => [id, label, heatF]), [['t1', 'Hallway', 68], ['d1', 'Front door', null]]);
  const change = { id: 't1', mode: 'HEAT', heatF: 70 };
  assert.equal((await sam.post('/api/home/thermostat', change)).status, 400);
  assert.equal((await sam.post('/api/home/thermostat', { ...change, heatF: 99, confirmed: true })).status, 400);
  assert.deepEqual(hub.fake.commands, []);
  assert.equal((await sam.post('/api/home/thermostat', { ...change, confirmed: true })).status, 200);
  assert.deepEqual(hub.fake.commands, ['ThermostatTemperatureSetpoint.SetHeat']);

  const saved = await readFile(hub.config.dataFile, 'utf8');
  assert.equal(saved.includes('nest-secret'), false);
  await alex.post('/api/home/disconnect');
  assert.equal((await sam.get('/api/home/devices')).status, 409);
  assert.ok(hub.fake.requests.some(({ path, body: sent }) => path === '/revoke' && sent.includes('nest-secret')));
}));

test('members can watch the doorbell, and only end their own view', stopAfter(async () => {
  const alex = await signedIn();
  await connectNest(alex);
  const sam = await signedIn(SAM);
  const offerSdp = 'v=0\r\nm=audio 9\r\nm=video 9\r\nm=application 9\r\n';
  assert.equal((await alex.post('/api/home/camera/start', { id: 'd1', offerSdp: 'nonsense' })).status, 400);
  assert.equal((await alex.post('/api/home/camera/start', { id: 't1', offerSdp })).status, 409);
  const { status, body } = await alex.post('/api/home/camera/start', { id: 'd1', offerSdp });
  assert.equal(status, 200);
  assert.equal(body.answerSdp, 'v=0\r\na=candidate:1 1 udp 1 1.2.3.4 9 typ host\r\na=sendonly\r\n');
  assert.equal('mediaSessionId' in body, false);

  await sam.post('/api/home/camera/stop', { sessionId: body.sessionId });
  assert.equal(hub.fake.stopped, undefined);
  const next = await alex.post('/api/home/camera/start', { id: 'd1', offerSdp });
  assert.equal(hub.fake.stopped, 'media-1');
  await alex.post('/api/home/camera/stop', { sessionId: next.body.sessionId });
  assert.equal(hub.fake.stopped, 'media-3');
}));

test('visitors and TVs cannot reach the thermostat or connect Nest', stopAfter(async () => {
  const alex = await signedIn();
  await connectNest(alex);
  const tv = await pairedTv(alex);
  const visitor = new Client(hub);
  for (const [client, status] of [[tv, 403], [visitor, 401]]) {
    assert.equal((await client.get('/api/home/devices')).status, status);
    assert.equal((await client.post('/api/home/thermostat', { id: 't1' })).status, status);
    assert.equal((await client.post('/api/home/disconnect')).status, status);
    assert.equal((await client.post('/api/home/camera/start', { id: 'd1' })).status, status);
    assert.equal((await client.post('/api/home/camera/stop', { sessionId: 'x' })).status, status);
    assert.equal((await client.fetch('/smart-home')).headers.get('location'), '/');
    assert.equal((await client.fetch(`/auth/google?for=nest&project=${PROJECT}`)).headers.get('location'), '/');
  }
  assert.equal((await alex.fetch('/auth/google?for=nest&project=../../evil')).status, 400);
  assert.deepEqual(hub.fake.commands, []);
}));

test('a failed Nest connection says so and saves nothing', stopAfter(async () => {
  const alex = await signedIn();
  hub.fake.revokedGrant = true;
  const response = await connectNest(alex);
  assert.equal(response.status, 502);
  assert.match(await response.text(), /Nest not connected/);
  assert.equal((await alex.get('/api/state')).body.nest, false);
}));

test('a visitor cannot attach their own calendar', stopAfter(async () => {
  const visitor = new Client(hub);
  const response = await visitor.fetch('/auth/google?for=calendar');
  assert.equal(response.headers.get('location'), '/');
}));

test('sessions end after their time, and signing out ends one at once', stopAfter(async () => {
  const alex = await signedIn();
  await alex.post('/api/sign-out');
  assert.equal((await alex.get('/api/state')).status, 401);

  const sam = await signedIn(SAM);
  await hub.household.update(draft => {
    for (const session of draft.sessions) session.expires = Date.now() - 1;
  });
  assert.equal((await sam.get('/api/state')).status, 401);
}));

test('the app page allows only its own scripts, and files outside the app are not served', stopAfter(async () => {
  const alex = await signedIn();
  const page = await alex.fetch('/');
  const policy = page.headers.get('content-security-policy');
  assert.match(policy, /script-src 'self' 'sha256-/);
  assert.doesNotMatch(policy.match(/script-src[^;]*/)[0], /unsafe-inline/);
  const html = await page.text();
  assert.match(html, /live\.js/);
  assert.match(html, /GOOGLE_CLIENT_ID=''/);
  for (const path of ['/README.md', '/../family-hub-server/app.mjs', '/%2e%2e/family-hub-server/config.mjs', '/.data/household.json']) {
    assert.equal((await alex.fetch(path)).status, 404, path);
  }
}));

test('the saved copy of the app is complete, and gets a new name when a file changes', stopAfter(async () => {
  const worker = await (await fetch(`${hub.origin}/sw.js`)).text();
  const alex = await signedIn();
  for (const name of savedFiles(worker)) assert.equal((await alex.fetch(name)).status, 200, name);
  const html = await (await alex.fetch('/')).text();
  const listed = [...html.matchAll(/(?:rel="stylesheet" href|script src)="([^"]+)"/g)].map(([, name]) => name);
  assert.ok(listed.length > 5);
  for (const name of listed) assert.ok(worker.includes(`'${name}'`), `${name} is missing from sw.js`);
  const name = read => stampWorker(worker, read).match(/const CACHE = '(.*?)'/)[1];
  assert.equal(name(() => 'same'), name(() => 'same'));
  assert.notEqual(name(() => 'same'), name(file => (file === '/app.css' ? 'changed' : 'same')));
}));

test('the public app’s saved copy is stamped', stopAfter(async () => {
  const { current, stamped } = stampPublic();
  assert.equal(current, stamped, 'Run "npm run stamp" and commit family-hub/sw.js, or phones keep the old version');
}));

test('the page still runs its scripts when Git for Windows packaged it with Windows line endings', async () => {
  await hub.stop();
  const appDir = await mkdtemp(path.join(os.tmpdir(), 'family-hub-crlf-'));
  await cp(fileURLToPath(new URL('../../family-hub/', import.meta.url)), appDir, { recursive: true });
  const file = path.join(appDir, 'index.html');
  await writeFile(file, (await readFile(file, 'utf8')).replace(/\r?\n/g, '\r\n'));
  hub = await startHub({ appDir });
  await stopAfter(async () => {
    const page = await (await signedIn()).fetch('/');
    // Browsers turn CRLF into LF before they check a script against its hash.
    const html = (await page.text()).replace(/\r\n/g, '\n');
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    const hash = createHash('sha256').update(script).digest('base64');
    assert.ok(page.headers.get('content-security-policy').includes(`'sha256-${hash}'`));
  })();
  await rm(appDir, { recursive: true });
});

test('the server refuses to start with unsafe settings', async () => {
  await hub.stop();
  const good = {
    HUB_ORIGIN: 'https://hub.example.com',
    HUB_MEMBERS: 'alex@example.com',
    HUB_SECRET: 's'.repeat(32),
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 'secret',
    HUB_BLOB_URL: 'https://storage.example/household/household.json',
    IDENTITY_ENDPOINT: 'http://localhost/token',
    IDENTITY_HEADER: 'header',
  };
  assert.equal(readConfig(good).secure, true);
  for (const change of [
    { HUB_ORIGIN: 'http://hub.example.com' },
    { HUB_ORIGIN: 'https://hub.example.com/path' },
    { HUB_MEMBERS: '' },
    { HUB_MEMBERS: '*' },
    { HUB_SECRET: 'short' },
    { HUB_BLOB_URL: '' },
  ]) {
    assert.throws(() => readConfig({ ...good, ...change }), JSON.stringify(change));
  }
});

const jpeg = (...extra) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...extra, Buffer.from([0xff, 0xda, 0, 4, 1, 2, 9, 9, 0xff, 0xd9])]);
const segment = (marker, content) => Buffer.concat([Buffer.from([0xff, marker, 0, content.length + 2]), Buffer.from(content)]);

test('members add and remove photos, and only signed-in devices see them', stopAfter(async () => {
  const alex = await signedIn();
  const tv = await pairedTv(alex);
  const upload = { full: jpeg(segment(0xe1, 'Exif GPS secret place')).toString('base64'), small: jpeg().toString('base64'), shape: 0.75 };

  assert.equal((await new Client(hub).post('/api/photos/add', upload)).status, 401);
  assert.equal((await tv.post('/api/photos/add', upload)).status, 403);
  assert.equal((await alex.post('/api/photos/add', upload, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await alex.post('/api/photos/add', { ...upload, full: Buffer.from('<html>').toString('base64') })).status, 400);

  const { status, body } = await alex.post('/api/photos/add', upload);
  assert.equal(status, 200);
  const [photo] = (await tv.get('/api/state')).body.photos;
  assert.deepEqual(photo, { id: body.id, shape: 0.75 });

  const address = `/photos/${photo.id}-full.jpg`;
  assert.equal((await new Client(hub).fetch(address)).status, 401);
  const seen = await tv.fetch(address);
  assert.equal(seen.headers.get('content-type'), 'image/jpeg');
  assert.equal(seen.headers.get('cache-control'), 'private, no-cache');
  assert.deepEqual(Buffer.from(await seen.arrayBuffer()), jpeg(), 'the location is removed');
  assert.equal((await tv.fetch(address, { headers: { 'If-None-Match': seen.headers.get('etag') } })).status, 304);
  assert.equal((await tv.fetch('/photos/..%2fhousehold.json')).status, 404);

  assert.equal((await tv.post('/api/photos/remove', { id: photo.id })).status, 403);
  assert.equal((await alex.post('/api/photos/remove', { id: photo.id })).status, 200);
  assert.equal((await tv.fetch(address)).status, 404);
  assert.deepEqual((await tv.get('/api/state')).body.photos, []);
}));

test('photos in Azure sit beside the household record', stopAfter(async () => {
  const calls = [];
  const record = {
    url: 'https://store.example/household/household.json',
    call: async (method, headers, body, url) => {
      calls.push(`${method} ${url}`);
      return new Response('photo');
    },
  };
  const blobs = new PhotoBlobs(record);
  await blobs.write('a-full.jpg', Buffer.from('photo'));
  assert.equal((await blobs.read('a-full.jpg')).toString(), 'photo');
  await blobs.remove('a-full.jpg');
  assert.deepEqual(calls, ['PUT', 'GET', 'DELETE'].map(method => `${method} https://store.example/household/photos/a-full.jpg`));
}));
