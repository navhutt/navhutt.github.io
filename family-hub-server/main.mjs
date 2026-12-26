import http from 'node:http';
import { createApp } from './app.mjs';
import { readConfig } from './config.mjs';
import { Google } from './google.mjs';
import { BlobBackend, FileBackend, Household } from './store.mjs';

const config = readConfig(process.env);
const household = new Household(config.blob ? new BlobBackend(config.blob) : new FileBackend(config.dataFile));
const google = new Google({ ...config.google, redirectUri: `${config.origin}/auth/callback` });
const server = http.createServer(await createApp({ config, household, google }));

server.requestTimeout = 30_000;
server.listen(config.port, config.listenHost, () => console.log(`Family Hub server is listening on port ${config.port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
