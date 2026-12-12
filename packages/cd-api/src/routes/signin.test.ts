import { describe, expect, it, vi } from 'vitest';
import {
  SIGNIN_FAILED_MESSAGE,
  type Config,
  type BalanceResponse,
  type SigninResponse,
  type SignupStartResponse,
} from '@cdfg/shared';
import { createApp } from '../app.js';
import { SESSION_TOKEN_TTL_MS, SIGNUP_TOKEN_TTL_MS, createTokenService } from '../auth.js';
import { createFieldCipher, hashToken } from '../services/crypto.js';
import { MemoryStore } from '../store/memory.js';
import { OTP_TTL_MS } from './signup.js';

const PANEL = 'https://abc.claudemcpcontent.com';
const config: Config = {
  PUBLIC_URL: 'https://cdfg-demo.example.com',
  MCP_SECRET: 's'.repeat(48),
  ADMIN_PASSWORD: 'correct-horse-battery',
  ENCRYPTION_KEY: btoa('k'.repeat(32)),
  ALLOWED_ORIGINS: [PANEL],
  PORT: 3000,
};
const T0 = Date.UTC(2026, 11, 12, 9);
const details = {
  fullName: 'Alex Citizen',
  email: 'alex.citizen@example.com',
  password: 'correct horse battery',
  mobile: '0412 345 678',
};
const identity = {
  licenceState: 'QLD',
  licenceNumber: '1234567',
  cardNumber: 'ABC1234',
  consent: true,
};
const cipher = await createFieldCipher(config.ENCRYPTION_KEY);

