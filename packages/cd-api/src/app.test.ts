import { describe, expect, it, vi } from 'vitest';
import type { Config } from '@cdfg/shared';
import { createApp, redactPath, type AppLogEntry, type PanelEventEntry } from './app.js';
import { TOOL_TOKEN_TTL_MS, createTokenService } from './auth.js';
import { createFieldCipher } from './services/crypto.js';
import { MemoryStore } from './store/memory.js';
import { timingSafeEqualString } from './security.js';

const SECRET = 's'.repeat(48);
const config: Config = {
  PUBLIC_URL: 'https://cdfg-demo.example.com',
  MCP_SECRET: SECRET,
  ADMIN_PASSWORD: 'correct-horse-battery',
  ENCRYPTION_KEY: btoa('k'.repeat(32)),
  ALLOWED_ORIGINS: ['https://abc.claudemcpcontent.com'],
  PORT: 3000,
};

const cipher = await createFieldCipher(btoa('k'.repeat(32)));

function setup() {
  const mcpHandler = vi.fn(async () => new Response('mcp-ok'));
  const logs: AppLogEntry[] = [];
  const events: PanelEventEntry[] = [];
  const clock = { now: Date.UTC(2026, 11, 10, 9) };
  const store = new MemoryStore();
  const tokens = createTokenService(store, () => clock.now);
  const app = createApp({
    config,
    mcpHandler,
    tokens,
    store,
    cipher,
    now: () => clock.now,
    log: (e) => logs.push(e),
    onPanelEvent: (e) => events.push(e),
  });
  return { app, mcpHandler, logs, events, tokens, clock };
}

