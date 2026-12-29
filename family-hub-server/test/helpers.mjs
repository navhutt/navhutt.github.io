// A pretend Google, and a server running against it. No real account or network is used.
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { adapter } from '../../smart-home/sdm.mjs';
import { createApp } from '../app.mjs';
import { readConfig } from '../config.mjs';
import { CALENDAR_SCOPE, Google, MAIL_SCOPE } from '../google.mjs';
import { PhotoFolder } from '../photos.mjs';
import { FileBackend, Household } from '../store.mjs';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

export class FakeGoogle {
  constructor() {
    this.person = { email: 'alex@example.com', given_name: 'Alex' };
    this.email_verified = true;
    this.calendars = [
      { id: 'alex@example.com', summary: 'Alex', primary: true, selected: true },
      { id: 'family@group', summary: 'Family', selected: true },
      { id: 'holidays@group', summary: 'Holidays' },
    ];
    this.events = {};
    this.emails = [];
    this.revokedGrant = false;
    this.codes = new Map();
    this.requests = [];
    this.nestTokens = [];
    this.commands = [];
    const trait = name => `sdm.devices.traits.${name}`;
    this.doorbell = { name: 'enterprises/p/devices/d1', type: 'sdm.devices.types.DOORBELL', traits: { [trait('Info')]: { customName: 'Front door' }, [trait('CameraLiveStream')]: { supportedProtocols: ['WEB_RTC'] } } };
    this.thermostat = {
      name: 'enterprises/p/devices/t1',
      type: 'sdm.devices.types.THERMOSTAT',
      traits: {
        [trait('Info')]: { customName: 'Hallway' },
        [trait('Connectivity')]: { status: 'ONLINE' },
        [trait('Temperature')]: { ambientTemperatureCelsius: 20 },
        [trait('ThermostatMode')]: { mode: 'HEAT', availableModes: ['HEAT', 'COOL', 'HEATCOOL', 'OFF'] },
        [trait('ThermostatTemperatureSetpoint')]: { heatCelsius: 20 },
      },
    };
  }

  async start() {
    this.server = http.createServer((request, response) => this.answer(request, response));
    this.origin = `http://127.0.0.1:${await listen(this.server)}`;
    this.endpoints = {
      authorize: `${this.origin}/authorize`,
      token: `${this.origin}/token`,
      revoke: `${this.origin}/revoke`,
      calendar: `${this.origin}/calendar/v3/`,
      gmail: `${this.origin}/gmail/`,
      nest: `${this.origin}/partnerconnections/`,
    };
  }

  async answer(request, response) {
    const url = new URL(request.url, this.origin);
    let body = '';
    for await (const chunk of request) body += chunk;
    this.requests.push({ path: url.pathname, body });
    const json = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };

