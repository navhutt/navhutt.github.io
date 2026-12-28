// The household's own photos: small JPEG files kept beside the household record, and shown only to signed-in devices.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from './errors.mjs';
import { randomToken } from './secrets.mjs';

const MAX_PHOTOS = 30;
const MAX_BYTES = { full: 2_500_000, small: 200_000 };
const MEMORY = 30_000_000;
/** Base64 makes a file a third larger. */
export const PHOTO_BODY_LIMIT = Math.ceil(((MAX_BYTES.full + MAX_BYTES.small) * 4) / 3) + 1000;

const refuse = message => new HttpError(400, message, 'invalid_photo');

/** Checks that a file is a JPEG, and drops everything but the picture and its colors: no place, time or camera. */
export function cleanJpeg(file) {
  if (file.length < 4 || file.readUInt16BE(0) !== 0xffd8) throw refuse('That is not a JPEG photo.');
  const kept = [file.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= file.length) {
    const marker = file.readUInt16BE(at);
    if (marker === 0xffda) return Buffer.concat([...kept, file.subarray(at)]);
    const end = at + 2 + file.readUInt16BE(at + 2);
    if (marker < 0xffc0 || end > file.length || end < at + 4) break;
    const details = (marker >= 0xffe1 && marker <= 0xffef && marker !== 0xffe2) || marker === 0xfffe;
    if (!details) kept.push(file.subarray(at, end));
    at = end;
  }
  throw refuse('That photo is damaged.');
}

export function readUpload(value, size) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw refuse('That photo did not arrive whole.');
  const file = cleanJpeg(Buffer.from(value, 'base64'));
  if (file.length > MAX_BYTES[size]) throw new HttpError(413, 'That photo is too large.');
  return file;
}

export class PhotoFolder {
  constructor(folder) {
    this.folder = folder;
  }

  async read(name) {
    return readFile(path.join(this.folder, name));
  }

  async write(name, content) {
    await mkdir(this.folder, { recursive: true });
    await writeFile(path.join(this.folder, name), content, { mode: 0o600 });
  }

  async remove(name) {
    await rm(path.join(this.folder, name), { force: true });
  }
}

/** Uses the same container and the same sign-in as the household record. */
export class PhotoBlobs {
  constructor(record) {
    this.record = record;
  }

  async call(method, name, headers, body) {
    const response = await this.record.call(method, headers, body, new URL(`photos/${name}`, this.record.url));
    if (!response.ok && !(method === 'DELETE' && response.status === 404)) throw Error(`Photo ${method} failed (${response.status})`);
    return response;
  }

  async read(name) {
    return Buffer.from(await (await this.call('GET', name)).arrayBuffer());
  }

  async write(name, content) {
    await this.call('PUT', name, { 'Content-Type': 'image/jpeg', 'x-ms-blob-type': 'BlockBlob' }, content);
  }

  async remove(name) {
    await this.call('DELETE', name);
  }
}

export class Photos {
  constructor(household, storage) {
    this.household = household;
    this.storage = storage;
    this.recent = new Map();
  }

  async add(input) {
    const files = { full: readUpload(input.full, 'full'), small: readUpload(input.small, 'small') };
    const shape = Number(input.shape);
    if (!(shape > 0.2 && shape < 5)) throw refuse('That photo has an unusual shape.');
    const full = value => (value.photos || []).length >= MAX_PHOTOS;
    const crowded = new HttpError(409, `There is room for ${MAX_PHOTOS} photos. Remove one first.`, 'photos_full');
    if (full(await this.household.read())) throw crowded;
    const id = randomToken().slice(0, 22);
    for (const [size, content] of Object.entries(files)) await this.storage.write(`${id}-${size}.jpg`, content);
    const added = await this.household.update(draft => {
      if (full(draft)) return false;
      draft.photos = [...(draft.photos || []), { id, shape: Math.round(shape * 1000) / 1000 }];
      draft.rev += 1;
      return true;
    });
    if (!added) {
      await this.erase(id);
      throw crowded;
    }
    return { ok: true, id };
  }

  async remove(id) {
    const found = await this.household.update(draft => {
      const photos = draft.photos || [];
      if (!photos.some(photo => photo.id === id)) return false;
      draft.photos = photos.filter(photo => photo.id !== id);
      draft.rev += 1;
      return true;
    });
    if (found) await this.erase(id);
    return { ok: true };
  }

  async erase(id) {
    for (const size of Object.keys(MAX_BYTES)) {
      this.recent.delete(`${id}-${size}.jpg`);
      await this.storage.remove(`${id}-${size}.jpg`);
    }
  }

  has(value, id) {
    return (value.photos || []).some(photo => photo.id === id);
  }

  /** A photo as a file to send, or null. Its name never gets new contents, so the name is enough to tell a device its copy is current. */
  async find(name, already) {
    const [, id] = name.match(/^([\w-]{22})-(?:full|small)\.jpg$/) || [];
    if (!id || !this.has(await this.household.read(), id)) return null;
    const etag = `"${name}"`;
    if (already === etag) return { type: 'image/jpeg', etag };
    let content = this.recent.get(name);
    this.recent.delete(name);
    content ||= await this.storage.read(name);
    this.recent.set(name, content);
    let held = 0;
    for (const file of this.recent.values()) held += file.length;
    for (const [oldest, file] of this.recent) {
      if (held <= MEMORY) break;
      held -= file.length;
      this.recent.delete(oldest);
    }
    return { content, type: 'image/jpeg', etag };
  }
}
