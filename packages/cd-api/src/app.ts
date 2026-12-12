import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  BUILD_ID_PATTERN,
  isOriginAllowed,
  PANEL_EVENTS,
  TOOL_NAMES,
  type Config,
  type PanelEvent,
} from '@cdfg/shared';
import { requireToken, type AuthVariables, type TokenService } from './auth.js';
import { registerBalanceRoutes } from './routes/balance.js';
import { registerSigninRoutes } from './routes/signin.js';
import { registerSignupRoutes } from './routes/signup.js';
import { timingSafeEqualString } from './security.js';
import type { FieldCipher } from './services/crypto.js';
import type { Store } from './store/types.js';

/**
 * The HTTP app shared by the Node entry and (later) the Workers entry (DESIGN §5, §11).
 *
 *   /mcp/<MCP_SECRET>  MCP endpoint (handler injected, so this package doesn't depend on MCP)
 *   /api/*             CD Financial API, called directly by the panel (CORS: ALLOWED_ORIGINS only;
 *                      every route except /health and /panel-event needs a Bearer token)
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
  /** Browser Origin header, if any (not personal data). Shows the panel's origin for CORS. */
  origin: string | null;
}

/** A panel lifecycle event (diagnostics): fixed names and technical details only. */
export interface PanelEventEntry {
  event: PanelEvent;
  /** Build ID of the panel that sent it. */
  build: string | undefined;
  detail: string | undefined;
  tool: string | undefined;
  /** Seconds since the panel loaded. */
  t: number | undefined;
}

export interface AppDeps {
  config: Config;
  mcpHandler: McpHandler;
  /** Verifies API tokens; the same service mints the tool tokens the MCP server hands out. */
  tokens: TokenService;
  store: Store;
  /** Encrypts licence and card numbers (built from ENCRYPTION_KEY). */
  cipher: FieldCipher;
  /** Clock, in milliseconds since the epoch (tests pass a fixed one). */
  now?: () => number;
  log?: (entry: AppLogEntry) => void;
  onPanelEvent?: (entry: PanelEventEntry) => void;
}

const TOOLS = new Set<string>(Object.values(TOOL_NAMES));
const EVENTS = new Set<string>(PANEL_EVENTS);

/** Parses a panel event body, keeping only expected fields and shapes. */
export function parsePanelEvent(body: string): PanelEventEntry | undefined {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof data !== 'object' || data === null) return undefined;
  const { event, build, detail, tool, t } = data as Record<string, unknown>;
  if (typeof event !== 'string' || !EVENTS.has(event)) return undefined;
  return {
    event: event as PanelEvent,
    build: typeof build === 'string' && BUILD_ID_PATTERN.test(build) ? build : undefined,
    detail: typeof detail === 'string' ? detail.slice(0, 200) : undefined,
    tool: typeof tool === 'string' && TOOLS.has(tool) ? tool : undefined,
    t: typeof t === 'number' && Number.isFinite(t) ? t : undefined,
  };
}

/** Replaces the secret segment of an MCP path so it never appears in logs. */
export function redactPath(path: string): string {
  return path.replace(/^\/mcp\/[^/]+/, '/mcp/:secret');
}

export function createApp({
  config,
  mcpHandler,
  tokens,
  store,
  cipher,
  now = Date.now,
  log,
  onPanelEvent,
}: AppDeps): Hono {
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
      origin: c.req.header('origin') ?? null,
    });
  });

  app.all('/mcp/:secret', async (c) => {
    if (!timingSafeEqualString(c.req.param('secret'), config.MCP_SECRET)) return c.notFound();
    // Stateless server: no SSE stream on GET and no sessions to DELETE.
    if (c.req.method !== 'POST') return c.body(null, 405, { Allow: 'POST' });
    return mcpHandler(c.req.raw);
  });

  const api = new Hono<{ Variables: AuthVariables }>();
  // Browsers calling the API must come from Claude's panel origin(s). A request from any other
  // origin is refused outright (not just left without CORS headers), and the log shows the
  // rejected origin, which is how a new panel origin is found (TASKS 6.2).
  api.use(async (c, next) => {
    const origin = c.req.header('origin');
    if (origin && !isOriginAllowed(origin, config.ALLOWED_ORIGINS)) {
      return c.text('Forbidden origin', 403);
    }
    await next();
  });
  api.use(
    cors({
      origin: (origin) => (isOriginAllowed(origin, config.ALLOWED_ORIGINS) ? origin : null),
      allowMethods: ['GET', 'POST'],
      allowHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    }),
  );
  api.get('/health', (c) => c.json({ ok: true }));
  // Panel lifecycle diagnostics (text/plain, so no CORS preflight). Small bodies only.
  api.post('/panel-event', async (c) => {
    const length = Number(c.req.header('content-length') ?? '0');
    if (length > 2048) return c.body(null, 413);
    const body = await c.req.text();
    if (body.length > 2048) return c.body(null, 413);
    const entry = parsePanelEvent(body);
    if (!entry) return c.body(null, 400);
    onPanelEvent?.(entry);
    return c.body(null, 204);
  });
  // What the panel's token allows, and until when. No account details: the panel knows those.
  api.get('/session', requireToken(tokens), (c) => {
    const { kind, expiresAt } = c.get('auth');
    return c.json({ kind, expiresAt });
  });
  registerSignupRoutes(api, { store, tokens, cipher, now });
  registerSigninRoutes(api, { store, tokens, now });
  registerBalanceRoutes(api, { store, tokens });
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
