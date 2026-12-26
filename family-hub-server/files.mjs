// Serves the public Family Hub app, switched from its demo to this household's private data.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const compress = promisify(gzip);
const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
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

/** Adds the private files to the app's offline copy. Without them, an offline reopen would show the public demo. */
export function privateWorker(source) {
  return replaceOnce(source, 'const FILES = [PAGE,', "const FILES = [PAGE, './live.js', './live.css',");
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
    zipped: type === 'image/png' ? null : await compress(content),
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
  files.delete('/index.html');
  files.set('/sw.js', await asset(privateWorker(await readFile(path.join(appDir, 'sw.js'), 'utf8')), TYPES['.js']));
  return { files, page, homePage };
}