describe('createApp', () => {
  it('passes POST /mcp/<secret> to the MCP handler', async () => {
    const { app, mcpHandler } = setup();
    const res = await app.request(`/mcp/${SECRET}`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('mcp-ok');
    expect(mcpHandler).toHaveBeenCalledOnce();
  });

  it.each([
    ['wrong secret', `/mcp/${'x'.repeat(48)}`],
    ['secret prefix', `/mcp/${SECRET.slice(0, 20)}`],
    ['secret plus extra', `/mcp/${SECRET}x`],
    ['bare /mcp', '/mcp'],
    ['/mcp/', '/mcp/'],
    ['sub-path of the secret', `/mcp/${SECRET}/more`],
    ['root', '/'],
    ['unknown path', '/robots.txt'],
    ['unknown /api route', '/api/balance'],
    ['empty /admin', '/admin'],
  ])('returns a plain 404 for %s', async (_name, path) => {
    const { app, mcpHandler } = setup();
    const res = await app.request(path, { method: 'POST' });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not found');
    expect(mcpHandler).not.toHaveBeenCalled();
  });

  it('returns 405 for non-POST methods with the right secret', async () => {
    const { app, mcpHandler } = setup();
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const res = await app.request(`/mcp/${SECRET}`, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get('Allow')).toBe('POST');
    }
    expect(mcpHandler).not.toHaveBeenCalled();
  });

  it('sets noindex headers on every response, including 404s', async () => {
    const { app } = setup();
    for (const path of ['/', `/mcp/${SECRET}`]) {
      const res = await app.request(path, { method: 'POST' });
      expect(res.headers.get('X-Robots-Tag')).toContain('noindex');
    }
  });

  it('never logs the MCP secret', async () => {
    const { app, logs } = setup();
    await app.request(`/mcp/${SECRET}`, { method: 'POST' });
    await app.request(`/mcp/wrong-guess`, { method: 'POST' });
    expect(logs.map((l) => [l.path, l.status])).toEqual([
      ['/mcp/:secret', 200],
      ['/mcp/:secret', 404],
    ]);
    expect(JSON.stringify(logs)).not.toContain(SECRET);
  });

  it('hides error details', async () => {
    const mcpHandler = vi.fn(async () => {
      throw new Error('database password is hunter2');
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new MemoryStore();
    const app = createApp({
      config,
      mcpHandler,
      store,
      cipher,
      tokens: createTokenService(store),
    });
    const res = await app.request(`/mcp/${SECRET}`, { method: 'POST' });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('Internal error');
    expect(JSON.stringify(errors.mock.calls)).not.toContain('hunter2');
    errors.mockRestore();
  });
});

describe('/api', () => {
  const PANEL = 'https://abc.claudemcpcontent.com';

  it('answers the health check for the panel origin, with CORS headers', async () => {
    const { app } = setup();
    const res = await app.request('/api/health', { headers: { Origin: PANEL } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PANEL);
  });

  it('allows a CORS preflight from the panel origin', async () => {
    const { app } = setup();
    const res = await app.request('/api/health', {
      method: 'OPTIONS',
      headers: {
        Origin: PANEL,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, authorization',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PANEL);
    expect(res.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain(
      'authorization',
    );
  });

  it('refuses any other origin, including preflights, and logs which origin it was', async () => {
    const { app, logs } = setup();
    const evil = 'https://evil.example';
    for (const method of ['GET', 'OPTIONS']) {
      const res = await app.request('/api/health', { method, headers: { Origin: evil } });
      expect(res.status, method).toBe(403);
      expect(res.headers.get('Access-Control-Allow-Origin'), method).toBeNull();
    }
    expect(logs.map((l) => l.origin)).toEqual([evil, evil]);
  });

  it('logs a null origin for non-browser requests', async () => {
    const { app, logs } = setup();
    await app.request('/api/health');
    expect(logs[0]?.origin).toBeNull();
  });
});

describe('API tokens (GET /api/session)', () => {
  const PANEL = 'https://abc.claudemcpcontent.com';
  const get = (app: ReturnType<typeof setup>['app'], headers: Record<string, string>) =>
    app.request('/api/session', { headers: { Origin: PANEL, ...headers } });

  it('accepts a live tool token, with CORS headers', async () => {
    const { app, tokens, clock } = setup();
    const { token, expiresAt } = await tokens.mintToolToken();
    expect(expiresAt).toBe(clock.now + TOOL_TOKEN_TTL_MS);
    const res = await get(app, { Authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: 'tool', expiresAt });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PANEL);
  });

  it('accepts a session token', async () => {
    const { app, tokens } = setup();
    const { token } = await tokens.mintSessionToken('CD-10001');
    const res = await get(app, { Authorization: `Bearer ${token}` });
    expect(((await res.json()) as { kind: string }).kind).toBe('session');
  });

  it.each([
    ['no header', {}],
    ['empty bearer', { Authorization: 'Bearer ' }],
    ['wrong scheme', { Authorization: `Basic ${'a'.repeat(43)}` }],
    ['malformed token', { Authorization: 'Bearer not-a-token' }],
    ['unknown token', { Authorization: `Bearer ${'a'.repeat(43)}` }],
  ])('rejects %s with 401, readable by the panel', async (_name, headers) => {
    const { app } = setup();
    const res = await get(app, headers);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PANEL);
  });

  it('rejects a token from its expiry time', async () => {
    const { app, tokens, clock } = setup();
    const { token } = await tokens.mintToolToken();
    clock.now += TOOL_TOKEN_TTL_MS - 1;
    expect((await get(app, { Authorization: `Bearer ${token}` })).status).toBe(200);
    clock.now += 1;
    expect((await get(app, { Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it('rejects a revoked token', async () => {
    const { app, tokens } = setup();
    const { token } = await tokens.mintSessionToken('CD-10001');
    await tokens.revoke(token);
    expect((await get(app, { Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it('rejects a valid token from another origin', async () => {
    const { app, tokens } = setup();
    const { token } = await tokens.mintToolToken();
    const res = await app.request('/api/session', {
      headers: { Origin: 'https://evil.example', Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('never logs the token', async () => {
    const { app, tokens, logs } = setup();
    const { token } = await tokens.mintToolToken();
    await get(app, { Authorization: `Bearer ${token}` });
    expect(JSON.stringify(logs)).not.toContain(token);
  });
});

describe('POST /api/panel-event', () => {
  const PANEL = 'https://abc.claudemcpcontent.com';
  const send = (app: ReturnType<typeof setup>['app'], body: string, origin = PANEL) =>
    app.request('/api/panel-event', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'text/plain' },
      body,
    });

  it('records a known event with only the expected fields', async () => {
    const { app, events } = setup();
    const res = await send(
      app,
      JSON.stringify({
        event: 'connected',
        build: '3f9a2c1e',
        tool: 'start_cd_signup',
        t: 1.2,
        detail: 'x',
        extra: 'y',
      }),
    );
    expect(res.status).toBe(204);
    expect(events).toEqual([
      { event: 'connected', build: '3f9a2c1e', tool: 'start_cd_signup', t: 1.2, detail: 'x' },
    ]);
  });

  it('drops unknown tools and bad build IDs, and truncates long details', async () => {
    const { app, events } = setup();
    await send(
      app,
      JSON.stringify({ event: 'error', build: 'bad', tool: 'other', detail: 'd'.repeat(500) }),
    );
    expect(events[0]?.tool).toBeUndefined();
    expect(events[0]?.build).toBeUndefined();
    expect(events[0]?.detail).toHaveLength(200);
  });

  it('rejects unknown events, bad JSON and large bodies', async () => {
    const { app, events } = setup();
    expect((await send(app, JSON.stringify({ event: 'name', detail: 'Jane' }))).status).toBe(400);
    expect((await send(app, 'not json')).status).toBe(400);
    expect(
      (await send(app, JSON.stringify({ event: 'error', detail: 'x'.repeat(3000) }))).status,
    ).toBe(413);
    expect(events).toEqual([]);
  });

  it('refuses other origins', async () => {
    const { app, events } = setup();
    const res = await send(app, JSON.stringify({ event: 'loaded' }), 'https://evil.example');
    expect(res.status).toBe(403);
    expect(events).toEqual([]);
  });
});

describe('redactPath', () => {
  it('replaces only the secret segment', () => {
    expect(redactPath('/mcp/abc/def')).toBe('/mcp/:secret/def');
    expect(redactPath('/api/mcp/abc')).toBe('/api/mcp/abc');
  });
});

describe('timingSafeEqualString', () => {
  it('compares strings exactly', () => {
    expect(timingSafeEqualString('abc', 'abc')).toBe(true);
    expect(timingSafeEqualString('abc', 'abd')).toBe(false);
    expect(timingSafeEqualString('abc', 'abcd')).toBe(false);
    expect(timingSafeEqualString('', '')).toBe(true);
    expect(timingSafeEqualString('é', 'e')).toBe(false);
  });
});

describe('wildcard ALLOWED_ORIGINS', () => {
  it('lets any Claude panel origin through CORS, and still refuses others', async () => {
    const store = new MemoryStore();
    const app = createApp({
      config: { ...config, ALLOWED_ORIGINS: ['https://*.claudemcpcontent.com'] },
      mcpHandler: vi.fn(),
      store,
      cipher,
      tokens: createTokenService(store),
    });
    const panel = 'https://f7fd5fdef368f27d41dbe6c03653cf7c.claudemcpcontent.com';
    const preflight = await app.request('/api/signup/start', {
      method: 'OPTIONS',
      headers: {
        Origin: panel,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(panel);

    const other = await app.request('/api/health', {
      headers: { Origin: 'https://claudemcpcontent.com.evil.example' },
    });
    expect(other.status).toBe(403);
  });
});
