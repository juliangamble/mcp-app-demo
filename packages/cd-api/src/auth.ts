import type { MiddlewareHandler } from 'hono';
import { hashToken, randomToken } from './services/crypto.js';
import type { ApiTokenKind, Store } from './store/types.js';

/**
 * API tokens (DESIGN §5.2, TASKS 7.4).
 *
 * - A `tool` token is minted for every tool call and travels to the panel in the tool result's
 *   `_meta`, which Claude's model never sees (spike 2.5). It lets the panel call the API for
 *   10 minutes, and identifies no one.
 * - A `signup` token is minted when sign-up starts and is bound to the new account. It allows the
 *   remaining sign-up steps only, so the panel never has to send an account number the server
 *   would have to trust.
 * - A `session` token is minted at the end of sign-up and at sign-in, and is bound to an account.
 *
 * Only a SHA-256 hash of each token is stored, so a copy of the database can't be used to call
 * the API. Tokens are never logged.
 */

export const TOOL_TOKEN_TTL_MS = 10 * 60 * 1000;
export const SIGNUP_TOKEN_TTL_MS = 30 * 60 * 1000;
export const SESSION_TOKEN_TTL_MS = 30 * 60 * 1000;

export interface IssuedToken {
  token: string;
  expiresAt: number;
}

export interface AuthContext {
  kind: ApiTokenKind;
  accountId: string | null;
  expiresAt: number;
}

export interface TokenService {
  mintToolToken(): Promise<IssuedToken>;
  mintSignupToken(accountId: string): Promise<IssuedToken>;
  mintSessionToken(accountId: string): Promise<IssuedToken>;
  /** The token's details, or null if it is unknown or expired. */
  verify(token: string): Promise<AuthContext | null>;
  revoke(token: string): Promise<void>;
}

export function createTokenService(store: Store, now: () => number = Date.now): TokenService {
  async function mint(
    kind: ApiTokenKind,
    accountId: string | null,
    ttl: number,
  ): Promise<IssuedToken> {
    const token = randomToken();
    const expiresAt = now() + ttl;
    await store.putToken({ token: await hashToken(token), kind, accountId, expiresAt });
    return { token, expiresAt };
  }

  return {
    mintToolToken: () => mint('tool', null, TOOL_TOKEN_TTL_MS),
    mintSignupToken: (accountId) => mint('signup', accountId, SIGNUP_TOKEN_TTL_MS),
    mintSessionToken: (accountId) => mint('session', accountId, SESSION_TOKEN_TTL_MS),
    async verify(token) {
      const record = await store.getToken(await hashToken(token), now());
      return record
        ? { kind: record.kind, accountId: record.accountId, expiresAt: record.expiresAt }
        : null;
    },
    async revoke(token) {
      await store.deleteToken(await hashToken(token));
    },
  };
}

/** Variables set on the Hono context by `requireToken`. */
export interface AuthVariables {
  auth: AuthContext;
  /** The Bearer token itself, so a route can revoke it (e.g. at the end of sign-up). */
  authToken: string;
}

/** A Bearer token is 43 base64url characters (256 bits); anything else is rejected unread. */
const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/;

/**
 * Requires `Authorization: Bearer <token>` with a live token of one of the given kinds.
 * Responds 401 `{ error: 'unauthorized' }` otherwise (the same for missing, malformed, unknown
 * and expired tokens), or 403 `{ error: 'forbidden' }` for a live token of the wrong kind.
 */
export function requireToken(
  tokens: TokenService,
  kinds: readonly ApiTokenKind[] = ['tool', 'signup', 'session'],
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const match = BEARER.exec(c.req.header('authorization') ?? '');
    const auth = match?.[1] ? await tokens.verify(match[1]) : null;
    if (!auth) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'unauthorized' }, 401);
    }
    if (!kinds.includes(auth.kind)) return c.json({ error: 'forbidden' }, 403);
    c.set('auth', auth);
    c.set('authToken', match?.[1] ?? '');
    await next();
  };
}
