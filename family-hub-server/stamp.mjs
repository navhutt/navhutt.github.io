// Renames the public app's saved copy after its files changed. Run it with `npm run stamp` before committing.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stampWorker } from './files.mjs';

const appDir = new URL('../family-hub/', import.meta.url);
const workerFile = new URL('sw.js', appDir);
const isText = name => /\.(css|html|js|webmanifest)$/.test(name);
const text = file => readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');

export function stampPublic() {
  const current = text(workerFile);
  const read = name => (isText(name) ? text : readFileSync)(new URL(`.${name}`, appDir));
  return { current, stamped: stampWorker(current, read) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { current, stamped } = stampPublic();
  if (current !== stamped) writeFileSync(workerFile, stamped);
  console.log(current === stamped ? 'Already up to date.' : 'Stamped family-hub/sw.js.');
}
