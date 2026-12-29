// Nest thermostats and live camera views for signed-in members. Video goes straight from Google to the phone, never through here.
import { randomUUID } from 'node:crypto';
import { adapter, SdmError } from '../smart-home/sdm.mjs';
import { HttpError } from './errors.mjs';

const CAMERAS = ['DOORBELL', 'CAMERA', 'DISPLAY'];
const LONGEST_VIEW = 5 * 60_000;

const PROJECT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function readProjectId(value) {
  const id = String(value || '').trim().toLowerCase();
  if (!PROJECT_ID.test(id)) {
    throw new HttpError(400, 'That is not a Device Access project ID. It looks like 32 letters and digits with dashes.', 'invalid_project');
  }
  return id;
}

/** Google's answer can leave out a candidate's name, or offer to receive video too. Safari and Firefox refuse either. */
export function tidyAnswer(sdp) {
  return sdp.replace(/^a=candidate: +/gm, 'a=candidate:1 ').replace(/^a=sendrecv(?=\r?$)/gm, 'a=sendonly');
}

export class Nest {
  constructor({ household, sealer, google, now = Date.now, log = console, createAdapter = adapter }) {
    Object.assign(this, { household, sealer, google, now, log, createAdapter });
    this.active = null;
    this.recent = null;
    this.busy = new Set();
    this.views = new Map();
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
    this.recent = null;
    this.views.clear();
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

  async visible() {
    const api = await this.devices();
    // Google allows five lists a minute for the whole household, so phones opened together share one answer.
    if (this.recent?.api !== api || this.now() >= this.recent.until) {
      const found = await this.run(() => api.list());
      this.recent = { api, until: this.now() + 15_000, list: found.filter(device => device.type === 'THERMOSTAT' || CAMERAS.includes(device.type)) };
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

  /** One live view per signed-in phone. Starting another ends the one before. */
  async startCamera(owner, { id, offerSdp }) {
    const api = await this.devices();
    const key = `view:${owner}`;
    if (this.busy.has(key)) throw new HttpError(409, 'The camera is already starting', 'nest_busy');
    this.busy.add(key);
    try {
      for (const [viewId, view] of this.views) {
        if (view.until <= this.now()) this.views.delete(viewId);
        else if (view.owner === owner) await this.stopCamera(owner, { sessionId: viewId });
      }
      const answer = await this.run(() => api.startCamera(id, offerSdp));
      const until = Math.min(Date.parse(answer.expiresAt), this.now() + LONGEST_VIEW);
      const sessionId = randomUUID();
      this.views.set(sessionId, { owner, api, id, media: answer.mediaSessionId, until });
      return { sessionId, answerSdp: tidyAnswer(answer.answerSdp), expiresAt: new Date(until).toISOString() };
    } finally {
      this.busy.delete(key);
    }
  }

  async stopCamera(owner, { sessionId }) {
    const view = this.views.get(sessionId);
    if (view?.owner !== owner) return;
    this.views.delete(sessionId);
    // Google ends the view by itself within five minutes, so a failed stop needs no retry.
    await view.api.stopCamera(view.id, view.media).catch(() => this.log.error('Google did not confirm that the camera view was stopped'));
  }
}
