// Google sign-in (authorization code with PKCE) and read-only calendar access. Tokens never leave the server.
import { createHash } from 'node:crypto';
import { HttpError } from './errors.mjs';

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const ENDPOINTS = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  calendar: 'https://www.googleapis.com/calendar/v3/',
  nest: 'https://nestservices.google.com/partnerconnections/',
};
const NEST_SCOPE = 'https://www.googleapis.com/auth/sdm.service';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

/** Google no longer accepts the saved calendar permission, so someone has to connect it again. */
export class ReconnectError extends HttpError {
  constructor() {
    super(409, 'Google Calendar needs to be connected again.', 'calendar_reconnect');
  }
}

/** Google answers 403 for several causes that need different fixes, so say which one it was. */
async function calendarError(response) {
  const { error } = await response.json().catch(() => ({}));
  const reasons = [...(error?.errors || []), ...(error?.details || [])].map(item => item?.reason);
  const is = (...names) => names.some(name => reasons.includes(name));
  if (is('accessNotConfigured', 'SERVICE_DISABLED')) {
    return new HttpError(502, 'The Google Calendar API is turned off in the Google Cloud project. Turn it on, wait a few minutes and try again.', 'calendar_api_off');
  }
  if (is('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) return new ReconnectError();
  if (response.status === 429 || is('rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded')) {
    return new HttpError(502, 'Google Calendar is busy. Try again in a few minutes.', 'google_busy');
  }
  const reason = reasons.find(name => /^\w{1,60}$/.test(name || ''));
  return new HttpError(502, `Google Calendar refused the request (${[response.status, reason].filter(Boolean).join(', ')}).`, 'google_error');
}

export class Google {
  constructor({ clientId, clientSecret, redirectUri, endpoints = ENDPOINTS, request = fetch, now = Date.now }) {
    Object.assign(this, { clientId, clientSecret, redirectUri, endpoints, request, now });
    this.access = null;
  }

  signInUrl({ state, nonce, verifier, calendar }) {
    const url = new URL(this.endpoints.authorize);
    const params = {
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: calendar ? `openid email ${CALENDAR_SCOPE}` : 'openid email profile',
      state,
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      // Google only returns a lasting calendar permission when it asks for consent again.
      prompt: calendar ? 'consent select_account' : 'select_account',
      ...(calendar ? { access_type: 'offline' } : {}),
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.href;
  }

  /** Google's own page for choosing which Nest devices to share. It does not document PKCE, so `state` guards the return. */
  nestUrl({ state, nestProject }) {
    const url = new URL(`${nestProject}/auth`, this.endpoints.nest);
    const params = {
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: NEST_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      state,
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.href;
  }

  /** Returns the lasting Nest permission, or an empty string if it was not granted. */
  async finishNest(code) {
    const answer = await this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri });
    return String(answer.scope || '').split(' ').includes(NEST_SCOPE) ? answer.refresh_token || '' : '';
  }

  async tokenRequest(params) {
    const response = await this.request(this.endpoints.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...params }),
      signal: AbortSignal.timeout(12_000),
    });
    const answer = await response.json().catch(() => ({}));
    if (response.ok) return answer;
    if (answer.error === 'invalid_grant' && params.grant_type === 'refresh_token') throw new ReconnectError();
    throw new HttpError(502, 'Google did not accept the sign-in. Please try again.', 'google_error');
  }

  async finishSignIn({ code, verifier, nonce }) {
    const answer = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: this.redirectUri,
    });
    return {
      person: this.readIdToken(answer.id_token, nonce),
      refreshToken: answer.refresh_token || '',
      hasCalendar: String(answer.scope || '').split(' ').includes(CALENDAR_SCOPE),
    };
  }

  /** The token comes straight from Google over HTTPS, so OpenID Connect lets us check its claims without its signature. */
  readIdToken(token, nonce) {
    let claims;
    try {
      claims = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    } catch {
      throw new HttpError(502, 'Google sent an unreadable sign-in answer.', 'google_error');
    }
    const valid =
      ISSUERS.includes(claims.iss) &&
      claims.aud === this.clientId &&
      claims.exp * 1000 > this.now() &&
      claims.nonce === nonce &&
      claims.email_verified === true &&
      typeof claims.email === 'string';
    if (!valid) throw new HttpError(403, 'Google could not confirm that account.', 'google_error');
    return { email: claims.email.toLowerCase(), name: String(claims.given_name || claims.name || '').slice(0, 40) };
  }

  async accessToken(refreshToken) {
    const saved = this.access;
    if (saved && saved.refreshToken === refreshToken && this.now() < saved.until) return saved.promise;
    const entry = { refreshToken, until: this.now() + 60_000 };
    entry.promise = this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }).then(answer => {
      entry.until = this.now() + (Number(answer.expires_in || 3600) - 120) * 1000;
      return answer.access_token;
    });
    entry.promise.catch(() => {
      if (this.access === entry) this.access = null;
    });
    this.access = entry;
    return entry.promise;
  }

  async calendarRequest(refreshToken, url) {
    return this.request(url, {
      headers: { Authorization: `Bearer ${await this.accessToken(refreshToken)}` },
      signal: AbortSignal.timeout(15_000),
    });
  }

  async calendarPages(refreshToken, path, params) {
    const items = [];
    let pageToken = '';
    do {
      const url = new URL(path, this.endpoints.calendar);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      let response = await this.calendarRequest(refreshToken, url);
      if (response.status === 401) {
        // The access token was ended early. Fetching a new one shows whether the lasting permission is gone too.
        this.access = null;
        response = await this.calendarRequest(refreshToken, url);
      }
      if (!response.ok) throw await calendarError(response);
      const page = await response.json();
      items.push(...(page.items || []));
      pageToken = page.nextPageToken || '';
    } while (pageToken && items.length < 5000);
    return items;
  }

  async calendars(refreshToken) {
    const list = await this.calendarPages(refreshToken, 'users/me/calendarList', { maxResults: 250, minAccessRole: 'reader' });
    return list.map(({ id, summary, primary, selected }) => ({
      id,
      summary: summary || 'Calendar',
      primary: primary === true,
      selected: selected === true,
    }));
  }

  /** Only what the calendar view shows: descriptions, guests, places and links stay out. */
  async events(refreshToken, calendarId, from, to) {
    const list = await this.calendarPages(refreshToken, `calendars/${encodeURIComponent(calendarId)}/events`, {
      timeMin: from,
      timeMax: to,
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: 2500,
    });
    return list
      .filter(event => event.status !== 'cancelled')
      .map(({ id, iCalUID, summary, visibility, start, end }) => ({
        id,
        iCalUID,
        summary: visibility === 'private' ? 'Busy' : summary,
        start,
        end,
      }));
  }

  async revoke(refreshToken) {
    this.access = null;
    await this.request(this.endpoints.revoke, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }),
      signal: AbortSignal.timeout(8000),
    });
  }
}
