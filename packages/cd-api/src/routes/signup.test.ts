import { describe, expect, it, vi } from 'vitest';
import { IDENTITY_CONSENT_VERSION, type Config } from '@cdfg/shared';
import { createApp, type AppLogEntry } from '../app.js';
import { SESSION_TOKEN_TTL_MS, SIGNUP_TOKEN_TTL_MS, createTokenService } from '../auth.js';
import { verifyPassword } from '../services/crypto.js';
import { createFieldCipher } from '../services/crypto.js';
import { MemoryStore } from '../store/memory.js';
import type { NewAccount } from '../store/types.js';
import {
  OTP_TTL_MS,
  createAccountWithUniqueId,
  type DepositConfirmResponse,
  type IdentityResponse,
  type OtpVerifyResponse,
  type SignupStartResponse,
} from './signup.js';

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

const cipher = await createFieldCipher(config.ENCRYPTION_KEY);

async function setup() {
  const store = new MemoryStore();
  const clock = { now: T0 };
  const tokens = createTokenService(store, () => clock.now);
  const logs: AppLogEntry[] = [];
  const app = createApp({
    config,
    mcpHandler: vi.fn(),
    tokens,
    store,
    cipher,
    now: () => clock.now,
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
  const post = (path: string, token: string, body: unknown) =>
    app.request(`/api${path}`, {
      method: 'POST',
      headers: {
        Origin: PANEL,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
  /** Runs step 1 and returns its response body. */
  const started = async (overrides: Partial<typeof details> = {}) =>
    (await (await start({ ...details, ...overrides })).json()) as SignupStartResponse;
  return { app, store, tokens, logs, clock, start, post, started };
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

describe('POST /api/otp/verify', () => {
  it('accepts the right code: phone verified, on to identity, code used up', async () => {
    const { store, post, started } = await setup();
    const { accountId, demoOtp, signupToken } = await started();
    const res = await post('/otp/verify', signupToken, { code: demoOtp });
    expect(res.status).toBe(200);
    expect((await res.json()) as OtpVerifyResponse).toEqual({
      step: 'identity',
      phoneVerified: true,
    });
    expect(await store.getAccount(accountId)).toMatchObject({
      phoneVerified: true,
      signupStep: 'identity',
    });
    expect(await store.getOtp(accountId, T0)).toBeNull();
  });

  it('accepts the code typed with a space', async () => {
    const { post, started } = await setup();
    const { demoOtp, signupToken } = await started();
    const code = `${demoOtp.slice(0, 3)} ${demoOtp.slice(3)}`;
    expect((await post('/otp/verify', signupToken, { code })).status).toBe(200);
  });

  it('lets the customer skip, leaving the phone unverified', async () => {
    const { store, post, started } = await setup();
    const { accountId, signupToken } = await started();
    const res = await post('/otp/verify', signupToken, { skip: true });
    expect(await res.json()).toEqual({ step: 'identity', phoneVerified: false });
    expect(await store.getAccount(accountId)).toMatchObject({
      phoneVerified: false,
      signupStep: 'identity',
    });
    expect(await store.getOtp(accountId, T0)).toBeNull();
  });

  it('refuses a wrong code without moving on, and still takes the right one', async () => {
    const { store, post, started } = await setup();
    const { accountId, demoOtp, signupToken } = await started();
    const wrong = demoOtp === '000000' ? '111111' : '000000';
    const res = await post('/otp/verify', signupToken, { code: wrong });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'wrong_code',
      fields: { code: "That code doesn't match. Check and try again." },
    });
    expect((await store.getAccount(accountId))?.signupStep).toBe('verify');
    expect((await post('/otp/verify', signupToken, { code: demoOtp })).status).toBe(200);
  });

  it('refuses an expired code, but skipping still works', async () => {
    const { clock, post, started } = await setup();
    const { demoOtp, signupToken } = await started();
    clock.now += OTP_TTL_MS;
    const res = await post('/otp/verify', signupToken, { code: demoOtp });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('code_expired');
    expect((await post('/otp/verify', signupToken, { skip: true })).status).toBe(200);
  });

  it('reports the current step if the code step is already done', async () => {
    const { post, started } = await setup();
    const { demoOtp, signupToken } = await started();
    await post('/otp/verify', signupToken, { code: demoOtp });
    const again = await post('/otp/verify', signupToken, { code: demoOtp });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'wrong_step', step: 'identity' });
  });

  it("acts only on the token's own account", async () => {
    const { store, post, started } = await setup();
    const alex = await started();
    const sam = await started({ email: 'sam@example.com' });
    // Alex's token with Sam's code: checked against Alex's code, and Sam is untouched.
    if (sam.demoOtp !== alex.demoOtp) {
      expect((await post('/otp/verify', alex.signupToken, { code: sam.demoOtp })).status).toBe(400);
    }
    await post('/otp/verify', alex.signupToken, { skip: true, accountId: sam.accountId });
    expect((await store.getAccount(alex.accountId))?.signupStep).toBe('identity');
    expect((await store.getAccount(sam.accountId))?.signupStep).toBe('verify');
  });

  it('needs a signup token', async () => {
    const { tokens, post } = await setup();
    const tool = await tokens.mintToolToken();
    const session = await tokens.mintSessionToken('CD-10001');
    expect((await post('/otp/verify', tool.token, { skip: true })).status).toBe(403);
    expect((await post('/otp/verify', session.token, { skip: true })).status).toBe(403);
    expect((await post('/otp/verify', 'x'.repeat(43), { skip: true })).status).toBe(401);
  });

  it('reports an account that no longer exists', async () => {
    const { tokens, post } = await setup();
    const orphan = await tokens.mintSignupToken('CD-00000');
    const res = await post('/otp/verify', orphan.token, { skip: true });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'account_gone' });
  });

  it.each([
    ['a short code', { code: '123' }, { code: 'Enter the 6-digit code' }],
    ['skip: false', { skip: false }, undefined],
    ['nothing', {}, undefined],
  ])('rejects %s', async (_name, body, fields) => {
    const { post, started } = await setup();
    const { signupToken } = await started();
    const res = await post('/otp/verify', signupToken, body);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; fields: Record<string, string> };
    expect(json.error).toBe('invalid');
    if (fields) expect(json.fields).toEqual(fields);
  });
});