    if (url.pathname === '/authorize' || url.pathname.startsWith('/partnerconnections/')) {
      const query = Object.fromEntries(url.searchParams);
      const code = `code-${this.codes.size}`;
      this.codes.set(code, query);
      const back = new URL(query.redirect_uri);
      back.searchParams.set('state', query.state);
      back.searchParams.set('code', code);
      response.writeHead(302, { Location: back.href });
      return response.end();
    }
    if (url.pathname === '/token') {
      const form = new URLSearchParams(body);
      if (form.get('grant_type') === 'refresh_token') {
        return this.revokedGrant ? json(400, { error: 'invalid_grant' }) : json(200, { access_token: 'access', expires_in: 3600 });
      }
      const asked = this.codes.get(form.get('code'));
      this.codes.delete(form.get('code'));
      if (!asked) return json(400, { error: 'invalid_grant' });
      if (asked.scope.endsWith('/sdm.service')) return json(200, { scope: asked.scope, refresh_token: 'nest-secret' });
      const claims = {
        iss: 'https://accounts.google.com',
        aud: asked.client_id,
        exp: Date.now() / 1000 + 3600,
        nonce: asked.nonce,
        email_verified: this.email_verified,
        ...this.person,
      };
      this.lastExchange = { asked, verifier: form.get('code_verifier') };
      const lasting = [CALENDAR_SCOPE, MAIL_SCOPE].some(scope => asked.scope.includes(scope));
      return json(200, {
        id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`,
        scope: asked.scope,
        ...(lasting ? { refresh_token: 'refresh-secret' } : {}),
      });
    }
    if (url.pathname.startsWith('/gmail/')) {
      if (this.revokedGrant) return json(401, {});
      if (this.refusal) return json(403, { error: { code: 403, ...this.refusal } });
      const id = url.pathname.split('/')[3];
      return id ? json(200, this.emails.find(email => email.id === id)) : json(200, { messages: this.emails.map(email => ({ id: email.id })) });
    }
    if (url.pathname.startsWith('/calendar/') && this.revokedGrant) return json(401, {});
    if (url.pathname.startsWith('/calendar/') && this.refusal) return json(403, { error: { code: 403, ...this.refusal } });
    if (url.pathname === '/calendar/v3/users/me/calendarList') return json(200, { items: this.calendars });
    const events = url.pathname.match(/^\/calendar\/v3\/calendars\/(.+)\/events$/);
    if (events) return json(200, { items: this.events[decodeURIComponent(events[1])] || [] });
    return json(200, {});
  }

  /** Stands in for Google's Smart Device Management service. */
  async devices(url, options) {
    if (url.includes('oauth2.googleapis.com')) {
      this.nestTokens.push(options.body.get('refresh_token'));
      return this.revokedGrant ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : Response.json({ access_token: 'nest' });
    }
    if (url.endsWith('/devices')) return Response.json({ devices: [this.thermostat, this.doorbell] });
    if (url.endsWith(':executeCommand')) {
      const { command, params } = JSON.parse(options.body);
      this.commands.push(command.split('.').slice(-2).join('.'));
      if (command.endsWith('GenerateWebRtcStream')) {
        const answerSdp = this.answerCamera ? await this.answerCamera(params.offerSdp) : 'v=0\r\na=candidate: 1 udp 1 1.2.3.4 9 typ host\r\na=sendrecv\r\n';
        return Response.json({ results: { answerSdp, mediaSessionId: `media-${this.commands.length}`, expiresAt: new Date(Date.now() + 300_000).toISOString() } });
      }
      if (command.endsWith('StopWebRtcStream')) {
        this.stopped = params.mediaSessionId;
        return Response.json({});
      }
      const set = this.thermostat.traits['sdm.devices.traits.ThermostatTemperatureSetpoint'];
      if (params.mode) this.thermostat.traits['sdm.devices.traits.ThermostatMode'].mode = params.mode;
      else Object.assign(set, params);
      return Response.json({});
    }
    return Response.json(url.endsWith('/d1') ? this.doorbell : this.thermostat);
  }
}

export async function startHub({ members = 'alex@example.com, sam@example.com', now, appDir } = {}) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'family-hub-'));
  const fake = new FakeGoogle();
  await fake.start();

  const server = http.createServer((request, response) => handler(request, response));
  const origin = `http://127.0.0.1:${await listen(server)}`;
  const config = readConfig({
    HUB_ORIGIN: origin,
    HUB_MEMBERS: members,
    HUB_SECRET: 'test-only-secret-test-only-secret-',
    GOOGLE_CLIENT_ID: 'client',
    GOOGLE_CLIENT_SECRET: 'secret',
    HUB_DATA_FILE: path.join(folder, 'household.json'),
    ...(appDir ? { HUB_APP_DIR: appDir } : {}),
  });
  const household = new Household(new FileBackend(config.dataFile));
  const google = new Google({ ...config.google, redirectUri: `${origin}/auth/callback`, endpoints: fake.endpoints });
  const createAdapter = settings => adapter(settings, (url, options) => fake.devices(url, options));
  const handler = await createApp({ config, household, google, now, createAdapter, photoStorage: new PhotoFolder(path.join(folder, 'photos')) });

  return {
    origin,
    config,
    fake,
    household,
    async stop() {
      server.closeAllConnections();
      fake.server.closeAllConnections();
      server.close();
      fake.server.close();
      await rm(folder, { recursive: true });
    },
  };
}

/** A tiny browser: keeps cookies and follows the sign-in redirects. */
export class Client {
  constructor(hub) {
    this.hub = hub;
    this.cookies = new Map();
  }

  async fetch(target, options = {}) {
    const url = new URL(target, this.hub.origin);
    const ours = url.origin === this.hub.origin;
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await fetch(url, {
      redirect: 'manual',
      ...options,
      headers: { ...(ours && cookie ? { Cookie: cookie } : {}), ...options.headers },
    });
    for (const line of ours ? response.headers.getSetCookie() : []) {
      const [, name, value] = line.match(/^([^=]+)=([^;]*)/);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return response;
  }

  async post(target, body = {}, headers = {}) {
    const response = await this.fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: this.hub.origin, ...headers },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  async get(target) {
    const response = await this.fetch(target);
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  }

  async signIn(person, target = '/auth/google') {
    if (person) this.hub.fake.person = person;
    let response = await this.fetch(target);
    response = await this.fetch(response.headers.get('location'));
    return this.fetch(response.headers.get('location'));
  }
}
