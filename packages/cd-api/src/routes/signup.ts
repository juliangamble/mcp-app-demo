import type { Context, Hono } from 'hono';
import {
  IDENTITY_CONSENT_VERSION,
  depositSchema,
  OTP_LENGTH,
  fieldErrors,
  identitySchema,
  otpVerifySchema,
  signupStartSchema,
} from '@cdfg/shared';
import { requireToken, type AuthVariables, type TokenService } from '../auth.js';
import { timingSafeEqualString } from '../security.js';
import {
  hashPassword,
  randomAccountId,
  randomDigits,
  randomId,
  type FieldCipher,
} from '../services/crypto.js';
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
  cipher: FieldCipher;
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

export interface StepResponse {
  step: AccountRecord['signupStep'];
}

export interface OtpVerifyResponse extends StepResponse {
  /** False when the customer skipped the code (allowed in the demo). */
  phoneVerified: boolean;
}

/**
 * Loads the signup token's account and checks it is at the expected step. Returns the account,
 * or a ready error: 404 `account_gone` (e.g. after a demo reset) or 409 `wrong_step` with the
 * account's current step, so the panel can resume there.
 */
async function accountAtStep(
  c: ApiContext,
  store: Store,
  expected: AccountRecord['signupStep'],
): Promise<{ ok: true; account: AccountRecord } | { ok: false; response: Response }> {
  const accountId = c.get('auth').accountId;
  const account = accountId ? await store.getAccount(accountId) : null;
  if (!account) return { ok: false, response: c.json({ error: 'account_gone' }, 404) };
  if (account.signupStep !== expected) {
    return { ok: false, response: c.json({ error: 'wrong_step', step: account.signupStep }, 409) };
  }
  return { ok: true, account };
}

export interface IdentityResponse extends StepResponse {
  identityStatus: AccountRecord['identityStatus'];
  /** Last three characters of the licence number, for "Licence ending 678". */
  licenceLast3: string;
}

export interface DepositConfirmResponse extends StepResponse {
  accountId: string;
  /** The deposit just recorded, in cents. */
  depositCents: number;
  balanceCents: number;
  /** Bearer token for the signed-in account; replaces the signup token, which stops working. */
  sessionToken: string;
  sessionTokenExpiresAt: number;
}

export function registerSignupRoutes(
  api: Hono<{ Variables: AuthVariables }>,
  { store, tokens, cipher, now }: SignupDeps,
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

  /**
   * Step 2, verify the mobile: the demo code, or `{ skip: true }` (DESIGN §8.1). A correct code
   * sets phone_verified; skipping leaves it false. Either way sign-up moves on to identity.
   * There's no attempt limit, since Skip is always allowed in the demo (rate limits: TASKS 10.3).
   */
  api.post('/otp/verify', requireToken(tokens, ['signup']), async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const parsed = otpVerifySchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'invalid', fields: fieldErrors(parsed.error) }, 400);
    }

    const found = await accountAtStep(c, store, 'verify');
    if (!found.ok) return found.response;
    const { account } = found;

    let phoneVerified = false;
    if ('code' in parsed.data) {
      const otp = await store.getOtp(account.id, now());
      if (!otp) {
        return c.json(
          { error: 'code_expired', fields: { code: 'That code has expired. Skip for now.' } },
          400,
        );
      }
      if (!timingSafeEqualString(parsed.data.code, otp.code)) {
        return c.json(
          {
            error: 'wrong_code',
            fields: { code: "That code doesn't match. Check and try again." },
          },
          400,
        );
      }
      phoneVerified = true;
    }

    await store.updateAccount(account.id, { phoneVerified, signupStep: 'identity' });
    await store.deleteOtp(account.id);
    const response: OtpVerifyResponse = { step: 'identity', phoneVerified };
    return c.json(response);
  });

  /**
   * Step 3, identity: licence state, licence number, card number and consent. The two numbers
   * are encrypted (AES-GCM, bound to the account and field) before they reach the store; only
   * the licence's last three characters are kept readable. The check is simulated and always
   * passes (DESIGN §8.1); the panel shows a short spinner so the step is visible.
   */
  api.post('/identity', requireToken(tokens, ['signup']), async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const parsed = identitySchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'invalid', fields: fieldErrors(parsed.error) }, 400);
    }

    const found = await accountAtStep(c, store, 'identity');
    if (!found.ok) return found.response;
    const { account } = found;
    const { licenceState, licenceNumber, cardNumber } = parsed.data;

    const [licenceNumberEnc, licenceCardEnc] = await Promise.all([
      cipher.encrypt(licenceNumber, account.id, 'licence_number'),
      cipher.encrypt(cardNumber, account.id, 'licence_card'),
    ]);
    const licenceLast3 = licenceNumber.slice(-3);

    await store.addConsent({
      accountId: account.id,
      kind: 'identity_check',
      version: IDENTITY_CONSENT_VERSION,
      acceptedAt: now(),
    });
    await store.updateAccount(account.id, {
      licenceState,
      licenceNumberEnc,
      licenceLast3,
      licenceCardEnc,
      identityStatus: 'verified',
      signupStep: 'deposit',
    });

    const response: IdentityResponse = {
      step: 'deposit',
      identityStatus: 'verified',
      licenceLast3,
    };
    return c.json(response);
  });

  /**
   * Step 4, deposit: the customer has "sent" the amount by PayID (DESIGN §8.3; simulated, so it
   * is recorded as received straight away, with the account number as the reference). Sign-up
   * completes, the signup token is revoked and a session token is returned with the balance.
   */
  api.post('/deposit/payid/confirm', requireToken(tokens, ['signup']), async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const parsed = depositSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'invalid', fields: fieldErrors(parsed.error) }, 400);
    }

    const found = await accountAtStep(c, store, 'deposit');
    if (!found.ok) return found.response;
    const { account } = found;
    const amountCents = parsed.data.amount;

    await store.addDeposit({
      id: randomId('dep'),
      accountId: account.id,
      amountCents,
      method: 'payid',
      reference: account.id,
      status: 'received',
      createdAt: now(),
    });
    await store.updateAccount(account.id, { signupStep: 'complete' });
    await tokens.revoke(c.get('authToken'));
    const session = await tokens.mintSessionToken(account.id);

    const response: DepositConfirmResponse = {
      step: 'complete',
      accountId: account.id,
      depositCents: amountCents,
      balanceCents: await store.balanceCents(account.id),
      sessionToken: session.token,
      sessionTokenExpiresAt: session.expiresAt,
    };
    return c.json(response);
  });
}