describe('POST /api/identity', () => {
  const identity = {
    licenceState: 'VIC',
    licenceNumber: '012 345 678',
    cardNumber: 'p1234567',
    consent: true,
  };

  /** Runs steps 1 and 2 (skipping the code). */
  async function atIdentity(ctx: Awaited<ReturnType<typeof setup>>) {
    const begun = await ctx.started();
    await ctx.post('/otp/verify', begun.signupToken, { skip: true });
    return begun;
  }

  it('encrypts the numbers, records consent, passes the check and moves on to deposit', async () => {
    const ctx = await setup();
    const { accountId, signupToken } = await atIdentity(ctx);
    const res = await ctx.post('/identity', signupToken, identity);
    expect(res.status).toBe(200);
    expect((await res.json()) as IdentityResponse).toEqual({
      step: 'deposit',
      identityStatus: 'verified',
      licenceLast3: '678',
    });

    const account = (await ctx.store.getAccount(accountId))!;
    expect(account).toMatchObject({
      licenceState: 'VIC',
      licenceLast3: '678',
      identityStatus: 'verified',
      signupStep: 'deposit',
    });
    expect(await cipher.decrypt(account.licenceNumberEnc!, accountId, 'licence_number')).toBe(
      '012345678',
    );
    expect(await cipher.decrypt(account.licenceCardEnc!, accountId, 'licence_card')).toBe(
      'P1234567',
    );
    const stored = JSON.stringify(account);
    expect(stored).not.toContain('012345678');
    expect(stored).not.toContain('P1234567');

    expect(await ctx.store.listConsents(accountId)).toEqual([
      { accountId, kind: 'identity_check', version: IDENTITY_CONSENT_VERSION, acceptedAt: T0 },
    ]);
  });

  it('needs consent, and stores nothing without it', async () => {
    const ctx = await setup();
    const { accountId, signupToken } = await atIdentity(ctx);
    const res = await ctx.post('/identity', signupToken, { ...identity, consent: false });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid',
      fields: { consent: 'Tick the box to consent to the identity check' },
    });
    expect(await ctx.store.getAccount(accountId)).toMatchObject({
      licenceNumberEnc: null,
      signupStep: 'identity',
    });
    expect(await ctx.store.listConsents(accountId)).toEqual([]);
  });

  it('returns field errors without echoing the numbers', async () => {
    const ctx = await setup();
    const { signupToken } = await atIdentity(ctx);
    const res = await ctx.post('/identity', signupToken, {
      licenceState: 'XX',
      licenceNumber: 'AB#12',
      cardNumber: '12',
      consent: true,
    });
    const text = await res.text();
    expect(res.status).toBe(400);
    expect(Object.keys((JSON.parse(text) as { fields: object }).fields).sort()).toEqual([
      'cardNumber',
      'licenceNumber',
      'licenceState',
    ]);
    expect(text).not.toContain('AB#12');
  });

  it('only runs at the identity step', async () => {
    const ctx = await setup();
    const { signupToken } = await ctx.started();
    const early = await ctx.post('/identity', signupToken, identity);
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'wrong_step', step: 'verify' });

    await ctx.post('/otp/verify', signupToken, { skip: true });
    expect((await ctx.post('/identity', signupToken, identity)).status).toBe(200);
    const again = await ctx.post('/identity', signupToken, identity);
    expect(await again.json()).toEqual({ error: 'wrong_step', step: 'deposit' });
  });

  it('needs a signup token', async () => {
    const ctx = await setup();
    const tool = await ctx.tokens.mintToolToken();
    expect((await ctx.post('/identity', tool.token, identity)).status).toBe(403);
  });

  it('never logs the numbers', async () => {
    const ctx = await setup();
    const { signupToken } = await atIdentity(ctx);
    await ctx.post('/identity', signupToken, identity);
    const logged = JSON.stringify(ctx.logs);
    for (const value of ['012', '345', '678', 'P1234567', 'p1234567']) {
      expect(logged).not.toContain(value);
    }
  });
});

