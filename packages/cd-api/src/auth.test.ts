import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  SESSION_TOKEN_TTL_MS,
  TOOL_TOKEN_TTL_MS,
  createTokenService,
  requireToken,
  type AuthVariables,
} from './auth.js';
import { hashToken } from './services/crypto.js';
import { MemoryStore } from './store/memory.js';

const T0 = Date.UTC(2026, 11, 10, 9);

describe('createTokenService', () => {
  it('stores only a hash of each token', async () => {
    const store = new MemoryStore();
    const tokens = createTokenService(store, () => T0);
    const { token } = await tokens.mintToolToken();
    expect(await store.getToken(token, T0)).toBeNull();
    expect(await store.getToken(await hashToken(token), T0)).toEqual({
      token: await hashToken(token),
      kind: 'tool',
      accountId: null,
      expiresAt: T0 + TOOL_TOKEN_TTL_MS,
    });
  });

  it('binds session tokens to an account', async () => {
    const tokens = createTokenService(new MemoryStore(), () => T0);
    const { token, expiresAt } = await tokens.mintSessionToken('CD-10001');
    expect(expiresAt).toBe(T0 + SESSION_TOKEN_TTL_MS);
    expect(await tokens.verify(token)).toEqual({
      kind: 'session',
      accountId: 'CD-10001',
      expiresAt,
    });
  });

  it('mints a different token every time', async () => {
    const tokens = createTokenService(new MemoryStore(), () => T0);
    const a = await tokens.mintToolToken();
    const b = await tokens.mintToolToken();
    expect(a.token).not.toBe(b.token);
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('requireToken', () => {
  function appFor(kinds: Parameters<typeof requireToken>[1]) {
    const tokens = createTokenService(new MemoryStore(), () => T0);
    const app = new Hono<{ Variables: AuthVariables }>();
    app.get('/x', requireToken(tokens, kinds), (c) => c.json(c.get('auth')));
    return { app, tokens };
  }

  it('passes the token details to the route', async () => {
    const { app, tokens } = appFor(['session']);
    const { token, expiresAt } = await tokens.mintSessionToken('CD-10001');
    const res = await app.request('/x', { headers: { Authorization: `Bearer ${token}` } });
    expect(await res.json()).toEqual({ kind: 'session', accountId: 'CD-10001', expiresAt });
  });

  it('refuses a live token of the wrong kind with 403', async () => {
    const { app, tokens } = appFor(['session']);
    const { token } = await tokens.mintToolToken();
    const res = await app.request('/x', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });
});
