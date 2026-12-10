/**
 * Crypto service (DESIGN §8.1, §12). Web Crypto only, so it runs on Node and Workers alike.
 *
 * - Passwords: PBKDF2-SHA256 with a random 16-byte salt. The stored hash records its own
 *   algorithm and iteration count (`pbkdf2-sha256$210000$<hash>`), so the count can change
 *   later (Workers caps PBKDF2 at 100,000) without breaking existing accounts.
 * - Licence and card numbers: AES-256-GCM with a random 12-byte IV. The account ID and field
 *   name are bound in as additional data, so a ciphertext copied to another row or field
 *   fails to decrypt.
 * - Random values: account numbers, one-time codes, IDs and tokens from crypto.getRandomValues.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// --- Encoding -------------------------------------------------------------------------------

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('Invalid base64url');
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

/** Constant-time comparison of two byte arrays (time depends only on the lengths). */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

// --- Random values --------------------------------------------------------------------------

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** Uniform random integer in [0, max), by rejection sampling (no modulo bias). */
export function randomInt(max: number): number {
  if (!Number.isInteger(max) || max < 1 || max > 2 ** 32) throw new RangeError('Invalid max');
  const limit = 2 ** 32 - (2 ** 32 % max);
  const buffer = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buffer);
    const value = buffer[0] ?? 0;
    if (value < limit) return value % max;
  }
}

/** 256-bit random token, base64url (43 characters). */
export function randomToken(): string {
  return toBase64Url(randomBytes(32));
}

/** Random record ID with a readable prefix, e.g. `dep_3Fh…` (128 bits). */
export function randomId(prefix: string): string {
  return `${prefix}_${toBase64Url(randomBytes(16))}`;
}

/** Account number `CD-10000`…`CD-99999`. Callers retry on a clash (Store returns id_exists). */
export function randomAccountId(): string {
  return `CD-${10_000 + randomInt(90_000)}`;
}

/** One-time code of `length` digits, leading zeros allowed. */
export function randomDigits(length: number): string {
  let code = '';
  for (let i = 0; i < length; i++) code += String(randomInt(10));
  return code;
}

/** SHA-256 of a token, base64url. Store this rather than the token itself. */
export async function hashToken(token: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));
}

// --- Passwords ------------------------------------------------------------------------------

export const PBKDF2_ITERATIONS = 210_000; // OWASP 2023+ guidance for PBKDF2-HMAC-SHA256
const PASSWORD_SCHEME = 'pbkdf2-sha256';
const SALT_BYTES = 16;
const HASH_BITS = 256;

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    HASH_BITS,
  );
  return new Uint8Array(bits);
}

export interface PasswordHash {
  /** `pbkdf2-sha256$<iterations>$<base64url hash>` */
  hash: string;
  /** base64url */
  salt: string;
}

export async function hashPassword(
  password: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<PasswordHash> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await pbkdf2(password, salt, iterations);
  return {
    hash: `${PASSWORD_SCHEME}$${iterations}$${toBase64Url(derived)}`,
    salt: toBase64Url(salt),
  };
}

/** True if the password matches. False (never an exception) for malformed stored values. */
export async function verifyPassword(password: string, stored: PasswordHash): Promise<boolean> {
  const [scheme, iterationText, hashText] = stored.hash.split('$');
  const iterations = Number(iterationText);
  if (scheme !== PASSWORD_SCHEME || !Number.isInteger(iterations) || iterations < 1) return false;
  try {
    const expected = fromBase64Url(hashText ?? '');
    const actual = await pbkdf2(password, fromBase64Url(stored.salt), iterations);
    return expected.length > 0 && equalBytes(actual, expected);
  } catch {
    return false;
  }
}

// --- Field encryption -----------------------------------------------------------------------

/** Which encrypted column a value belongs to; part of the additional authenticated data. */
export type EncryptedField = 'licence_number' | 'licence_card';

const CIPHER_VERSION = 'v1';
const IV_BYTES = 12;

export interface FieldCipher {
  /** Returns `v1.<iv>.<ciphertext+tag>` (base64url). */
  encrypt(plaintext: string, accountId: string, field: EncryptedField): Promise<string>;
  /** Throws if the value was altered, or belongs to another account or field. */
  decrypt(sealed: string, accountId: string, field: EncryptedField): Promise<string>;
}

/** `keyBase64` is ENCRYPTION_KEY: 32 bytes, standard base64 (validated by loadConfig). */
export async function createFieldCipher(keyBase64: string): Promise<FieldCipher> {
  const raw = fromBase64(keyBase64);
  if (raw.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes');
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  raw.fill(0);

  const additionalData = (accountId: string, field: EncryptedField) =>
    encoder.encode(`cdfg:${CIPHER_VERSION}:${field}:${accountId}`);

  return {
    async encrypt(plaintext, accountId, field) {
      const iv = randomBytes(IV_BYTES);
      const sealed = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: additionalData(accountId, field) },
        key,
        encoder.encode(plaintext),
      );
      return `${CIPHER_VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(sealed))}`;
    },

    async decrypt(sealed, accountId, field) {
      const [version, ivText, dataText, ...rest] = sealed.split('.');
      if (version !== CIPHER_VERSION || !ivText || !dataText || rest.length > 0) {
        throw new Error('Unrecognised encrypted value');
      }
      try {
        const plain = await crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: fromBase64Url(ivText),
            additionalData: additionalData(accountId, field),
          },
          key,
          fromBase64Url(dataText),
        );
        return decoder.decode(plain);
      } catch {
        // Don't pass on the underlying error: it can't help a caller and shouldn't be logged.
        throw new Error('Could not decrypt value');
      }
    },
  };
}
