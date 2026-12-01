import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { Config } from './config.js';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

type PrivacyConfig = Pick<
  Config,
  'APP_ENCRYPTION_KEY' | 'APP_ENCRYPTION_KEY_ID' | 'APP_ENCRYPTION_OLD_KEYS' | 'APP_HMAC_SECRET'
>;

/** Encrypts personal fields for storage, and replaces them with HMACs for hashing and lookups. */
export class Privacy {
  readonly #currentKeyId: string;
  readonly #keys: ReadonlyMap<string, Buffer>;
  readonly #hmacSecret: Buffer;

  constructor(config: PrivacyConfig) {
    this.#currentKeyId = config.APP_ENCRYPTION_KEY_ID;
    this.#keys = new Map([
      ...config.APP_ENCRYPTION_OLD_KEYS,
      [config.APP_ENCRYPTION_KEY_ID, config.APP_ENCRYPTION_KEY],
    ]);
    this.#hmacSecret = config.APP_HMAC_SECRET;
  }

  /**
   * Encrypts with AES-256-GCM and returns `v1.<key id>.<iv>.<ciphertext and tag>`.
   *
   * `context` names the exact record and field, such as `farmer:<id>:phone`. It's authenticated
   * but not stored, so a value copied to another record or field can't be decrypted there.
   */
  encrypt(plaintext: string, context: string): string {
    const prefix = `${VERSION}.${this.#currentKeyId}`;
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key(this.#currentKeyId), iv, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(`${prefix}|${context}`));
    const sealed = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return `${prefix}.${iv.toString('base64url')}.${sealed.toString('base64url')}`;
  }

  decrypt(stored: string, context: string): string {
    const [version, keyId, ivText, sealedText, ...rest] = stored.split('.');
    if (version !== VERSION || !keyId || !ivText || !sealedText || rest.length > 0) {
      throw new Error('Unknown encrypted value format');
    }
    const iv = Buffer.from(ivText, 'base64url');
    const sealed = Buffer.from(sealedText, 'base64url');
    if (iv.length !== IV_BYTES || sealed.length < TAG_BYTES) {
      throw new Error('Unknown encrypted value format');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.#key(keyId), iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(`${version}.${keyId}|${context}`));
    decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    return Buffer.concat([
      decipher.update(sealed.subarray(0, -TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
  }

  /**
   * `HMAC-SHA256(server_secret, value)` as lowercase hex (SPEC section 6). Equal values give equal
   * HMACs. Don't use it in events for fields with few possible values, such as gender: matching
   * HMACs would show which farmers share a value.
   */
  hmac(value: string): string {
    return createHmac('sha256', this.#hmacSecret).update(value, 'utf8').digest('hex');
  }

  #key(id: string): Buffer {
    const key = this.#keys.get(id);
    if (!key) throw new Error(`No encryption key with ID ${id}`);
    return key;
  }
}