async function setup() {
  const store = new MemoryStore();
  const clock = { now: T0 };
  const tokens = createTokenService(store, () => clock.now);
  const app = createApp({
    config,
    mcpHandler: vi.fn(),
    tokens,
    store,
    cipher,
    now: () => clock.now,
  });
  const { token: toolToken } = await tokens.mintToolToken();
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
  const signin = (body: unknown, token = toolToken) => post('/signin', token, body);
  /** Signs up as far as `upTo` (`verify` means only step 1 ran). */
  const signUp = async (upTo: 'verify' | 'identity' | 'deposit' | 'complete') => {
    const begun = (await (
      await post('/signup/start', toolToken, details)
    ).json()) as SignupStartResponse;
    if (upTo === 'verify') return begun;
    await post('/otp/verify', begun.signupToken, { skip: true });
    if (upTo === 'identity') return begun;
    await post('/identity', begun.signupToken, identity);
    if (upTo === 'deposit') return begun;
    await post('/deposit/payid/confirm', begun.signupToken, { amount: '500' });
    return begun;
  };
  const balance = (token?: string) =>
    app.request('/api/balance', {
      headers: { Origin: PANEL, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
  return { store, tokens, clock, post, signin, signUp, balance, toolToken };
}

describe('POST /api/signin', () => {
  it('signs a finished account in with a session token', async () => {
    const ctx = await setup();
    const { accountId } = await ctx.signUp('complete');
    const res = await ctx.signin({ email: details.email, password: details.password });
    expect(res.status).toBe(200);
    const body = (await res.json()) as SigninResponse;
    expect(body).toEqual({
      step: 'complete',
      accountId,
      sessionToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      sessionTokenExpiresAt: T0 + SESSION_TOKEN_TTL_MS,
    });
    expect(body.step === 'complete' && (await ctx.tokens.verify(body.sessionToken))).toEqual({
      kind: 'session',
      accountId,
      expiresAt: T0 + SESSION_TOKEN_TTL_MS,
    });
    // The panel's tool token keeps working (e.g. to sign in again after a wrong password).
    expect(await ctx.tokens.verify(ctx.toolToken)).not.toBeNull();
  });

  it('matches the email whatever its case and surrounding spaces', async () => {
    const ctx = await setup();
    await ctx.signUp('complete');
    const res = await ctx.signin({
      email: '  Alex.Citizen@EXAMPLE.com ',
      password: details.password,
    });
    expect(res.status).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const ctx = await setup();
    await ctx.signUp('complete');
    const wrong = await ctx.signin({ email: details.email, password: 'not the password' });
    const unknown = await ctx.signin({ email: 'nobody@example.com', password: details.password });
    expect(wrong.status).toBe(400);
    expect(unknown.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: 'signin_failed' });
    expect(await unknown.json()).toEqual({ error: 'signin_failed' });
    expect(SIGNIN_FAILED_MESSAGE).not.toMatch(/registered|exist|unknown/i);
  });

  it('resumes an abandoned sign-up at its step with a signup token', async () => {
    const ctx = await setup();
    const { accountId } = await ctx.signUp('identity');
    const body = (await (
      await ctx.signin({ email: details.email, password: details.password })
    ).json()) as SigninResponse;
    expect(body).toEqual({
      step: 'identity',
      accountId,
      signupToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      signupTokenExpiresAt: T0 + SIGNUP_TOKEN_TTL_MS,
    });
    if (body.step === 'complete') throw new Error('expected a signup token');
    expect((await ctx.post('/identity', body.signupToken, identity)).status).toBe(200);
    // A signup token can't read the balance or the like: it isn't a session.
    expect((await ctx.tokens.verify(body.signupToken))?.kind).toBe('signup');
  });

  it('sends a fresh demo code when resuming at verify, replacing the old one', async () => {
    const ctx = await setup();
    const begun = await ctx.signUp('verify');
    ctx.clock.now += OTP_TTL_MS / 2; // the first code is still live, so replacing it matters
    const body = (await (
      await ctx.signin({ email: details.email, password: details.password })
    ).json()) as SigninResponse;
    if (body.step !== 'verify') throw new Error('expected step verify');
    expect(body.demoOtp).toMatch(/^\d{6}$/);
    // The first code no longer works (unless the new one happens to be the same 6 digits).
    if (body.demoOtp !== begun.demoOtp) {
      const old = await ctx.post('/otp/verify', body.signupToken, { code: begun.demoOtp });
      expect(old.status).toBe(400);
    }
    const res = await ctx.post('/otp/verify', body.signupToken, { code: body.demoOtp });
    expect(await res.json()).toEqual({ step: 'identity', phoneVerified: true });
  });

  it('needs the tool token', async () => {
    const ctx = await setup();
    const { signupToken } = await ctx.signUp('verify');
    const body = { email: details.email, password: details.password };
    expect((await ctx.signin(body, signupToken)).status).toBe(403);
    expect((await ctx.signin(body, 'x'.repeat(43))).status).toBe(401);
  });

  it('names invalid fields without echoing them', async () => {
    const ctx = await setup();
    const res = await ctx.signin({ email: 'not-an-email', password: '' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; fields: Record<string, string> };
    expect(body.error).toBe('invalid');
    expect(Object.keys(body.fields).sort()).toEqual(['email', 'password']);
    expect(JSON.stringify(body)).not.toContain('not-an-email');
  });
});

describe('GET /api/balance', () => {
  async function signedIn(ctx: Awaited<ReturnType<typeof setup>>) {
    const body = (await (
      await ctx.signin({ email: details.email, password: details.password })
    ).json()) as SigninResponse;
    if (body.step !== 'complete') throw new Error('expected a session');
    return body.sessionToken;
  }

  it("returns the signed-in account's number, name and balance, not to be cached", async () => {
    const ctx = await setup();
    const { accountId } = await ctx.signUp('complete');
    const res = await ctx.balance(await signedIn(ctx));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await res.json()) as BalanceResponse).toEqual({
      accountId,
      fullName: details.fullName,
      balanceCents: 50_000,
    });
  });

  it('works with the session token from the end of sign-up', async () => {
    const ctx = await setup();
    const begun = await ctx.signUp('deposit');
    const done = (await (
      await ctx.post('/deposit/payid/confirm', begun.signupToken, { amount: '20' })
    ).json()) as { sessionToken: string };
    expect(
      ((await (await ctx.balance(done.sessionToken)).json()) as BalanceResponse).balanceCents,
    ).toBe(2000);
  });

  it('refuses tool and signup tokens, and no token', async () => {
    const ctx = await setup();
    const { signupToken } = await ctx.signUp('identity');
    expect((await ctx.balance(signupToken)).status).toBe(403);
    expect((await ctx.balance(ctx.toolToken)).status).toBe(403);
    expect((await ctx.balance()).status).toBe(401);
  });

  it('stops working when the session expires', async () => {
    const ctx = await setup();
    await ctx.signUp('complete');
    const token = await signedIn(ctx);
    ctx.clock.now += SESSION_TOKEN_TTL_MS;
    expect((await ctx.balance(token)).status).toBe(401);
  });

  it('answers 404 account_gone after a demo reset', async () => {
    const ctx = await setup();
    await ctx.signUp('complete');
    const token = await signedIn(ctx);
    // A reset deletes tokens too; keep this one to check the account lookup on its own.
    const record = await ctx.tokens.verify(token);
    await ctx.store.resetAll();
    if (!record) throw new Error('expected a live token');
    await ctx.store.putToken({ token: await hashToken(token), ...record });
    const res = await ctx.balance(token);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'account_gone' });
  });
});