describe('POST /api/deposit/payid/confirm', () => {
  /** Runs steps 1–3. */
  async function atDeposit(ctx: Awaited<ReturnType<typeof setup>>) {
    const begun = await ctx.started();
    await ctx.post('/otp/verify', begun.signupToken, { skip: true });
    await ctx.post('/identity', begun.signupToken, {
      licenceState: 'QLD',
      licenceNumber: '1234567',
      cardNumber: 'ABC1234',
      consent: true,
    });
    return begun;
  }

  it('records a received PayID deposit, completes sign-up and swaps to a session token', async () => {
    const ctx = await setup();
    const { accountId, signupToken } = await atDeposit(ctx);
    const res = await ctx.post('/deposit/payid/confirm', signupToken, { amount: '$1,250.50' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as DepositConfirmResponse;
    expect(body).toEqual({
      step: 'complete',
      accountId,
      depositCents: 125_050,
      balanceCents: 125_050,
      sessionToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      sessionTokenExpiresAt: T0 + SESSION_TOKEN_TTL_MS,
    });

    const [deposit] = await ctx.store.listDeposits(accountId);
    expect(deposit).toEqual({
      id: expect.stringMatching(/^dep_/),
      accountId,
      amountCents: 125_050,
      method: 'payid',
      reference: accountId,
      status: 'received',
      createdAt: T0,
    });
    expect((await ctx.store.getAccount(accountId))?.signupStep).toBe('complete');

    expect(await ctx.tokens.verify(signupToken)).toBeNull();
    expect(await ctx.tokens.verify(body.sessionToken)).toEqual({
      kind: 'session',
      accountId,
      expiresAt: T0 + SESSION_TOKEN_TTL_MS,
    });
  });

  it('cannot be repeated: the signup token stops working', async () => {
    const ctx = await setup();
    const { accountId, signupToken } = await atDeposit(ctx);
    await ctx.post('/deposit/payid/confirm', signupToken, { amount: '100' });
    const again = await ctx.post('/deposit/payid/confirm', signupToken, { amount: '100' });
    expect(again.status).toBe(401);
    expect(await ctx.store.balanceCents(accountId)).toBe(10_000);
  });

  it('refuses an amount out of range without storing anything', async () => {
    const ctx = await setup();
    const { accountId, signupToken } = await atDeposit(ctx);
    for (const amount of ['0.50', '1000000.01', 'lots']) {
      const res = await ctx.post('/deposit/payid/confirm', signupToken, { amount });
      expect(res.status, amount).toBe(400);
      expect(
        ((await res.json()) as { fields: Record<string, string> }).fields.amount,
      ).toBeDefined();
    }
    expect(await ctx.store.listDeposits(accountId)).toEqual([]);
    expect((await ctx.store.getAccount(accountId))?.signupStep).toBe('deposit');
  });

  it('only runs at the deposit step', async () => {
    const ctx = await setup();
    const { accountId, signupToken } = await ctx.started();
    const res = await ctx.post('/deposit/payid/confirm', signupToken, { amount: '100' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'wrong_step', step: 'verify' });
    expect(await ctx.store.listDeposits(accountId)).toEqual([]);
  });

  it('needs a signup token', async () => {
    const ctx = await setup();
    const tool = await ctx.tokens.mintToolToken();
    const session = await ctx.tokens.mintSessionToken('CD-10001');
    expect((await ctx.post('/deposit/payid/confirm', tool.token, { amount: '1' })).status).toBe(
      403,
    );
    expect((await ctx.post('/deposit/payid/confirm', session.token, { amount: '1' })).status).toBe(
      403,
    );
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
