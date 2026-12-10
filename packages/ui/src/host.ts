import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import {
  API_BASE_META_NAME,
  API_BASE_PLACEHOLDER,
  BUILD_META_NAME,
  BUILD_PLACEHOLDER,
  readPanelMeta,
  signupCompletedContext,
  viewForTool,
  type PanelEvent,
  type View,
} from '@cdfg/shared/tools.js';

/**
 * Connection to Claude (the MCP Apps host) and the panel's session state.
 *
 * Session state lives in memory only (DESIGN §20): no cookies, localStorage or sessionStorage,
 * so closing the panel forgets everything. ESLint forbids those storage APIs in this package.
 */

export interface PanelState {
  connected: boolean;
  /** The view the opening tool asked for. */
  initialView: View;
  /** Where the connection to the host has got to, shown while loading. */
  stage: string;
  /** Shown instead of the panel when connecting to the host fails. */
  error: string | undefined;
  /** True once the tool result's API token has arrived (TASKS 7.4). */
  apiReady: boolean;
}

type Listener = (state: PanelState) => void;

let state: PanelState = {
  connected: false,
  initialView: 'products',
  stage: 'Starting',
  error: undefined,
  apiReady: false,
};

/**
 * The API token from the tool result's `_meta`. Kept outside PanelState so it never ends up in
 * rendered output or diagnostics; memory only, like everything else here.
 */
let apiToken: { value: string; expiresAt: number } | undefined;
const listeners = new Set<Listener>();

function update(patch: Partial<PanelState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener(state);
}

export function getState(): PanelState {
  return state;
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function readMeta(name: string, placeholder: string): string | undefined {
  const value = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content.trim();
  return value && value !== placeholder ? value : undefined;
}

/** CD Financial API base URL, written into the HTML by the server when it serves the panel. */
export const API_BASE = readMeta(API_BASE_META_NAME, API_BASE_PLACEHOLDER);

/** Build ID of this panel, written in by the server (shown in the footer, sent with reports). */
export const BUILD_ID = readMeta(BUILD_META_NAME, BUILD_PLACEHOLDER);

const startedAt = performance.now();
const seconds = () => Math.round((performance.now() - startedAt) / 100) / 10;

/**
 * Reports a lifecycle event to the server log (diagnostics; DEV-NOTES). Sends only fixed event
 * names, the tool name and short technical details, never anything the user typed. Uses a
 * text/plain body so the browser sends it without a CORS preflight.
 */
export function report(event: PanelEvent, detail?: string): void {
  if (!API_BASE) return;
  const body = JSON.stringify({
    event,
    build: BUILD_ID,
    detail: detail?.slice(0, 200),
    tool: app.getHostContext()?.toolInfo?.tool.name,
    t: seconds(),
  });
  void fetch(`${API_BASE}/api/panel-event`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body,
    keepalive: true,
  }).catch(() => undefined);
}

const errorText = (err: unknown) =>
  err instanceof Error ? `${err.name}: ${err.message}` : String(err);

export const app = new App({ name: 'cd-financial-group-panel', version: '0.1.0' });

function applyHostContext(context: McpUiHostContext | undefined) {
  if (!context) return;
  try {
    if (context.theme) applyDocumentTheme(context.theme);
    if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
    if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
  } catch (err) {
    report('error', `theme: ${errorText(err)}`);
  }
}

