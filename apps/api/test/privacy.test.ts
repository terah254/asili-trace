import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashSecret, verifySecret } from '../src/auth/secrets.js';
import { Privacy } from '../src/privacy.js';
import { randomKey, testConfig } from './support.js';

const context = 'farmer:01939c5e-7a00-7000-8000-000000000001:phone';
const phone = '+254700000001'; // Synthetic

describe('field encryption', () => {
  it('decrypts what it encrypted, without storing the original', () => {
    const privacy = new Privacy(testConfig());
    const stored = privacy.encrypt(phone, context);

    expect(stored).toMatch(/^v1\.k1\.[\w-]+\.[\w-]+$/);
    expect(stored).not.toContain(phone);
    expect(privacy.decrypt(stored, context)).toBe(phone);
  });

  it('handles empty and non-ASCII text', () => {
    const privacy = new Privacy(testConfig());
    for (const text of ['', 'Ng’ang’a €']) {
      expect(privacy.decrypt(privacy.encrypt(text, context), context)).toBe(text);
    }
  });

  it('gives a different result each time', () => {
    const privacy = new Privacy(testConfig());
    expect(privacy.encrypt(phone, context)).not.toBe(privacy.encrypt(phone, context));
  });

  it('cannot decrypt a value that was moved to another record or field', () => {
    const privacy = new Privacy(testConfig());
    const stored = privacy.encrypt(phone, context);
    expect(() => privacy.decrypt(stored, context.replace('phone', 'national_id'))).toThrow();
    expect(() => privacy.decrypt(stored, context.replace('0001:', '0002:'))).toThrow();
  });

  it('detects changes to any part', () => {
    const oldKey = randomKey();
    const privacy = new Privacy(
      // Both IDs have a key, so changing the ID is caught by authentication.
      testConfig({ APP_ENCRYPTION_KEY_ID: 'k2', APP_ENCRYPTION_OLD_KEYS: `k1:${oldKey}` }),
    );
    const [version, keyId, iv, sealed] = privacy.encrypt(phone, context).split('.') as [
      string,
      string,
      string,
      string,
    ];
    const flip = (text: string) => (text.startsWith('A') ? 'B' : 'A') + text.slice(1);

    expect(keyId).toBe('k2');
    for (const parts of [
      ['v2', keyId, iv, sealed],
      [version, 'k1', iv, sealed],
      [version, 'missing', iv, sealed],
      [version, keyId, flip(iv), sealed],
      [version, keyId, iv, flip(sealed)],
      [version, keyId, iv, sealed.slice(0, 8)],
      [version, keyId, iv, sealed, 'extra'],
    ]) {
      expect(() => privacy.decrypt(parts.join('.'), context)).toThrow();
    }
  });

  it('can change keys: old values still decrypt and new values use the new key', () => {
    const oldKey = randomKey();
    const before = new Privacy(testConfig({ APP_ENCRYPTION_KEY: oldKey }));
    const stored = before.encrypt(phone, context);

    const after = new Privacy(
      testConfig({ APP_ENCRYPTION_KEY_ID: 'k2', APP_ENCRYPTION_OLD_KEYS: `k1:${oldKey}` }),
    );
    expect(after.decrypt(stored, context)).toBe(phone);
    expect(after.encrypt(phone, context)).toMatch(/^v1\.k2\./);

    const withoutOldKey = new Privacy(testConfig({ APP_ENCRYPTION_KEY_ID: 'k2' }));
    expect(() => withoutOldKey.decrypt(stored, context)).toThrow('No encryption key with ID k1');
  });
});

describe('HMACs', () => {
  it('match HMAC-SHA256 and depend on the secret', () => {
    const secret = randomKey();
    const privacy = new Privacy(testConfig({ APP_HMAC_SECRET: secret }));
    const expected = createHmac('sha256', Buffer.from(secret, 'base64'))
      .update(phone)
      .digest('hex');

    expect(privacy.hmac(phone)).toBe(expected);
    expect(new Privacy(testConfig()).hmac(phone)).not.toBe(expected);
  });
});

describe('password and PIN hashing', () => {
  it("uses Argon2id with OWASP's minimum settings", async () => {
    const stored = await hashSecret('synthetic password');

    expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifySecret(stored, 'synthetic password')).toBe(true);
    expect(await verifySecret(stored, 'wrong password')).toBe(false);
  });

  it('never matches when there is no stored hash', async () => {
    expect(await verifySecret(null, 'synthetic password')).toBe(false);
  });
});
