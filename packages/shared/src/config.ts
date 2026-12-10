import { z } from 'zod';

/**
 * Runtime configuration (DESIGN §13). Takes a plain env object so it works on Node
 * (`process.env`) and on Cloudflare Workers (the `env` binding) alike.
 * Error messages name the variable and the rule, never the value, so secrets don't reach logs.
 */

const origin = z.url({ protocol: /^https?$/ }).transform((value, ctx) => {
  const url = new URL(value);
  if (url.origin !== value.replace(/\/$/, '')) {
    ctx.addIssue({
      code: 'custom',
      message: 'must be an origin only (scheme://host[:port]), no path',
    });
    return z.NEVER;
  }
  return url.origin;
});

/**
 * One ALLOWED_ORIGINS entry: an exact origin, or `https://*.<domain>` for any single subdomain
 * label. Claude gives each conversation its own panel origin (`https://<hash>.claudemcpcontent.com`;
 * found 2026-12-10), so a fixed list can't keep up; the API token is what authorises a call.
 */
const WILDCARD = /^https:\/\/\*\.((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})$/;

const allowedOrigin = z.string().transform((value, ctx) => {
  const lower = value.toLowerCase();
  if (lower.includes('*')) {
    if (!WILDCARD.test(lower)) {
      ctx.addIssue({
        code: 'custom',
        message: 'wildcard must look like https://*.example.com (one * label, then a domain)',
      });
      return z.NEVER;
    }
    return lower;
  }
  const parsed = origin.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues)
      ctx.addIssue({ code: 'custom', message: issue.message });
    return z.NEVER;
  }
  return parsed.data;
});

/** True if `origin` is in the list, exactly or under a `https://*.<domain>` entry. */
export function isOriginAllowed(origin: string, allowed: readonly string[]): boolean {
  const candidate = origin.toLowerCase();
  return allowed.some((entry) => {
    if (entry === candidate) return true;
    const suffix = WILDCARD.exec(entry)?.[1];
    if (!suffix || !candidate.startsWith('https://') || !candidate.endsWith(`.${suffix}`)) {
      return false;
    }
    const label = candidate.slice('https://'.length, -(suffix.length + 1));
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
  });
}

const isLocalhost = (value: string) => {
  const host = new URL(value).hostname;
  return host === 'localhost' || host === '127.0.0.1';
};

const base64Bytes = (bytes: number) =>
  z.string().refine(
    (value) => {
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
      try {
        return atob(value).length === bytes;
      } catch {
        return false;
      }
    },
    { message: `must be base64 encoding exactly ${bytes} bytes (openssl rand -base64 ${bytes})` },
  );

export const configSchema = z.object({
  PUBLIC_URL: origin.refine((value) => value.startsWith('https://') || isLocalhost(value), {
    message: 'must use https (http is allowed only for localhost)',
  }),
  MCP_SECRET: z
    .string()
    .regex(
      /^[A-Za-z0-9_-]{32,}$/,
      'must be at least 32 URL-safe characters (openssl rand -hex 24)',
    ),
  ADMIN_PASSWORD: z.string().min(12, 'must be at least 12 characters'),
  ENCRYPTION_KEY: base64Bytes(32),
  ALLOWED_ORIGINS: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(allowedOrigin).min(1, 'must list at least one origin')),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
});

export type Config = z.output<typeof configSchema>;

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  // Treat empty strings as missing, so `MCP_SECRET=` in .env reads as "required".
  const cleaned = Object.fromEntries(
    Object.keys(configSchema.shape).map((key) => [key, env[key] === '' ? undefined : env[key]]),
  );
  const result = configSchema.safeParse(cleaned);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => {
        const key = issue.path.join('.') || '(root)';
        const message =
          issue.code === 'invalid_type' && issue.input === undefined
            ? 'is required'
            : issue.message;
        return `${key} ${message}`;
      }),
    );
  }
  return result.data;
}
