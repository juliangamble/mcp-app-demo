import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const valid = {
  PUBLIC_URL: 'https://cdfg-demo.example.com',
  MCP_SECRET: 'a'.repeat(48),
  ADMIN_PASSWORD: 'correct-horse-battery',
  ENCRYPTION_KEY: btoa('k'.repeat(32)),
  ALLOWED_ORIGINS: 'https://abc123.claudemcpcontent.com, https://def456.claudemcpcontent.com',
};

function problems(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  throw new Error('expected a ConfigError');
}

describe('loadConfig', () => {
  it('accepts a valid env and normalises values', () => {
    const config = loadConfig({ ...valid, PUBLIC_URL: 'https://cdfg-demo.example.com/' });
    expect(config.PUBLIC_URL).toBe('https://cdfg-demo.example.com');
    expect(config.ALLOWED_ORIGINS).toEqual([
      'https://abc123.claudemcpcontent.com',
      'https://def456.claudemcpcontent.com',
    ]);
    expect(config.PORT).toBe(3000);
  });

  it('reads PORT as a number', () => {
    expect(loadConfig({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it('allows http only for localhost', () => {
    expect(loadConfig({ ...valid, PUBLIC_URL: 'http://localhost:3000' }).PUBLIC_URL).toBe(
      'http://localhost:3000',
    );
    expect(problems({ ...valid, PUBLIC_URL: 'http://example.com' })).toEqual([
      'PUBLIC_URL must use https (http is allowed only for localhost)',
    ]);
  });

  it('rejects a PUBLIC_URL with a path', () => {
    expect(problems({ ...valid, PUBLIC_URL: 'https://example.com/mcp' })[0]).toMatch(
      /^PUBLIC_URL /,
    );
  });

  it('reports every missing variable, treating empty strings as missing', () => {
    expect(problems({ MCP_SECRET: '' })).toEqual([
      'PUBLIC_URL is required',
      'MCP_SECRET is required',
      'ADMIN_PASSWORD is required',
      'ENCRYPTION_KEY is required',
      'ALLOWED_ORIGINS is required',
    ]);
  });

  it('rejects weak or malformed secrets', () => {
    expect(problems({ ...valid, MCP_SECRET: 'short' })[0]).toMatch(
      /^MCP_SECRET must be at least 32/,
    );
    expect(problems({ ...valid, ADMIN_PASSWORD: 'short' })[0]).toMatch(/^ADMIN_PASSWORD /);
    expect(problems({ ...valid, ENCRYPTION_KEY: btoa('k'.repeat(16)) })[0]).toMatch(
      /^ENCRYPTION_KEY must be base64 encoding exactly 32 bytes/,
    );
    expect(problems({ ...valid, ENCRYPTION_KEY: 'not base64!' })[0]).toMatch(/^ENCRYPTION_KEY /);
  });

  it('rejects bad origins', () => {
    expect(problems({ ...valid, ALLOWED_ORIGINS: ' , ' })[0]).toMatch(/^ALLOWED_ORIGINS /);
    expect(problems({ ...valid, ALLOWED_ORIGINS: 'https://ok.example, nope' })[0]).toMatch(
      /^ALLOWED_ORIGINS\.1 /,
    );
  });

  it('never includes secret values in the error message', () => {
    const secret = 'leaky-secret-value';
    try {
      loadConfig({ ...valid, MCP_SECRET: secret, ADMIN_PASSWORD: 'x', ENCRYPTION_KEY: secret });
    } catch (err) {
      expect(String(err)).not.toContain(secret);
      return;
    }
    throw new Error('expected a ConfigError');
  });
});
