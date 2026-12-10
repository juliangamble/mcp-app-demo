import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApp, createFieldCipher, createTokenService } from '@cdfg/cd-api';
import type { Config } from '@cdfg/shared';
import { SqliteStore } from './sqlite-store.js';

/**
 * The whole sign-up against a real SQLite file (TASKS 7.7 "done when"): afterwards, neither the account
 * row nor any byte of the database files contains the licence number, card number or password.
 */

const PANEL = 'https://abc.claudemcpcontent.com';
const config: Config = {
  PUBLIC_URL: 'https://cdfg-demo.example.com',
  MCP_SECRET: 's'.repeat(48),
  ADMIN_PASSWORD: 'correct-horse-battery',
  ENCRYPTION_KEY: btoa('k'.repeat(32)),
  ALLOWED_ORIGINS: [PANEL],
  PORT: 3000,
};

// Distinctive values, so a match in the raw bytes can't be a coincidence.
const PASSWORD = 'plaintext-password-marker';
const LICENCE = 'QX7Z9W4K2M';
const CARD = 'CJ8R5T3V1N';

describe('sign-up stored in SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cdfg-flow-'));
  const path = join(dir, 'flow.sqlite');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps the licence, card and password out of the database in readable form', async () => {
    const store = SqliteStore.open(path);
    const tokens = createTokenService(store);
    const app = createApp({
      config,
      mcpHandler: vi.fn(),
      tokens,
      store,
      cipher: await createFieldCipher(config.ENCRYPTION_KEY),
    });
    const post = async (route: string, token: string, body: unknown) => {
      const res = await app.request(`/api${route}`, {
        method: 'POST',
        headers: {
          Origin: PANEL,
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      expect(res.status, route).toBeLessThan(300);
      return res.json() as Promise<Record<string, unknown>>;
    };

    const tool = await tokens.mintToolToken();
    const begun = await post('/signup/start', tool.token, {
      fullName: 'Flow Test',
      email: 'flow@example.com',
      password: PASSWORD,
      mobile: '0412 345 678',
    });
    const signupToken = String(begun.signupToken);
    await post('/otp/verify', signupToken, { code: begun.demoOtp });
    await post('/identity', signupToken, {
      licenceState: 'NSW',
      licenceNumber: LICENCE,
      cardNumber: CARD,
      consent: true,
    });
    const done = await post('/deposit/payid/confirm', signupToken, { amount: '250' });
    expect(done).toMatchObject({ step: 'complete', balanceCents: 25_000 });
    expect(await store.balanceCents(String(begun.accountId))).toBe(25_000);
    store.close();

    const raw = new DatabaseSync(path);
    const row = raw.prepare('SELECT * FROM accounts').get() as Record<string, unknown>;
    raw.close();
    expect(row.licence_last3).toBe(LICENCE.slice(-3));
    expect(row.signup_step).toBe('complete');
    expect(String(row.licence_number_enc)).toMatch(/^v1\./);
    expect(String(row.licence_card_enc)).toMatch(/^v1\./);

    const rowText = JSON.stringify(row);
    // Every database file (main, WAL, shared memory), byte for byte.
    const files = readdirSync(dir).map((name) => readFileSync(join(dir, name)));
    for (const secret of [LICENCE, CARD, PASSWORD, LICENCE.slice(0, 7)]) {
      expect(rowText, secret).not.toContain(secret);
      for (const bytes of files) expect(bytes.includes(secret), secret).toBe(false);
    }
  });
});
