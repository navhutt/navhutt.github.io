// Keeps the household record in one JSON document: an Azure blob when hosted, a local file for development.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newHousehold } from './state.mjs';

const BLOB_API = '2023-11-03';

/** Thrown when another writer saved first. */
export class ConflictError extends Error {}

export class FileBackend {
  constructor(file) {
    this.file = file;
  }

  async read() {
    try {
      const body = await readFile(this.file, 'utf8');
      return { body, etag: createHash('sha256').update(body).digest('hex') };
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async write(body, etag) {
    const current = await this.read();
    if ((current?.etag ?? null) !== etag) throw new ConflictError();
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, body, { mode: 0o600 });
    await rename(temporary, this.file);
    return createHash('sha256').update(body).digest('hex');
  }
}

/** Signs in with the web app's managed identity, so there is no storage key to leak. */
export class BlobBackend {
  constructor({ url, identityEndpoint, identityHeader, request = fetch }) {
    this.url = url;
    this.identityEndpoint = identityEndpoint;
    this.identityHeader = identityHeader;
    this.request = request;
    this.token = '';
    this.tokenUntil = 0;
  }

  async authorization() {
    if (Date.now() < this.tokenUntil) return `Bearer ${this.token}`;
    const url = new URL(this.identityEndpoint);
    url.searchParams.set('resource', 'https://storage.azure.com/');
    url.searchParams.set('api-version', '2019-08-01');
    const response = await this.request(url, {
      headers: { 'X-IDENTITY-HEADER': this.identityHeader },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw Error(`Managed identity sign-in failed (${response.status})`);
    const { access_token: token, expires_on: expiresOn } = await response.json();
    this.token = token;
    this.tokenUntil = Number(expiresOn) * 1000 - 5 * 60_000;
    return `Bearer ${token}`;
  }

  async call(method, headers = {}, body, url = this.url) {
    return this.request(url, {
      method,
      body,
      headers: { ...headers, Authorization: await this.authorization(), 'x-ms-version': BLOB_API },
      signal: AbortSignal.timeout(15_000),
    });
  }

  async read() {
    const response = await this.call('GET');
    // Only a missing document means a new household. A missing container or denied access must stop the
    // server from starting an empty record over existing data.
    if (response.status === 404 && response.headers.get('x-ms-error-code') === 'BlobNotFound') return null;
    if (!response.ok) throw Error(`Storage read failed (${response.status})`);
    return { body: await response.text(), etag: response.headers.get('etag') };
  }

  async write(body, etag) {
    const guard = etag ? { 'If-Match': etag } : { 'If-None-Match': '*' };
    const headers = { ...guard, 'Content-Type': 'application/json', 'x-ms-blob-type': 'BlockBlob' };
    const response = await this.call('PUT', headers, body);
    if (response.status === 412 || response.status === 409) throw new ConflictError();
    if (!response.ok) throw Error(`Storage write failed (${response.status})`);
    return response.headers.get('etag');
  }
}

export class Household {
  constructor(backend, { now = Date.now, maxAge = 60_000 } = {}) {
    this.backend = backend;
    this.now = now;
    this.maxAge = maxAge;
    this.current = null;
    this.queue = Promise.resolve();
  }

  async load() {
    const saved = await this.backend.read();
    this.current = {
      value: saved ? JSON.parse(saved.body) : newHousehold(),
      etag: saved?.etag ?? null,
      at: this.now(),
    };
  }

  enqueue(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  /** The current record. Treat it as read-only. */
  async read() {
    if (!this.current || this.now() - this.current.at > this.maxAge) {
      await this.enqueue(async () => {
        if (!this.current || this.now() - this.current.at > this.maxAge) await this.load();
      });
    }
    return this.current.value;
  }

  /** Runs `change` on a copy and saves it. Reruns it on the newest record if another writer got there first. */
  update(change) {
    return this.enqueue(async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (!this.current) await this.load();
        const draft = structuredClone(this.current.value);
        const result = change(draft);
        try {
          const etag = await this.backend.write(JSON.stringify(draft), this.current.etag);
          this.current = { value: draft, etag, at: this.now() };
          return result;
        } catch (error) {
          this.current = null;
          if (!(error instanceof ConflictError)) throw error;
        }
      }
      throw Error('The household record is busy');
    });
  }
}
