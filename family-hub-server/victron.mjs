// Reads the trailer's battery, solar and loads from Victron's VRM portal. It only ever reads: nothing here can switch the inverter.
import { addPoint } from '../road-trip/trip.mjs';
import { HttpError } from './errors.mjs';
import { tripsOf } from './trips.mjs';

const API = 'https://vrmapi.victronenergy.com/v2/';
const MINUTE = 60_000;
/** How often the values change depends on the GX device's own logging interval, which is a minute or longer. */
const FRESH = MINUTE;
const TRACK_EVERY = 5 * MINUTE;

const lines = (service, path) => [1, 2, 3].map(line => [service, path.replace('*', `L${line}`)]);
/** Where each value sits on the GX device. The first place that has it wins. */
const VALUES = {
  soc: [['system', '/Dc/Battery/Soc'], ['battery', '/Soc']],
  volts: [['system', '/Dc/Battery/Voltage'], ['battery', '/Dc/0/Voltage']],
  battery: [['system', '/Dc/Battery/Power'], ['battery', '/Dc/0/Power']],
  solar: [['system', '/Dc/Pv/Power']],
  lat: [['gps', '/Position/Latitude']],
  lon: [['gps', '/Position/Longitude']],
};
/** VRM's short codes, for records that arrive without the longer address. */
const CODES = { bs: 'soc', bv: 'volts' };
const SUMS = { loads: lines('system', '/Ac/Consumption/*/Power'), shore: lines('system', '/Ac/Grid/*/Power'), generator: lines('system', '/Ac/Genset/*/Power') };

/** Picks the few values the page shows out of VRM's long list. A value VRM does not have stays null. */
export function readDiagnostics(records) {
  const found = new Map();
  const coded = {};
  let at = 0;
  for (const record of Array.isArray(records) ? records : []) {
    const raw = record.rawValue;
    const value = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(value)) continue;
    const service = String(record.dbusServiceType || '').split('.').at(-1);
    const key = `${service} ${record.dbusPath}`;
    if (!found.has(key)) found.set(key, value);
    if (Object.hasOwn(CODES, record.code) && /system/i.test(record.Device || '')) coded[CODES[record.code]] ??= value;
    if (service === 'system' || service === 'battery') at = Math.max(at, Number(record.timestamp) || 0);
  }
  const get = ([service, path]) => found.get(`${service} ${path}`);
  const reading = {};
  for (const [name, places] of Object.entries(VALUES)) reading[name] = places.map(get).find(value => value !== undefined) ?? coded[name] ?? null;
  for (const [name, places] of Object.entries(SUMS)) {
    const parts = places.map(get).filter(value => value !== undefined);
    reading[name] = parts.length ? parts.reduce((sum, value) => sum + value, 0) : null;
  }
  return { ...reading, at: at ? new Date(at * 1000).toISOString() : '' };
}

export class Victron {
  constructor({ household, sealer, now = Date.now, request = fetch }) {
    Object.assign(this, { household, sealer, now, request });
    this.recent = null;
  }

  async call(token, path) {
    let response;
    try {
      response = await this.request(new URL(path, API), {
        headers: { 'X-Authorization': `Token ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HttpError(502, 'Victron did not answer. Try again in a minute.', 'victron_unavailable');
    }
    if (response.status === 401 || response.status === 403) throw new HttpError(409, 'Victron did not accept the access token.', 'victron_refused');
    if (response.status === 429) throw new HttpError(503, 'Victron asked us to slow down. Try again in a few minutes.', 'victron_busy');
    if (!response.ok) throw new HttpError(502, `Victron answered with an error (${response.status}).`, 'victron_error');
    return response.json();
  }

  /** Saves the token, or answers with a list to choose from when the account has more than one installation. */
  async connect(token, wanted) {
    if (typeof token !== 'string' || !/^[\w.-]{20,2000}$/.test(token.trim())) throw new HttpError(400, 'Paste the whole access token from VRM.', 'invalid_token');
    const clean = token.trim();
    const { user } = await this.call(clean, 'users/me');
    if (!user?.id) throw new HttpError(502, 'Victron did not say whose token this is.', 'victron_error');
    const { records = [] } = await this.call(clean, `users/${encodeURIComponent(user.id)}/installations`);
    const sites = records.map(({ idSite, name }) => ({ id: Number(idSite), name: String(name || `Installation ${idSite}`).slice(0, 80) }));
    if (!sites.length) throw new HttpError(409, 'This VRM account has no installations.', 'victron_empty');
    const site = sites.length === 1 ? sites[0] : sites.find(item => item.id === Number(wanted));
    if (!site) return { choose: sites.slice(0, 50) };
    await this.household.update(draft => {
      draft.victron = { site: site.id, name: site.name, token: this.sealer.seal('victron', clean) };
      draft.trips = tripsOf(draft);
      draft.trips.rev += 1;
    });
    this.recent = null;
    return { ok: true, name: site.name };
  }

  async disconnect() {
    await this.household.update(draft => {
      draft.victron = null;
      draft.trips = tripsOf(draft);
      draft.trips.rev += 1;
    });
    this.recent = null;
  }

  async read() {
    const { victron } = await this.household.read();
    if (!victron) throw new HttpError(409, 'Victron is not connected yet.', 'victron_missing');
    // Phones and TVs opened together share one answer.
    if (this.recent?.token !== victron.token || this.now() >= this.recent.until) {
      const token = this.sealer.open('victron', victron.token);
      if (!token) throw new HttpError(409, 'Victron needs to be connected again.', 'victron_refused');
      const promise = this.call(token, `installations/${victron.site}/diagnostics?count=1000`).then(answer => readDiagnostics(answer.records));
      this.recent = { token: victron.token, until: this.now() + FRESH, promise };
      promise.then(reading => this.track(reading)).catch(() => {});
    }
    const { lat, lon, ...reading } = await this.recent.promise;
    return { name: victron.name, ...reading, gps: lat !== null && lon !== null };
  }

  /** A GX device with a GPS receiver can place the rig while every phone is asleep. */
  async track({ lat, lon }) {
    if (lat === null || lon === null || (!lat && !lon)) return;
    const at = this.now();
    const due = value => value.trips?.list.find(trip => trip.started && !trip.ended && at - Date.parse(trip.track.at(-1)?.[2] || 0) >= TRACK_EVERY);
    if (!due(await this.household.read())) return;
    await this.household.update(draft => {
      const trip = due(draft);
      if (!trip) return;
      addPoint(trip, { lat, lon, at });
      draft.trips.rev += 1;
    });
  }
}
