import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

export const randomToken = () => randomBytes(32).toString('base64url');
export const fingerprint = value => createHash('sha256').update(value).digest('hex');

/** Encrypts small values. Each `purpose` has its own key, so one kind of sealed value cannot pass as another. */
export class Sealer {
  constructor(secret) {
    if (typeof secret !== 'string' || secret.length < 32) throw Error('HUB_SECRET must be at least 32 random characters');
    this.secret = secret;
  }

  key(purpose) {
    return Buffer.from(hkdfSync('sha256', this.secret, 'family-hub', purpose, 32));
  }

  seal(purpose, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(purpose), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  /** Returns null for anything that was altered, or sealed with another secret or purpose. */
  open(purpose, sealed) {
    try {
      const bytes = Buffer.from(sealed, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', this.key(purpose), bytes.subarray(0, 12), { authTagLength: 16 });
      decipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
    } catch {
      return null;
    }
  }
}
