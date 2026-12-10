import { describe, expect, it } from 'vitest';
import {
  PBKDF2_ITERATIONS,
  createFieldCipher,
  fromBase64Url,
  hashPassword,
  hashToken,
  randomAccountId,
  randomDigits,
  randomId,
  randomInt,
  randomToken,
  toBase64Url,
  verifyPassword,
} from './crypto.js';

// Fast iteration count for tests that don't measure the default.
const FAST = 1_000;
const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i)));
const OTHER_KEY = btoa('k'.repeat(32));

describe('base64url', () => {
  it('round-trips every byte value without padding or + /', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const text = toBase64Url(bytes);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(fromBase64Url(text)).toEqual(bytes);
  });

  it('round-trips short inputs', () => {
    for (let n = 0; n < 5; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => 250 + i);
      expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
    }
  });

  it('rejects other characters', () => {
    expect(() => fromBase64Url('ab+/')).toThrow('Invalid base64url');
  });
});

describe('random values', () => {
  it('randomInt stays in range and covers it', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const value = randomInt(10);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(10);
      seen.add(value);
    }
    expect(seen.size).toBe(10);
  });

  it('randomInt rejects invalid bounds', () => {
    for (const max of [0, -1, 1.5, 2 ** 32 + 1]) expect(() => randomInt(max)).toThrow(RangeError);
    expect(randomInt(1)).toBe(0);
  });

  it('makes account numbers CD-10000 to CD-99999', () => {
    for (let i = 0; i < 500; i++) {
      const id = randomAccountId();
      expect(id).toMatch(/^CD-\d{5}$/);
      expect(Number(id.slice(3))).toBeGreaterThanOrEqual(10_000);
    }
  });

  it('makes digit codes of the given length, leading zeros allowed', () => {
    const codes = Array.from({ length: 300 }, () => randomDigits(6));
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(codes.some((code) => code.startsWith('0'))).toBe(true);
  });

  it('makes unique tokens and prefixed IDs', () => {
    const tokens = new Set(Array.from({ length: 100 }, randomToken));
    expect(tokens.size).toBe(100);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomId('dep')).toMatch(/^dep_[A-Za-z0-9_-]{22}$/);
  });

  it('hashes tokens with SHA-256', async () => {
    // SHA-256("abc"), base64url
    expect(await hashToken('abc')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
    expect(await hashToken('abd')).not.toBe(await hashToken('abc'));
  });
});

describe('passwords', () => {
  it('uses at least 210,000 iterations by default', async () => {
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(210_000);
    const stored = await hashPassword('correct horse battery');
    expect(stored.hash).toMatch(/^pbkdf2-sha256\$210000\$[A-Za-z0-9_-]{43}$/);
    expect(stored.salt).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const stored = await hashPassword('correct horse battery', FAST);
    expect(await verifyPassword('correct horse batterY', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('salts each hash', async () => {
    const a = await hashPassword('same password!', FAST);
    const b = await hashPassword('same password!', FAST);
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
  });

  it('never contains the password', async () => {
    const stored = await hashPassword('plaintext-marker', FAST);
    expect(JSON.stringify(stored)).not.toContain('plaintext-marker');
  });

  it('verifies with the iteration count stored in the hash', async () => {
    const stored = await hashPassword('correct horse battery', 2_000);
    expect(stored.hash.startsWith('pbkdf2-sha256$2000$')).toBe(true);
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
  });

  it('handles unicode passwords', async () => {
    const stored = await hashPassword('pässwörd 🔑 long enough', FAST);
    expect(await verifyPassword('pässwörd 🔑 long enough', stored)).toBe(true);
  });

  it('returns false for malformed stored values', async () => {
    const good = await hashPassword('correct horse battery', FAST);
    const hashPart = good.hash.split('$')[2]!;
    for (const hash of [
      '',
      'bcrypt$10$abc',
      `pbkdf2-sha256$0$${hashPart}`,
      `pbkdf2-sha256$x$${hashPart}`,
      'pbkdf2-sha256$1000$',
      'pbkdf2-sha256$1000$not+base64url',
    ]) {
      expect(await verifyPassword('correct horse battery', { ...good, hash })).toBe(false);
    }
    expect(await verifyPassword('correct horse battery', { ...good, salt: '%%' })).toBe(false);
  });
});

describe('field cipher', () => {
  it('round-trips a value', async () => {
    const cipher = await createFieldCipher(KEY);
    const sealed = await cipher.encrypt('012345678', 'CD-10001', 'licence_number');
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(await cipher.decrypt(sealed, 'CD-10001', 'licence_number')).toBe('012345678');
  });

  it('never contains the plaintext and differs every time', async () => {
    const cipher = await createFieldCipher(KEY);
    const a = await cipher.encrypt('P1234567', 'CD-10001', 'licence_card');
    const b = await cipher.encrypt('P1234567', 'CD-10001', 'licence_card');
    expect(a).not.toBe(b);
    expect(a).not.toContain('P1234567');
    expect(a).not.toContain(btoa('P1234567').replace(/=+$/, ''));
  });

  it('fails for another account, another field or another key', async () => {
    const cipher = await createFieldCipher(KEY);
    const sealed = await cipher.encrypt('012345678', 'CD-10001', 'licence_number');
    await expect(cipher.decrypt(sealed, 'CD-10002', 'licence_number')).rejects.toThrow(
      'Could not decrypt value',
    );
    await expect(cipher.decrypt(sealed, 'CD-10001', 'licence_card')).rejects.toThrow(
      'Could not decrypt value',
    );
    const other = await createFieldCipher(OTHER_KEY);
    await expect(other.decrypt(sealed, 'CD-10001', 'licence_number')).rejects.toThrow(
      'Could not decrypt value',
    );
  });

  it('detects tampering', async () => {
    const cipher = await createFieldCipher(KEY);
    const sealed = await cipher.encrypt('012345678', 'CD-10001', 'licence_number');
    const [version, iv, data] = sealed.split('.') as [string, string, string];
    const flipped = data.slice(0, -2) + (data.at(-2) === 'A' ? 'B' : 'A') + data.at(-1);
    await expect(
      cipher.decrypt(`${version}.${iv}.${flipped}`, 'CD-10001', 'licence_number'),
    ).rejects.toThrow('Could not decrypt value');
  });

  it('rejects malformed values', async () => {
    const cipher = await createFieldCipher(KEY);
    for (const sealed of ['', 'v1', 'v1..', 'v2.aaaa.bbbb', 'v1.a.b.c', 'v1.%%.bbbb']) {
      await expect(cipher.decrypt(sealed, 'CD-10001', 'licence_number')).rejects.toThrow();
    }
  });

  it('requires a 32-byte key', async () => {
    await expect(createFieldCipher(btoa('short'))).rejects.toThrow(
      'ENCRYPTION_KEY must be 32 bytes',
    );
  });
});
