// Nest thermostats for the signed-in household. Cameras are left out on purpose until they are planned separately.
import { adapter, SdmError } from '../smart-home/sdm.mjs';
import { HttpError } from './errors.mjs';

const PROJECT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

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

  async setThermostat({ id, mode, heatF, coolF, confirmed }) {
    const api = await this.devices();
    if (this.busy.has(id)) throw new HttpError(409, 'Someone is already changing this thermostat', 'nest_busy');
    this.busy.add(id);
    try {
      return await this.run(() => api.thermostat({ id, mode, heatF, coolF, confirmed }));
    } finally {
      this.recent = null;
      this.busy.delete(id);
    }
  }
}
