import http from 'node:http';
import path from 'node:path';
import { createApp } from './app.mjs';
import { readConfig } from './config.mjs';
import { Google } from './google.mjs';
import { PhotoBlobs, PhotoFolder } from './photos.mjs';
import { BlobBackend, FileBackend, Household } from './store.mjs';

const config = readConfig(process.env);
const record = config.blob ? new BlobBackend(config.blob) : new FileBackend(config.dataFile);
const household = new Household(record);
const photoStorage = config.blob ? new PhotoBlobs(record) : new PhotoFolder(path.join(path.dirname(config.dataFile), 'photos'));
const google = new Google({ ...config.google, redirectUri: `${config.origin}/auth/callback` });
const server = http.createServer(await createApp({ config, household, google, photoStorage }));

server.requestTimeout = 30_000;
server.listen(config.port, config.listenHost, () => console.log(`Family Hub server is listening on port ${config.port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
