// Nest thermostats for the signed-in household. Cameras are left out on purpose until they are planned separately.
import { adapter, SdmError } from '../smart-home/sdm.mjs';
import { HttpError } from './errors.mjs';

const PROJECT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Someone who sets the temperature here is home, whatever Nest's sensors say. Their choice is kept this long. */
const HOLD_FOR = 24 * 60 * 60_000;
/** How often a kept choice is checked, and how soon it is set again after a try. */
const CHECK_EVERY = 2 * 60_000;
const RETRY_AFTER = 10 * 60_000;

export function readProjectId(value) {
  const id = String(value || '').trim().toLowerCase();
  if (!PROJECT_ID.test(id)) {
    throw new HttpError(400, 'That is not a Device Access project ID. It looks like 32 letters and digits with dashes.', 'invalid_project');
  }
  return id;
}

export class Nest {
  constructor({ household, sealer, google, now = Date.now, log = console, createAdapter = adapter }) {
    Object.assign(this, { household, sealer, google, now, log, createAdapter });
    this.active = null;
    this.recent = null;
    this.busy = new Set();
    this.checkedAt = 0;
    this.triedAt = new Map();
  }

  open(projectId, refreshToken) {
    const { clientId, clientSecret } = this.google;
    return this.createAdapter({ projectId, clientId, clientSecret, refreshToken });
  }

  /** Google counts the connection as finished only after the devices have been listed once. */
  async connect(projectId, refreshToken) {
    await this.run(() => this.open(projectId, refreshToken).list());
    await this.household.update(draft => {
      draft.nest = { projectId, token: this.sealer.seal('nest', refreshToken) };
      draft.rev += 1;
    });
  }

  async disconnect() {
    const { nest } = await this.household.read();
    const refreshToken = nest && this.sealer.open('nest', nest.token);
    await this.household.update(draft => {
      draft.nest = null;
      draft.rev += 1;
    });
    this.active = null;
    if (refreshToken) {
      await this.google.revoke(refreshToken).catch(() => this.log.error('Google did not confirm that Nest was disconnected'));
    }
  }

  async devices() {
    const { nest } = await this.household.read();
    if (!nest) throw new HttpError(409, 'Nest is not connected yet. Connect it in Family Hub, under Settings', 'nest_missing');
    if (this.active?.token !== nest.token) {
      const refreshToken = this.sealer.open('nest', nest.token);
      if (!refreshToken) throw new HttpError(409, 'Nest needs to be connected again, under Settings', 'nest_reconnect');
      // Kept between requests so Google is asked for a new access token about once an hour.
      this.active = { token: nest.token, api: this.open(nest.projectId, refreshToken) };
    }
    return this.active.api;
  }

  async run(work) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof SdmError) throw new HttpError(error.status, error.message, 'nest_error');
      throw error;
    }
  }

  async thermostats() {
    const api = await this.devices();
    // Google allows five lists a minute for the whole household, so phones opened together share one answer.
    if (this.recent?.api !== api || this.now() >= this.recent.until) {
      const found = await this.run(() => api.list());
      this.recent = { api, until: this.now() + 15_000, list: found.filter(device => device.type === 'THERMOSTAT') };
    }
    return this.recent.list;
  }

  /** The thermostats, each with the choice that is being kept, if there is one. */
  async withHolds() {
    const list = await this.thermostats();
    const { nest } = await this.household.read();
    return list.map(device => {
      const hold = this.holding(nest, device.id);
      return { ...device, hold: hold ? { by: hold.by, until: new Date(hold.until).toISOString() } : null };
    });
  }

  holding(nest, id) {
    const hold = nest?.holds?.[id];
    return hold && hold.until > this.now() ? hold : null;
  }

  /** Called whenever a phone or TV asks for news, because a free server has no clock of its own while it sleeps. */
  checkSoon(nest) {
    if (!Object.keys(nest?.holds || {}).some(id => this.holding(nest, id)) || this.now() - this.checkedAt < CHECK_EVERY) return;
    this.checkedAt = this.now();
    this.keepHolds().catch(error => this.log.error('A kept temperature could not be checked:', error.code || error.name));
  }

  async keepHolds() {
    const list = await this.thermostats();
    const { nest } = await this.household.read();
    for (const device of list) {
      const hold = this.holding(nest, device.id);
      if (!hold || device.online === false) continue;
      if (!device.eco) {
        // Changed on the wall or in Google Home since: that is the choice to keep now.
        const { mode, heatF, coolF } = device;
        const same = mode === hold.mode && ['heatF', 'coolF'].every(key => (device[key] ?? null) === (hold[key] ?? null));
        if (!same && ['HEAT', 'COOL', 'HEATCOOL'].includes(mode)) await this.saveHold(device.id, { ...hold, mode, heatF, coolF });
        continue;
      }
      if (this.now() - (this.triedAt.get(device.id) ?? -Infinity) < RETRY_AFTER) continue;
      this.triedAt.set(device.id, this.now());
      // “I'm home” keeps whatever temperature was set before Eco, until a check has seen what that is.
      if (hold.mode) await this.change({ id: device.id, mode: hold.mode, heatF: hold.heatF, coolF: hold.coolF, confirmed: true });
      else await this.leaveEco(device.id);
    }
  }

  async saveHold(id, hold) {
    await this.household.update(draft => {
      if (!draft.nest) return;
      draft.nest.holds = { ...draft.nest.holds };
      if (hold) draft.nest.holds[id] = hold;
      else delete draft.nest.holds[id];
    });
  }

  async setThermostat(input, by) {
    const answer = await this.change(input);
    const { id, mode, heatF, coolF } = input;
    await this.saveHold(id, { mode, heatF, coolF, by, until: this.now() + HOLD_FOR });
    return answer;
  }

  /** The “I'm home” button: Eco off on every thermostat, and kept off, at the temperature that was set before. */
  async imHome(by) {
    const list = (await this.thermostats()).filter(device => device.online !== false);
    if (!list.length) throw new HttpError(409, 'The thermostat is offline', 'nest_offline');
    const { nest } = await this.household.read();
    for (const { id } of list) {
      const { mode, heatF, coolF } = this.holding(nest, id) || {};
      await this.leaveEco(id);
      await this.saveHold(id, { mode, heatF, coolF, by, until: this.now() + HOLD_FOR });
    }
    return { devices: await this.withHolds() };
  }

  leaveEco(id) {
    return this.exclusive(id, api => api.leaveEco(id));
  }

  /** Hands Eco back to Nest. The temperature stays as it is until Nest decides. */
  async release(id) {
    await this.saveHold(String(id), null);
    return { ok: true };
  }

  change({ id, mode, heatF, coolF, confirmed }) {
    return this.exclusive(id, api => api.thermostat({ id, mode, heatF, coolF, confirmed }));
  }

  /** Two people changing one thermostat at once would mix their settings. */
  async exclusive(id, work) {
    const api = await this.devices();
    if (this.busy.has(id)) throw new HttpError(409, 'Someone is already changing this thermostat', 'nest_busy');
    this.busy.add(id);
    try {
      return await this.run(() => work(api));
    } finally {
      this.recent = null;
      this.busy.delete(id);
    }
  }
}
