import { Hono } from 'hono';
import type { Config } from '@cdfg/shared';
import { timingSafeEqualString } from './security.js';

/**
 * The HTTP app shared by the Node entry and (later) the Workers entry (DESIGN §5, §11).
 *
 *   /mcp/<MCP_SECRET>  MCP endpoint (handler injected, so this package doesn't depend on MCP)
 *   /api/*             CD Financial API (routes arrive in step 7)
 *   /admin             admin page (step 9)
 *
 * Anything else, including a wrong MCP secret, is a plain 404, so the server reveals nothing.
 */

export type McpHandler = (request: Request) => Promise<Response>;

export interface AppLogEntry {
  method: string;
  /** Path with the MCP secret replaced, safe to log. */
  path: string;
  status: number;
  ms: number;
}

export interface AppDeps {
  config: Config;
  mcpHandler: McpHandler;
  log?: (entry: AppLogEntry) => void;
}

/** Replaces the secret segment of an MCP path so it never appears in logs. */
export function redactPath(path: string): string {
  return path.replace(/^\/mcp\/[^/]+/, '/mcp/:secret');
}

export function createApp({ config, mcpHandler, log }: AppDeps): Hono {
  const app = new Hono();

  app.use(async (c, next) => {
    const started = Date.now();
    await next();
    c.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Content-Type-Options', 'nosniff');
    log?.({
      method: c.req.method,
      path: redactPath(c.req.path),
      status: c.res.status,
      ms: Date.now() - started,
    });
  });

  app.all('/mcp/:secret', async (c) => {
    if (!timingSafeEqualString(c.req.param('secret'), config.MCP_SECRET)) return c.notFound();
    // Stateless server: no SSE stream on GET and no sessions to DELETE.
    if (c.req.method !== 'POST') return c.body(null, 405, { Allow: 'POST' });
    return mcpHandler(c.req.raw);
  });

  const api = new Hono();
  app.route('/api', api);

  const admin = new Hono();
  app.route('/admin', admin);

  app.notFound((c) => c.text('Not found', 404));
  app.onError((err, c) => {
    console.error('Unhandled error:', err.name);
    return c.text('Internal error', 500);
  });

  return app;
}
