// Every request goes through here: who is asking, what they may do, and what they get back.
import { randomInt } from 'node:crypto';
import { applyTripChanges, TripError } from '../road-trip/trip.mjs';
import { Bills } from './bills.mjs';
import { HttpError } from './errors.mjs';
import { loadFiles } from './files.mjs';
import { ReconnectError } from './google.mjs';
import { Nest, readProjectId } from './nest.mjs';
import { PHOTO_BODY_LIMIT, Photos } from './photos.mjs';
import { connectErrorPage, signInPage, tvPage } from './pages.mjs';
import { fingerprint, randomToken } from './secrets.mjs';
import { applyChanges, sharedView } from './state.mjs';
import { TripPhotos, tripsOf } from './trips.mjs';
import { Victron } from './victron.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SESSION_DAYS = { member: 90, display: 365 };
const MAX_SESSIONS = 40;
const PAIR_MINUTES = 10;
const MAX_PAIRINGS = 50;
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ23456789';
const BODY_LIMIT = 200_000;
const EVENT_CACHE = 2 * MINUTE;

class RateLimiter {
  constructor(now) {
    this.now = now;
    this.windows = new Map();
  }

  check(key, limit, period = 10 * MINUTE) {
    const now = this.now();
    if (this.windows.size > 5000) {
      for (const [name, entry] of this.windows) if (entry.until <= now) this.windows.delete(name);
    }
    let entry = this.windows.get(key);
    if (!entry || entry.until <= now) this.windows.set(key, (entry = { count: 0, until: now + period }));
    entry.count += 1;
    if (entry.count > limit) throw new HttpError(429, 'Too many tries. Wait a few minutes and try again.', 'rate_limited');
  }
}

function readCookies(header = '') {
  const cookies = new Map();
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0) cookies.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return cookies;
}

async function readJson(request, limit = BODY_LIMIT) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'That request is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Reported below.
  }
  throw new HttpError(400, 'That is not valid JSON.');
}

function deviceName(userAgent = '') {
  const names = [['iPhone', 'iPhone'], ['iPad', 'iPad'], ['Android', 'Android device'], ['Macintosh', 'Mac'], ['Windows', 'Windows PC']];
  return names.find(([mark]) => userAgent.includes(mark))?.[1] || 'Browser';
}

