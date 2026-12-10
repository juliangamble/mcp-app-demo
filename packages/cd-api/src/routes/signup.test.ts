import { describe, expect, it, vi } from 'vitest';
import type { Config } from '@cdfg/shared';
import { createApp, type AppLogEntry } from '../app.js';
import { SIGNUP_TOKEN_TTL_MS, createTokenService } from '../auth.js';
import { verifyPassword } from '../services/crypto.js';
import { MemoryStore } from '../store/memory.js';
import type { NewAccount } from '../store/types.js';
import { OTP_TTL_MS, createAccountWithUniqueId, type SignupStartResponse } from './signup.js';

const PANEL = 'https://abc.claudemcpcontent.com';
const config: Config = {
  PUBLIC_URL: 'https://cdfg-demo.example.com',
  MCP_SECRET: 's'.repeat(48),
  ADMIN_PASSWORD: 'correct-horse-battery',
  ENCRYPTION_KEY: btoa('k'.repeat(32)),
  ALLOWED_ORIGINS: [PANEL],
  PORT: 3000,
};
const T0 = Date.UTC(2026, 11, 10, 9);

const details = {
  fullName: ' Alex Citizen ',
  email: 'Alex.Citizen@Example.com',
  password: 'correct horse battery',
  mobile: '0412 345 678',
};

async function setup() {
  const store = new MemoryStore();
  const tokens = createTokenService(store, () => T0);
  const logs: AppLogEntry[] = [];
  const app = createApp({
    config,
    mcpHandler: vi.fn(),
    tokens,
    store,
    now: () => T0,
    log: (e) => logs.push(e),
  });
  const { token } = await tokens.mintToolToken();
  const start = (body: unknown, opts: { token?: string; headers?: Record<string, string> } = {}) =>
    app.request('/api/signup/start', {
      method: 'POST',
      headers: {
        Origin: PANEL,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opts.token ?? token}`,
        ...opts.headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { app, store, tokens, logs, start };
}

describe('POST /api/signup/start', () => {
  it('creates an account at the verify step and returns the demo code and a signup token', async () => {
    const { store, tokens, start } = await setup();
    const res = await start(details);
    expect(res.status).toBe(201);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PANEL);
    const body = (await res.json()) as SignupStartResponse;

    expect(body.accountId).toMatch(/^CD-\d{5}$/);
    expect(body.step).toBe('verify');
    expect(body.demoOtp).toMatch(/^\d{6}$/);
    expect(body.signupTokenExpiresAt).toBe(T0 + SIGNUP_TOKEN_TTL_MS);

    const account = await store.getAccount(body.accountId);
    expect(account).toMatchObject({
      fullName: 'Alex Citizen',
      email: 'alex.citizen@example.com',
      mobileE164: '+61412345678',
      phoneVerified: false,
      signupStep: 'verify',
      createdAt: T0,
    });
    expect(account!.passwordHash).not.toContain(details.password);
    expect(
      await verifyPassword(details.password, {
        hash: account!.passwordHash,
        salt: account!.passwordSalt,
      }),
    ).toBe(true);

    expect(await store.getOtp(body.accountId, T0)).toEqual({
      accountId: body.accountId,
      code: body.demoOtp,
      expiresAt: T0 + OTP_TTL_MS,
    });
    expect(await tokens.verify(body.signupToken)).toEqual({
      kind: 'signup',
      accountId: body.accountId,
      expiresAt: T0 + SIGNUP_TOKEN_TTL_MS,
    });
  });

  it('returns field errors without echoing the values', async () => {
    const { store, start } = await setup();
    const res = await start({
      fullName: 'A',
      email: 'secret-email-value',
      password: 'short',
      mobile: '999',
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: 'invalid',
      fields: {
        fullName: 'Enter your full name',
        email: 'Enter a valid email address',
        password: 'Use at least 12 characters',
        mobile: 'Enter an Australian mobile number, like 0412 345 678',
      },
    });
    expect(text).not.toContain('secret-email-value');
    expect(await store.listAccounts()).toEqual([]);
  });

  it('refuses a registered email, ignoring case, without creating anything', async () => {
    const { store, start } = await setup();
    expect((await start(details)).status).toBe(201);
    const res = await start({ ...details, email: 'ALEX.CITIZEN@example.com', fullName: 'Other' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'email_exists' });
    expect(await store.listAccounts()).toHaveLength(1);
  });

  it('needs a tool token: not missing, not a signup or session token', async () => {
    const { start, tokens } = await setup();
    const signup = await tokens.mintSignupToken('CD-10001');
    const session = await tokens.mintSessionToken('CD-10001');

    const missing = await start(details, { headers: { Authorization: '' } });
    expect(missing.status).toBe(401);
    expect((await start(details, { token: signup.token })).status).toBe(403);
    expect((await start(details, { token: session.token })).status).toBe(403);
  });

  it('refuses other origins before reading anything', async () => {
    const { start, store } = await setup();
    const res = await start(details, { headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(403);
    expect(await store.listAccounts()).toEqual([]);
  });

  it.each([
    ['non-JSON content type', details, { 'Content-Type': 'text/plain' }, 415],
    ['bad JSON', '{"fullName":', {}, 400],
    ['large body', { ...details, fullName: 'x'.repeat(5000) }, {}, 413],
    ['an array', [details], {}, 400],
  ])('rejects %s', async (_name, body, headers, status) => {
    const { start, store } = await setup();
    expect((await start(body, { headers })).status).toBe(status);
    expect(await store.listAccounts()).toEqual([]);
  });

  it('never logs the details or tokens', async () => {
    const { start, logs } = await setup();
    const body = (await (await start(details)).json()) as SignupStartResponse;
    const logged = JSON.stringify(logs);
    for (const value of [
      'Citizen',
      'example.com',
      details.password,
      '412',
      body.demoOtp,
      body.signupToken,
    ]) {
      expect(logged).not.toContain(value);
    }
    expect(logs.map((l) => [l.path, l.status])).toEqual([['/api/signup/start', 201]]);
  });
});

describe('createAccountWithUniqueId', () => {
  const account: Omit<NewAccount, 'id'> = {
    fullName: 'Alex Citizen',
    email: 'alex@example.com',
    mobileE164: '+61412345678',
    passwordHash: 'h',
    passwordSalt: 's',
    createdAt: T0,
  };

  it('tries another number when one is taken', async () => {
    const store = new MemoryStore();
    await store.createAccount({ ...account, id: 'CD-11111', email: 'taken@example.com' });
    const ids = ['CD-11111', 'CD-22222'];
    const result = await createAccountWithUniqueId(store, account, () => ids.shift()!);
    expect(result.ok && result.account.id).toBe('CD-22222');
  });

  it('reports a duplicate email straight away', async () => {
    const store = new MemoryStore();
    await store.createAccount({ ...account, id: 'CD-11111' });
    const makeId = vi.fn(() => 'CD-22222');
    expect(await createAccountWithUniqueId(store, account, makeId)).toEqual({
      ok: false,
      reason: 'email_exists',
    });
    expect(makeId).toHaveBeenCalledOnce();
  });

  it('gives up after a few clashes', async () => {
    const store = new MemoryStore();
    await store.createAccount({ ...account, id: 'CD-11111', email: 'taken@example.com' });
    await expect(createAccountWithUniqueId(store, account, () => 'CD-11111', 3)).rejects.toThrow(
      'No free account number',
    );
  });
});
