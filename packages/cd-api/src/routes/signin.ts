import type { Hono } from 'hono';
import { OTP_LENGTH, fieldErrors, signinSchema, type SigninResponse } from '@cdfg/shared';
import { requireToken, type AuthVariables, type TokenService } from '../auth.js';
import {
  hashPassword,
  randomDigits,
  randomToken,
  verifyPassword,
  type PasswordHash,
} from '../services/crypto.js';
import type { Store } from '../store/types.js';
import { OTP_TTL_MS, readJsonBody } from './signup.js';

/**
 * Sign-in API (DESIGN §8.2, §9, TASKS 8.1). Called directly by the panel, never through Claude.
 */

export interface SigninDeps {
  store: Store;
  tokens: TokenService;
  now: () => number;
}

export function registerSigninRoutes(
  api: Hono<{ Variables: AuthVariables }>,
  { store, tokens, now }: SigninDeps,
): void {
  // Checked against when the email is unknown, so that answer takes as long as a wrong password
  // and the response time doesn't reveal which emails are registered.
  let decoy: Promise<PasswordHash> | undefined;

  /**
   * Email + password. Any failure is 400 `signin_failed`, the same for an unknown email and a
   * wrong password. (Not 401, which the panel reads as "my token has expired".) Needs the tool
   * token from the panel's tool result. Attempts are limited by the per-IP rate limit (TASKS 10.3).
   */
  api.post('/signin', requireToken(tokens, ['tool']), async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const parsed = signinSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'invalid', fields: fieldErrors(parsed.error) }, 400);
    }
    const { email, password } = parsed.data;

    const account = await store.findAccountByEmail(email);
    const matches = account
      ? await verifyPassword(password, { hash: account.passwordHash, salt: account.passwordSalt })
      : await verifyPassword(password, await (decoy ??= hashPassword(randomToken())));
    if (!account || !matches) return c.json({ error: 'signin_failed' }, 400);

    if (account.signupStep === 'complete') {
      const session = await tokens.mintSessionToken(account.id);
      const response: SigninResponse = {
        step: 'complete',
        accountId: account.id,
        sessionToken: session.token,
        sessionTokenExpiresAt: session.expiresAt,
      };
      return c.json(response);
    }

    const signup = await tokens.mintSignupToken(account.id);
    const response: SigninResponse = {
      step: account.signupStep,
      accountId: account.id,
      signupToken: signup.token,
      signupTokenExpiresAt: signup.expiresAt,
    };
    if (account.signupStep === 'verify') {
      // The earlier code has probably expired: send a fresh one, replacing it.
      response.demoOtp = randomDigits(OTP_LENGTH);
      await store.putOtp({
        accountId: account.id,
        code: response.demoOtp,
        expiresAt: now() + OTP_TTL_MS,
      });
    }
    return c.json(response);
  });
}