export async function createApp({ config, household, google, photoStorage, now = Date.now, log = console, createAdapter, victronRequest }) {
  const { files, page, homePage, tripPage } = await loadFiles(config.appDir);
  const nest = new Nest({ household, sealer: config.sealer, google, now, log, createAdapter });
  const bills = new Bills({ household, sealer: config.sealer, google, now, log });
  const photos = new Photos(household, photoStorage);
  const tripPhotos = new TripPhotos(household, photoStorage);
  const victron = new Victron({ household, sealer: config.sealer, now, request: victronRequest });
  const limiter = new RateLimiter(now);
  const pairings = new Map();
  const eventCache = new Map();

  const baseHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    ...(config.secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  };
  const policy = (scripts = []) =>
    [
      "default-src 'self'",
      `script-src ${["'self'", ...scripts].join(' ')}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "object-src 'none'",
    ].join('; ');

  // The __Host- prefix makes browsers refuse these cookies unless they are secure and belong to this exact address.
  const cookieName = name => (config.secure ? `__Host-hub-${name}` : `hub-${name}`);
  const cookie = (name, value, seconds) =>
    `${cookieName(name)}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${config.secure ? '; Secure' : ''}`;

  function send(response, status, body, headers = {}) {
    response.writeHead(status, { ...baseHeaders, 'Cache-Control': 'no-store', 'Content-Security-Policy': policy(), ...headers });
    response.end(body);
  }
  const sendJson = (response, status, value, headers = {}) =>
    send(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  const sendHtml = (response, status, html, headers = {}) =>
    send(response, status, html, { 'Content-Type': 'text/html; charset=utf-8', ...headers });
  const redirect = (response, location, cookies = []) =>
    send(response, 302, '', { Location: location, 'Set-Cookie': cookies });

  function sendFile(request, response, file, headers = {}) {
    const shared = { 'Content-Type': file.type, ETag: file.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding', ...headers };
    if (request.headers['if-none-match'] === file.etag) return send(response, 304, undefined, shared);
    const zipped = file.zipped && /\bgzip\b/.test(request.headers['accept-encoding'] || '');
    const body = zipped ? file.zipped : file.content;
    return send(response, 200, body, { ...shared, 'Content-Length': body.length, ...(zipped ? { 'Content-Encoding': 'gzip' } : {}) });
  }

  function visitor(request) {
    const forwarded = config.behindAppService && request.headers['x-forwarded-for'];
    if (!forwarded) return request.socket.remoteAddress || 'unknown';
    return forwarded.split(',').at(-1).trim().replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1');
  }

  const isActive = session => session.expires > now() && (session.role === 'display' || config.members.has(session.email));

  /** Finds the signed-in session, and extends it at most once a day. */
  async function identify(request, response) {
    const token = readCookies(request.headers.cookie).get(cookieName('session'));
    if (!token) return null;
    const hash = fingerprint(token);
    const session = (await household.read()).sessions.find(entry => entry.hash === hash);
    if (!session || !isActive(session)) return null;
    if (now() - session.seen > DAY) {
      const lifetime = SESSION_DAYS[session.role] * DAY;
      await household.update(draft => {
        const entry = draft.sessions.find(item => item.hash === hash);
        if (entry) Object.assign(entry, { seen: now(), expires: now() + lifetime });
      });
      response.setHeader('Set-Cookie', cookie('session', token, lifetime / 1000));
    }
    return session;
  }

  async function createSession(details) {
    const token = randomToken();
    const lifetime = SESSION_DAYS[details.role] * DAY;
    const session = { ...details, hash: fingerprint(token), created: now(), seen: now(), expires: now() + lifetime };
    await household.update(draft => {
      draft.sessions = [...draft.sessions.filter(isActive).slice(1 - MAX_SESSIONS), session];
    });
    return cookie('session', token, lifetime / 1000);
  }

  const memberOnly = session => {
    if (session.role !== 'member') throw new HttpError(403, 'Use a phone to change this.', 'display_only');
  };

  function describe(value, session) {
    const names = value.sessions.filter(entry => entry.role === 'member' && isActive(entry)).map(entry => entry.name);
    return {
      rev: value.rev,
      me: { role: session.role, name: session.name, email: session.email || '' },
      people: [...new Set(names.filter(Boolean))],
      shared: sharedView(value),
      calendar: value.calendar && {
        email: value.calendar.email,
        selected: value.calendar.selected,
        needsReconnect: value.calendar.needsReconnect === true,
      },
      bills: value.mail ? { email: value.mail.email, needsReconnect: value.mail.needsReconnect === true } : null,
      photos: value.photos || [],
      nest: Boolean(value.nest),
    };
  }

  function describeTrips(value, session) {
    const { rev, list } = tripsOf(value);
    return {
      rev,
      me: { role: session.role, name: session.name },
      trips: list,
      power: value.victron ? { name: value.victron.name } : null,
    };
  }

  async function withCalendar(work) {
    const { calendar } = await household.read();
    if (!calendar) throw new HttpError(409, 'Google Calendar is not connected yet.', 'calendar_missing');
    if (calendar.needsReconnect) throw new ReconnectError();
    const refreshToken = config.sealer.open('calendar', calendar.token);
    try {
      if (!refreshToken) throw new ReconnectError();
      return await work(refreshToken, calendar);
    } catch (error) {
      if (error instanceof ReconnectError) {
        await household.update(draft => {
          if (draft.calendar?.token !== calendar.token) return;
          draft.calendar.needsReconnect = true;
          draft.rev += 1;
        });
      }
      throw error;
    }
  }

  function calendarEvents(id, from, to) {
    const start = new Date(from);
    const end = new Date(to);
    const span = end - start;
    if (!id || !(span > 0 && span <= 45 * DAY)) throw new HttpError(400, 'Choose a calendar and up to 45 days.');
    return withCalendar((refreshToken, calendar) => {
      const key = JSON.stringify([calendar.token, id, start, end]);
      const saved = eventCache.get(key);
      if (saved && saved.until > now()) return saved.promise;
      const promise = google.events(refreshToken, id, start.toISOString(), end.toISOString());
      eventCache.set(key, { promise, until: now() + EVENT_CACHE });
      promise.catch(() => eventCache.delete(key));
      if (eventCache.size > 100) eventCache.delete(eventCache.keys().next().value);
      return promise;
    });
  }

  async function startSignIn(request, response, session, url) {
    limiter.check(`auth:${visitor(request)}`, 30);
    const calendar = url.searchParams.get('for') === 'calendar';
    const mail = url.searchParams.get('for') === 'bills';
    const nestProject = url.searchParams.get('for') === 'nest' ? readProjectId(url.searchParams.get('project')) : '';
    if ((calendar || mail || nestProject) && session?.role !== 'member') return redirect(response, '/');
    const attempt = {
      trip: url.searchParams.get('for') === 'trip',
      state: randomToken(),
      nonce: randomToken(),
      verifier: randomToken(),
      calendar,
      mail,
      nestProject,
      until: now() + 15 * MINUTE,
    };
    return redirect(response, nestProject ? google.nestUrl(attempt) : google.signInUrl(attempt), [cookie('oauth', config.sealer.seal('oauth', attempt), 900)]);
  }

  async function finishNest(response, session, project, code, clear) {
    const headers = { 'Set-Cookie': clear };
    if (session?.role !== 'member') return sendHtml(response, 403, signInPage('Sign in first, then connect Nest.'), headers);
    try {
      const refreshToken = code && (await google.finishNest(code));
      if (!refreshToken) throw new HttpError(403, 'Google did not give access to your Nest devices.');
      await nest.connect(project, refreshToken);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return sendHtml(response, 502, connectErrorPage('Nest', `/auth/google?for=nest&project=${project}`, error.message), headers);
    }
    return redirect(response, '/smart-home', [clear]);
  }

  async function finishBills(response, session, attempt, code, clear) {
    const headers = { 'Set-Cookie': clear };
    if (session?.role !== 'member') return sendHtml(response, 403, signInPage('Sign in first, then connect the bill email.'), headers);
    try {
      const result = code && (await google.finishSignIn({ code, verifier: attempt.verifier, nonce: attempt.nonce }));
      if (!result?.hasMail || !result.refreshToken) throw new HttpError(403, 'Google did not give access to read bill emails.');
      const added = await bills.connect(result.person.email, result.refreshToken);
      return redirect(response, `/?bills=${added}`, [clear]);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return sendHtml(response, 502, connectErrorPage('Bill email', '/auth/google?for=bills', error.message), headers);
    }
  }

  async function finishSignIn(request, response, session, url) {
    limiter.check(`auth:${visitor(request)}`, 30);
    const clear = cookie('oauth', '', 0);
    const refuse = message => sendHtml(response, 403, signInPage(message), { 'Set-Cookie': clear });
    const attempt = config.sealer.open('oauth', readCookies(request.headers.cookie).get(cookieName('oauth')) || '');
    if (!attempt || attempt.until < now() || attempt.state !== url.searchParams.get('state')) {
      return refuse('That sign-in took too long or was started somewhere else. Please try again.');
    }
    const code = url.searchParams.get('code');
    if (attempt.nestProject) return finishNest(response, session, attempt.nestProject, code, clear);
    if (attempt.mail) return finishBills(response, session, attempt, code, clear);
    if (!code) return attempt.calendar ? redirect(response, '/?calendar=refused', [clear]) : refuse('Google sign-in was cancelled.');

    let result;
    let calendars = [];
    try {
      result = await google.finishSignIn({ code, verifier: attempt.verifier, nonce: attempt.nonce });
      if (attempt.calendar && result.hasCalendar && result.refreshToken) calendars = await google.calendars(result.refreshToken);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return attempt.calendar && session
        ? sendHtml(response, 502, connectErrorPage('Calendar', '/auth/google?for=calendar', error.message), { 'Set-Cookie': clear })
        : refuse(error.message);
    }

    if (attempt.calendar) {
      // The calendar can belong to another account, such as a shared family one, but only a signed-in member may add it.
      if (session?.role !== 'member') return refuse('Sign in first, then connect the calendar.');
      if (!result.hasCalendar || !result.refreshToken) return redirect(response, '/?calendar=refused', [clear]);
      const preferred = calendars.filter(item => item.primary || item.selected);
      await household.update(draft => {
        const known = draft.calendar?.email === result.person.email ? draft.calendar.selected : null;
        draft.calendar = {
          email: result.person.email,
          token: config.sealer.seal('calendar', result.refreshToken),
          selected: known || (preferred.length ? preferred : calendars.slice(0, 1)).map(item => item.id),
        };
        draft.rev += 1;
      });
      return redirect(response, '/', [clear]);
    }

    if (!config.members.has(result.person.email)) return refuse('That Google account is not on this household’s list.');
    const signedIn = await createSession({ role: 'member', ...result.person, label: deviceName(request.headers['user-agent']) });
    return redirect(response, attempt.trip ? '/road-trip' : '/', [clear, signedIn]);
  }

  function livePairing(match) {
    for (const [code, entry] of pairings) {
      if (entry.until <= now()) pairings.delete(code);
      else if (match(code, entry)) return [code, entry];
    }
    return null;
  }

  function startPairing(request, response) {
    limiter.check(`pair:${visitor(request)}`, 20);
    livePairing(() => false);
    if (pairings.size >= MAX_PAIRINGS) throw new HttpError(503, 'Too many TVs are waiting. Try again in a few minutes.');
    const code = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    // The code only names this TV. The TV's own secret is what later proves it is the one that was approved.
    const secret = randomToken();
    pairings.set(code, { hash: fingerprint(secret), until: now() + PAIR_MINUTES * MINUTE, approved: null });
    sendJson(response, 200, { code }, { 'Set-Cookie': cookie('pair', secret, PAIR_MINUTES * 60) });
  }

  async function pollPairing(request, response) {
    const hash = fingerprint(readCookies(request.headers.cookie).get(cookieName('pair')) || '');
    const found = livePairing((code, entry) => entry.hash === hash);
    if (!found) return sendJson(response, 200, { status: 'expired' });
    const [code, { approved }] = found;
    if (!approved) return sendJson(response, 200, { status: 'waiting' });
    pairings.delete(code);
    const session = await createSession({ role: 'display', name: approved.name, email: '', label: 'TV' });
    return sendJson(response, 200, { status: 'approved' }, { 'Set-Cookie': [session, cookie('pair', '', 0)] });
  }

  function approvePairing(session, input) {
    limiter.check(`approve:${session.hash}`, 10);
    const code = String(input.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const found = livePairing(candidate => candidate === code);
    if (!found || found[1].approved) throw new HttpError(404, 'That code is not active. Check the TV for a new one.', 'unknown_code');
    found[1].approved = { name: 'TV' };
    return { ok: true };
  }

  const reads = {
    async '/api/state'(session, url) {
      const value = await household.read();
      bills.checkSoon(value.mail);
      return url.searchParams.get('rev') === String(value.rev) ? null : describe(value, session);
    },
    async '/api/road-trip'(session, url) {
      const value = await household.read();
      return url.searchParams.get('rev') === String(tripsOf(value).rev) ? null : describeTrips(value, session);
    },
    async '/api/road-trip/power'() {
      return victron.read();
    },
    async '/api/calendars'() {
      return withCalendar(async (refreshToken, { selected }) => {
        const calendars = await google.calendars(refreshToken);
        return { items: calendars.map(({ id, summary }) => ({ id, summary, selected: selected.includes(id) })) };
      });
    },
    async '/api/events'(session, url) {
      const query = name => url.searchParams.get(name) || '';
      return { items: await calendarEvents(query('calendar'), query('from'), query('to')) };
    },
    async '/api/home/devices'(session) {
      memberOnly(session);
      return { devices: await nest.thermostats() };
    },
    async '/api/devices'(session) {
      memberOnly(session);
      const { sessions } = await household.read();
      return {
        items: sessions.filter(isActive).map(({ hash, role, name, label, seen }) => ({
          id: hash.slice(0, 16),
          role,
          name,
          label,
          seen,
          current: hash === session.hash,
        })),
      };
    },
  };

  const writes = {
    async '/api/changes'(session, input) {
      return household.update(draft => {
        const refused = applyChanges(draft, input.changes, session);
        return { ...describe(draft, session), refused };
      });
    },
    async '/api/road-trip/changes'(session, input) {
      memberOnly(session);
      let gone = [];
      const answer = await household.update(draft => {
        const before = tripPhotos.names(draft);
        draft.trips = tripsOf(draft);
        const refused = applyTripChanges(draft.trips, input.changes, session);
        const after = new Set(tripPhotos.names(draft));
        gone = before.filter(name => !after.has(name));
        return { ...describeTrips(draft, session), refused };
      });
      // Deleting a trip also deletes its photos.
      for (const id of gone) await tripPhotos.erase(id);
      return answer;
    },
    async '/api/road-trip/power/connect'(session, input) {
      memberOnly(session);
      limiter.check(`victron:${session.hash}`, 10);
      return victron.connect(input.token, input.site);
    },
    async '/api/road-trip/power/disconnect'(session) {
      memberOnly(session);
      await victron.disconnect();
      return { ok: true };
    },
    async '/api/road-trip/photos/remove'(session, input) {
      memberOnly(session);
      return tripPhotos.remove(input.trip, input.id);
    },
    async '/api/calendars'(session, input) {
      memberOnly(session);
      const ids = input.selected;
      if (!Array.isArray(ids) || ids.length > 50 || !ids.every(id => typeof id === 'string' && id.length <= 300)) {
        throw new HttpError(400, 'Choose up to 50 calendars.');
      }
      await household.update(draft => {
        if (!draft.calendar) throw new HttpError(409, 'Google Calendar is not connected yet.', 'calendar_missing');
        draft.calendar.selected = [...new Set(ids)];
        draft.rev += 1;
      });
      return { ok: true };
    },
    async '/api/calendars/disconnect'(session) {
      memberOnly(session);
      const { calendar, mail } = await household.read();
      const refreshToken = calendar && config.sealer.open('calendar', calendar.token);
      await household.update(draft => {
        draft.calendar = null;
        draft.rev += 1;
      });
      eventCache.clear();
      // Google ends every permission of an account at once. When it also gives the bill emails, only the saved copy is deleted.
      if (refreshToken && mail?.email !== calendar.email) await google.revoke(refreshToken).catch(() => log.error('Google did not confirm the calendar was disconnected'));
      return { ok: true };
    },
    async '/api/bills/check'(session) {
      memberOnly(session);
      limiter.check(`bills:${session.hash}`, 10);
      return { added: await bills.check() };
    },
    async '/api/bills/disconnect'(session) {
      memberOnly(session);
      await bills.disconnect();
      return { ok: true };
    },
    async '/api/home/thermostat'(session, input) {
      memberOnly(session);
      limiter.check(`thermostat:${session.hash}`, 20);
      return nest.setThermostat(input);
    },
    async '/api/home/disconnect'(session) {
      memberOnly(session);
      await nest.disconnect();
      return { ok: true };
    },
    async '/api/photos/remove'(session, input) {
      memberOnly(session);
      return photos.remove(input.id);
    },
    async '/api/devices/remove'(session, input) {
      memberOnly(session);
      await household.update(draft => {
        draft.sessions = draft.sessions.filter(entry => entry.hash.slice(0, 16) !== input.id);
      });
      return { ok: true };
    },
    async '/api/pair/approve'(session, input) {
      memberOnly(session);
      return approvePairing(session, input);
    },
  };

  async function handlePost(request, response, url) {
    // Browsers attach the session cookie on their own, so a write must also prove it came from this site.
    if (request.headers.origin !== config.origin) throw new HttpError(403, 'That request came from another site.');
    // Photos are the one large upload, so the server checks who is asking before it reads one.
    if (url.pathname === '/api/photos/add' || url.pathname === '/api/road-trip/photos/add') {
      const session = await identify(request, response);
      if (!session) throw new HttpError(401, 'Please sign in again.', 'signed_out');
      memberOnly(session);
      limiter.check(`photos:${session.hash}`, 40);
      const upload = await readJson(request, PHOTO_BODY_LIMIT);
      return sendJson(response, 200, await (url.pathname === '/api/photos/add' ? photos.add(upload) : tripPhotos.add(upload, session)));
    }
    const input = await readJson(request);
    if (url.pathname === '/api/pair/start') return startPairing(request, response);
    if (url.pathname === '/api/pair/poll') return pollPairing(request, response);

    const session = await identify(request, response);
    if (!session) throw new HttpError(401, 'Please sign in again.', 'signed_out');
    if (url.pathname === '/api/sign-out') {
      await household.update(draft => {
        draft.sessions = draft.sessions.filter(entry => entry.hash !== session.hash);
      });
      return sendJson(response, 200, { ok: true }, { 'Set-Cookie': cookie('session', '', 0) });
    }
    if (!Object.hasOwn(writes, url.pathname)) throw new HttpError(404, 'Not found.');
    return sendJson(response, 200, await writes[url.pathname](session, input));
  }

  async function handleGet(request, response, url) {
    const path = url.pathname;
    const file = files.get(path);
    // The Road Trip worker lives one level below the page it looks after, so the server has to allow that.
    if (file) return sendFile(request, response, file, path === '/road-trip/sw.js' ? { 'Service-Worker-Allowed': '/road-trip' } : {});

    const session = await identify(request, response);
    if (path === '/' || path === '/index.html') {
      // Answering with 401 instead of a redirect keeps the app's offline copy from being replaced by this page.
      if (!session) return sendHtml(response, 401, signInPage());
      return sendFile(request, response, page, { 'Content-Security-Policy': policy(page.scripts) });
    }
    if (path === '/road-trip/') return redirect(response, '/road-trip');
    if (path === '/road-trip') {
      if (!session) return sendHtml(response, 401, signInPage('', 'trip'));
      // The one page that may ask a phone where it is.
      return sendFile(request, response, tripPage, {
        'Content-Security-Policy': policy(tripPage.scripts),
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self)',
      });
    }
    if (path.startsWith('/photos/') || path.startsWith('/trip-photos/')) {
      if (!session) throw new HttpError(401, 'Please sign in again.', 'signed_out');
      const [, folder, name] = path.split('/');
      const photo = await (folder === 'photos' ? photos : tripPhotos).find(name, request.headers['if-none-match']);
      if (!photo) throw new HttpError(404, 'Not found.');
      return sendFile(request, response, photo, { 'Cache-Control': 'private, no-cache' });
    }
    if (path === '/smart-home') {
      if (session?.role !== 'member') return redirect(response, '/');
      return sendFile(request, response, homePage, { 'Content-Security-Policy': policy(homePage.scripts) });
    }
    if (path === '/tv') return session ? redirect(response, '/?view=tv&theme=auto') : sendHtml(response, 200, tvPage(config.origin));
    if (path === '/auth/google') return startSignIn(request, response, session, url);
    if (path === '/auth/callback') return finishSignIn(request, response, session, url);
    if (!Object.hasOwn(reads, path)) throw new HttpError(404, 'Not found.');
    if (!session) throw new HttpError(401, 'Please sign in again.', 'signed_out');
    const answer = await reads[path](session, url);
    return answer ? sendJson(response, 200, answer) : send(response, 204);
  }

  return async function handle(request, response) {
    try {
      const url = new URL(request.url, config.origin);
      if (url.pathname === '/healthz') return send(response, 200, 'ok', { 'Content-Type': 'text/plain' });
      if (request.headers.host !== config.host) throw new HttpError(421, 'Unknown address.');
      if (request.method === 'GET') return await handleGet(request, response, url);
      if (request.method === 'POST') return await handlePost(request, response, url);
      throw new HttpError(405, 'Not allowed.');
    } catch (reason) {
      const error = reason instanceof TripError ? new HttpError(400, reason.message, 'invalid_change') : reason;
      const known = error instanceof HttpError;
      // Log the kind of failure only. Requests can hold family data and sign-in codes.
      if (!known) log.error(`Request failed: ${error.name}: ${error.message}`);
      if (response.headersSent) return response.destroy();
      return sendJson(response, known ? error.status : 500, {
        error: known ? error.message : 'Something went wrong. Please try again.',
        code: known ? error.code : 'server_error',
      });
    }
  };
}