export async function connectToHost(): Promise<void> {
  report('loaded');
  window.addEventListener('error', (e) => report('error', `window: ${e.message}`));
  window.addEventListener('unhandledrejection', (e) =>
    report('error', `unhandled: ${errorText(e.reason)}`),
  );

  // While waiting, show (and log) how long it has taken, so a hang is visible and diagnosable.
  const waiting = setInterval(() => {
    if (state.connected || state.error) return clearInterval(waiting);
    const s = Math.round(seconds());
    if (s === 5 || s === 20 || s === 60) report('still-waiting', state.stage);
    update({ stage: state.stage.replace(/ \(\d+ s\)$/, '') + ` (${s} s)` });
  }, 1000);

  app.onhostcontextchanged = (context) => applyHostContext(context);
  app.ontoolinput = () => report('tool-input');
  app.ontoolresult = (result) => {
    const meta = readPanelMeta(result._meta);
    if (meta) {
      apiToken = { value: meta.token, expiresAt: meta.tokenExpiresAt };
      update({ apiReady: true });
      // Proves the token works end to end; the server log shows GET /api/session 200 (or 401).
      void apiFetch('/session');
    }
    report('tool-result', meta ? 'token' : 'no-token');
  };
  app.ontoolcancelled = () => report('tool-cancelled');
  app.onerror = (err) => report('error', `protocol: ${errorText(err)}`);

  update({ stage: 'Connecting to Claude' });
  report('connect-start');
  try {
    await app.connect();
  } catch (err) {
    report('connect-error', errorText(err));
    update({ error: 'This panel could not connect to the chat. Please try again.' });
    return;
  }

  const context = app.getHostContext();
  const tool = context?.toolInfo?.tool.name;
  report('connected', `host=${app.getHostVersion()?.name ?? '?'} theme=${context?.theme ?? '?'}`);
  // Mark connected before theming, so a styling problem can't leave the panel on "Loading…".
  update({ connected: true, initialView: viewForTool(tool) });
  applyHostContext(context);
  void checkApi();
}

/**
 * Checks the panel can reach the CD Financial API directly (DESIGN §5.2). The server logs the
 * request's Origin, which is how the panel origin for ALLOWED_ORIGINS is recorded (TASKS 6.2).
 */
async function checkApi() {
  if (!API_BASE) return;
  try {
    const res = await fetch(`${API_BASE}/api/health`);
    if (!res.ok) report('error', `health: HTTP ${res.status}`);
  } catch (err) {
    report('error', `health: ${errorText(err)}`);
  }
}

/** The API's answer: the HTTP status and the parsed JSON body (undefined if there wasn't one). */
export interface ApiResult<T> {
  ok: boolean;
  status: number;
  body: T | undefined;
}

/**
 * Calls the CD Financial API directly (not through Claude) with a Bearer token: the tool
 * result's token by default, or `token` (e.g. the signup token, which sign-up keeps in memory).
 * Status 0 means the request never got an answer (offline, CORS or no token yet); 401 means
 * the token is missing or expired, and the user should ask Claude to open the panel again.
 */
export async function apiFetch<T>(
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown; token?: string } = {},
): Promise<ApiResult<T>> {
  if (!API_BASE) return { ok: false, status: 0, body: undefined };
  const token = init.token ?? apiToken?.value;
  if (!token) return { ok: false, status: 0, body: undefined };
  if (!init.token && apiToken && Date.now() >= apiToken.expiresAt) {
    return { ok: false, status: 401, body: undefined };
  }
  try {
    const res = await fetch(`${API_BASE}/api${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: init.body === undefined ? null : JSON.stringify(init.body),
    });
    const body = (await res.json().catch(() => undefined)) as T | undefined;
    if (res.status === 401) report('error', `api ${path}: HTTP 401`);
    return { ok: res.ok, status: res.status, body };
  } catch (err) {
    report('error', `api ${path}: ${errorText(err)}`);
    return { ok: false, status: 0, body: undefined };
  }
}

/**
 * Tells Claude that sign-up finished (TASKS 7.10), with the fixed sentence only. The host passes
 * it to the model with the user's next message. Returns false if the host refused it.
 */
export async function reportSignupCompleted(): Promise<boolean> {
  try {
    await app.updateModelContext(signupCompletedContext());
    report('model-context', 'signup-completed');
    return true;
  } catch (err) {
    report('error', `updateModelContext: ${errorText(err)}`);
    return false;
  }
}

/** Opens a link in the user's browser via the host (links can't navigate the sandboxed iframe). */
export function openExternal(url: string): void {
  void app
    .openLink({ url })
    .catch((err: unknown) => report('error', `openLink: ${errorText(err)}`));
}
