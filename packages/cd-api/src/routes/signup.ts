import type { Context, Hono } from 'hono';
import { OTP_LENGTH, fieldErrors, signupStartSchema } from '@cdfg/shared';
import { requireToken, type AuthVariables, type TokenService } from '../auth.js';
import { hashPassword, randomAccountId, randomDigits } from '../services/crypto.js';
import type { AccountRecord, CreateAccountResult, NewAccount, Store } from '../store/types.js';

/**
 * Sign-up API (DESIGN §8, TASKS 7.5–7.8). Called directly by the panel, never through Claude.
 * Request bodies are never logged; error replies name fields and rules, never the values.
 */

export const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 4096;
const ACCOUNT_ID_ATTEMPTS = 5;

export interface SignupDeps {
  store: Store;
  tokens: TokenService;
  now: () => number;
}

type ApiContext = Context<{ Variables: AuthVariables }>;

/**
 * Reads a small JSON body. Returns the parsed value, or a ready error response:
 * 415 unless the body is declared as JSON, 413 if too large, 400 if it doesn't parse.
 */
export async function readJsonBody(
  c: ApiContext,
  maxBytes = MAX_BODY_BYTES,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const type = c.req.header('content-type') ?? '';
  if (!/^application\/json\b/i.test(type)) {
    return { ok: false, response: c.json({ error: 'unsupported_media_type' }, 415) };
  }
  const declared = Number(c.req.header('content-length') ?? '0');
  if (declared > maxBytes) return { ok: false, response: c.json({ error: 'too_large' }, 413) };
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    return { ok: false, response: c.json({ error: 'too_large' }, 413) };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: c.json({ error: 'invalid_json' }, 400) };
  }
}

/**
 * Creates the account under a fresh random number, retrying if the number is taken
 * (90,000 possible numbers, so a clash is rare but possible).
 */
export async function createAccountWithUniqueId(
  store: Store,
  account: Omit<NewAccount, 'id'>,
  makeId: () => string = randomAccountId,
  attempts = ACCOUNT_ID_ATTEMPTS,
): Promise<CreateAccountResult> {
  for (let i = 0; i < attempts; i++) {
    const result = await store.createAccount({ ...account, id: makeId() });
    if (result.ok || result.reason !== 'id_exists') return result;
  }
  throw new Error('No free account number');
}

export interface SignupStartResponse {
  accountId: string;
  step: AccountRecord['signupStep'];
  /** Demo only: the "SMS" code, shown on screen instead of being texted (DESIGN §8.1). */
  demoOtp: string;
  /** Bearer token for the rest of sign-up, bound to this account. */
  signupToken: string;
  signupTokenExpiresAt: number;
}

export function registerSignupRoutes(
  api: Hono<{ Variables: AuthVariables }>,
  { store, tokens, now }: SignupDeps,
): void {
  /**
   * Step 1, details: validates, refuses a registered email (409, so the panel can offer sign-in),
   * creates the account at step `verify`, stores a one-time code and returns a signup token.
   * Needs the tool token from the panel's tool result.
   */
  api.post('/signup/start', requireToken(tokens, ['tool']), async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;

    const parsed = signupStartSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'invalid', fields: fieldErrors(parsed.error) }, 400);
    }
    const { fullName, email, password, mobile } = parsed.data;

    // Checked before hashing, so a duplicate doesn't cost a password hash. createAccount checks
    // again, which covers two sign-ups racing with the same email.
    if (await store.findAccountByEmail(email)) return c.json({ error: 'email_exists' }, 409);

    const { hash, salt } = await hashPassword(password);
    const created = await createAccountWithUniqueId(store, {
      fullName,
      email,
      mobileE164: mobile,
      passwordHash: hash,
      passwordSalt: salt,
      createdAt: now(),
    });
    if (!created.ok) return c.json({ error: 'email_exists' }, 409);
    const { account } = created;

    const demoOtp = randomDigits(OTP_LENGTH);
    await store.putOtp({ accountId: account.id, code: demoOtp, expiresAt: now() + OTP_TTL_MS });
    const signup = await tokens.mintSignupToken(account.id);

    const response: SignupStartResponse = {
      accountId: account.id,
      step: account.signupStep,
      demoOtp,
      signupToken: signup.token,
      signupTokenExpiresAt: signup.expiresAt,
    };
    return c.json(response, 201);
  });
}
