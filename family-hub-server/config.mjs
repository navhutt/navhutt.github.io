import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sealer } from './secrets.mjs';

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

/** Reads the settings, and refuses to start on anything that would leave the household open. */
export function readConfig(env) {
  const need = name => {
    if (!env[name]) throw Error(`Missing setting ${name}`);
    return env[name];
  };

  const origin = new URL(need('HUB_ORIGIN'));
  const local = LOOPBACK.includes(origin.hostname);
  if (origin.href !== `${origin.origin}/`) throw Error('HUB_ORIGIN must be an address only, without a path');
  if (origin.protocol !== 'https:' && !local) throw Error('HUB_ORIGIN must use https');

  const members = need('HUB_MEMBERS').split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
  if (!members.length || !members.every(email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw Error('HUB_MEMBERS must list the family Google addresses, separated by commas');
  }

  // Shipping emails say "today" and "tomorrow", which depends on where the household is.
  const timeZone = env.HUB_TIME_ZONE || 'America/Chicago';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw Error('HUB_TIME_ZONE must be a time zone name, such as America/Chicago');
  }

  const blobUrl = env.HUB_BLOB_URL || '';
  if (!blobUrl && !local) throw Error('Missing setting HUB_BLOB_URL');

  return {
    origin: origin.origin,
    host: origin.host,
    secure: origin.protocol === 'https:',
    listenHost: env.HOST || (local ? '127.0.0.1' : '0.0.0.0'),
    port: Number(env.PORT || 8080),
    // App Service adds the visitor's address as the last X-Forwarded-For entry. Elsewhere the header is not trusted.
    behindAppService: Boolean(env.WEBSITE_SITE_NAME),
    members: new Set(members),
    timeZone,
    google: { clientId: need('GOOGLE_CLIENT_ID'), clientSecret: need('GOOGLE_CLIENT_SECRET') },
    sealer: new Sealer(need('HUB_SECRET')),
    blob: blobUrl && { url: blobUrl, identityEndpoint: need('IDENTITY_ENDPOINT'), identityHeader: need('IDENTITY_HEADER') },
    dataFile: env.HUB_DATA_FILE || fileURLToPath(new URL('./.data/household.json', import.meta.url)),
    appDir: path.resolve(env.HUB_APP_DIR || fileURLToPath(new URL('../family-hub/', import.meta.url))),
  };
}
