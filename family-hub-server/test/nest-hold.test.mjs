import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, startHub } from './helpers.mjs';

const PROJECT = '01234567-89ab-cdef-0123-456789abcdef';
const MINUTE = 60_000;
const trait = name => `sdm.devices.traits.${name}`;

async function withNest(work) {
  let clock = Date.now();
  const hub = await startHub({ now: () => clock });
  try {
    const alex = new Client(hub);
    await alex.signIn();
    await alex.signIn(undefined, `/auth/google?for=nest&project=${PROJECT}`);
    const { traits } = hub.fake.thermostat;
    const settle = () => new Promise(resolve => setTimeout(resolve, 80));
    await work({
      hub, alex, traits,
      set: heatF => alex.post('/api/home/thermostat', { id: 't1', mode: 'HEAT', heatF, confirmed: true }),
      goAway: () => (traits[trait('ThermostatEco')] = { mode: 'MANUAL_ECO' }),
      eco: () => traits[trait('ThermostatEco')]?.mode === 'MANUAL_ECO',
      heat: () => traits[trait('ThermostatTemperatureSetpoint')].heatCelsius,
      // A phone or TV asking for news is what starts a check.
      async later(minutes) { clock += minutes * MINUTE; await alex.get('/api/state'); await settle(); },
      device: async () => (await alex.get('/api/home/devices')).body.devices[0],
    });
  } finally { await hub.stop(); }
}

test('a temperature can be set while Nest is in Eco, and is kept when Nest goes away again', () => withNest(async ({ set, goAway, eco, heat, later, device }) => {
  goAway();
  assert.equal((await set(71)).status, 200);
  assert.equal(eco(), false);
  assert.ok(Math.abs(heat() - 21.67) < 0.01);
  assert.equal((await device()).hold.by, 'Alex');
  await later(3);
  goAway();
  await later(3);
  assert.equal(eco(), false, 'set back');
  goAway();
  await later(3);
  assert.equal(eco(), true, 'not more than once in ten minutes');
  await later(8);
  assert.equal(eco(), false);
}));

test('a change on the wall is the one that is kept', () => withNest(async ({ set, goAway, eco, heat, later, traits }) => {
  await set(71);
  traits[trait('ThermostatTemperatureSetpoint')].heatCelsius = 19;
  await later(3);
  goAway();
  await later(3);
  assert.equal(eco(), false);
  assert.ok(Math.abs(heat() - 19) < 0.05);
}));

test('I’m home goes back to the earlier temperature and keeps it', () => withNest(async ({ hub, alex, goAway, eco, heat, later, device }) => {
  goAway();
  const { status, body } = await alex.post('/api/home/here');
  assert.equal(status, 200);
  assert.equal(body.devices[0].eco, false);
  assert.equal(body.devices[0].hold.by, 'Alex');
  assert.equal(heat(), 20);
  goAway();
  await later(3);
  assert.equal(eco(), false, 'kept before any temperature was seen');
  await later(3);
  goAway();
  await later(12);
  assert.equal(eco(), false, 'and after');
  assert.equal(Math.round((await device()).heatF), 68);
  assert.equal((await new Client(hub).post('/api/home/here')).status, 401);
}));

test('Eco is left alone once the choice is given back or a day has passed, and when nobody chose', () => withNest(async ({ hub, alex, set, goAway, eco, later, device }) => {
  goAway();
  await later(3);
  assert.equal(eco(), true, 'nobody chose');
  await set(70);
  assert.equal((await alex.post('/api/home/release', { id: 't1' })).status, 200);
  assert.equal((await device()).hold, null);
  goAway();
  await later(20);
  assert.equal(eco(), true, 'given back');
  await set(70);
  goAway();
  await later(24 * 60 + 1);
  assert.equal(eco(), true, 'a day has passed');
  assert.equal((await new Client(hub).post('/api/home/release', { id: 't1' })).status, 401);
}));
