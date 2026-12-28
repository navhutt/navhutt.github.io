// Serves the public Family Hub app, switched from its demo to this household's private data.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const compress = promisify(gzip);
const CACHE_NAME = /const CACHE = '[^']*'/;
const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function replaceOnce(source, pattern, replacement) {
  if (source.split(pattern).length !== 2) throw Error(`Family Hub changed: expected to find ${pattern} once`);
  return source.replace(pattern, () => replacement);
}

/** Turns the demo page into the private one. Fails at startup if the page no longer fits. */
export function privatePage(html) {
  const clientId = html.match(/GOOGLE_CLIENT_ID='[^']*'/)?.[0];
  if (!clientId) throw Error('Family Hub changed: GOOGLE_CLIENT_ID not found');
  // Without a client ID, the page never starts its own browser-side Google sign-in.
  const page = replaceOnce(html, clientId, "GOOGLE_CLIENT_ID=''");
  return replaceOnce(
    page,
    '<script src="./pebble.js',
    '<link rel="stylesheet" href="./live.css"><script src="./live.js"></script>\n<script src="./pebble.js',
  );
}

/** Adds the private files to the app's saved copy. Without them, a reopen would show the public demo. */
export function privateWorker(source) {
  return replaceOnce(source, 'const FILES = [PAGE,', "const FILES = [PAGE, './live.js', './live.css',");
}

/** The files the worker saves, by their address on the server. */
export function savedFiles(worker) {
  const list = worker.match(/const FILES = \[([^\]]*)\]/)?.[1];
  if (!list) throw Error('Family Hub changed: FILES not found in sw.js');
  return ['/index.html', ...[...list.matchAll(/'\.(\/[^'?]*)[^']*'/g)].map(([, name]) => name)];
}

/** Names the saved copy after its contents, so phones fetch a new copy exactly when something in it changed. */
export function stampWorker(worker, read) {
  const hash = createHash('sha256').update(worker.replace(CACHE_NAME, ''));
  for (const name of savedFiles(worker)) hash.update(name).update(read(name));
  if (!CACHE_NAME.test(worker)) throw Error('Family Hub changed: CACHE not found in sw.js');
  return worker.replace(CACHE_NAME, `const CACHE = 'family-hub-${hash.digest('hex').slice(0, 12)}'`);
}

/** Turns the Home Control demo into the household's thermostat page. */
export function privateHomePage(html) {
  return [
    ['data-mode="demo"', 'data-mode="live"'],
    ["fetch('/api/'+path", "fetch('/api/home/'+path"],
    ['https://navhutt.github.io/family-hub/', '/'],
    ['Thermostats and cameras, together.', 'Your thermostat, for everyone at home.'],
    ['</head>', '<link rel="stylesheet" href="/home.css">\n</head>'],
  ].reduce((page, [from, to]) => replaceOnce(page, from, to), html);
}

/** Turns the Road Trip demo into the household's own. It is served without a final slash, so its files need full addresses. */
export function privateTripPage(html) {
  return replaceOnce(html, 'data-mode="demo"', 'data-mode="live"').replaceAll('="./', '="/road-trip/');
}

/** Lets the page's own inline scripts run, and no others. */
export function scriptHashes(html) {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    ([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`,
  );
}

async function asset(body, type) {
  const content = Buffer.from(body);
  return {
    content,
    zipped: /^(image|font)\//.test(type) ? null : await compress(content),
    type,
    etag: `"${createHash('sha256').update(content).digest('base64url').slice(0, 27)}"`,
  };
}

async function readFolder(folder, prefix, files) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const type = TYPES[path.extname(entry.name)];
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) await readFolder(full, `${prefix}${entry.name}/`, files);
    else if (entry.isFile() && type) files.set(prefix + entry.name, await asset(await readFile(full), type));
  }
}

async function readPage(file, adapt) {
  // Git for Windows can package files with CRLF line endings. Browsers read those as LF before checking a script's hash.
  const html = adapt((await readFile(file, 'utf8')).replace(/\r\n?/g, '\n'));
  return { ...(await asset(html, TYPES['.html'])), scripts: scriptHashes(html) };
}

/** Reads every file once at startup, so a request can only ever reach a file on this list. */
export async function loadFiles(appDir) {
  const files = new Map();
  await readFolder(appDir, '/', files);
  await readFolder(fileURLToPath(new URL('./public/', import.meta.url)), '/', files);
  const page = await readPage(path.join(appDir, 'index.html'), privatePage);
  const homePage = await readPage(fileURLToPath(new URL('../smart-home/index.html', import.meta.url)), privateHomePage);
  const tripDir = fileURLToPath(new URL('../road-trip/', import.meta.url));
  await readFolder(tripDir, '/road-trip/', files);
  const tripPage = await readPage(path.join(tripDir, 'index.html'), privateTripPage);
  files.delete('/road-trip/index.html');
  const swap = async (name, from, to) => {
    const file = files.get(name);
    files.set(name, await asset(replaceOnce(file.content.toString('utf8'), from, to), file.type));
  };
  // A slash at the end would make the Family Hub's own worker answer with the Family Hub page.
  await swap('/road-trip/sw.js', "const PAGE = './'", "const PAGE = '/road-trip'");
  await swap('/road-trip/manifest.webmanifest', '"start_url": "./"', '"start_url": "/road-trip"');
  await swap('/road-trip/manifest.webmanifest', '"scope": "./"', '"scope": "/road-trip"');
  files.delete('/index.html');
  const worker = privateWorker(await readFile(path.join(appDir, 'sw.js'), 'utf8'));
  const read = name => (name === '/index.html' ? page : files.get(name)).content;
  files.set('/sw.js', await asset(stampWorker(worker, read), TYPES['.js']));
  return { files, page, homePage, tripPage };
}
