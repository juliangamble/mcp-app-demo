import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { PANEL_META_KEY, viewForTool, type PanelMeta, type View } from '@cdfg/shared/tools.js';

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
  /** CD Financial API base URL, from the tool result's `_meta`. */
  apiBase: string | undefined;
  /** Shown instead of the panel when connecting to the host fails. */
  error: string | undefined;
}

type Listener = (state: PanelState) => void;

let state: PanelState = {
  connected: false,
  initialView: 'products',
  apiBase: undefined,
  error: undefined,
};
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

export const app = new App({ name: 'cd-financial-group-panel', version: '0.1.0' });

function applyHostContext(context: McpUiHostContext | undefined) {
  if (!context) return;
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
}

function readPanelMeta(meta: unknown): PanelMeta | undefined {
  if (typeof meta !== 'object' || meta === null) return undefined;
  const value = (meta as Record<string, unknown>)[PANEL_META_KEY];
  if (typeof value !== 'object' || value === null) return undefined;
  const apiBase = (value as Record<string, unknown>).apiBase;
  return typeof apiBase === 'string' ? { apiBase } : undefined;
}

/**
 * Checks the panel can reach the CD Financial API directly (DESIGN §5.2). The server logs the
 * request's Origin, which is how the panel origin for ALLOWED_ORIGINS is recorded (TASKS 6.2).
 */
async function checkApi(apiBase: string) {
  try {
    const res = await fetch(`${apiBase}/api/health`);
    if (!res.ok) console.warn(`CD Financial API health check: HTTP ${res.status}`);
  } catch (err) {
    console.warn('CD Financial API unreachable from the panel (CORS or CSP?)', err);
  }
}

export async function connectToHost(): Promise<void> {
  app.onhostcontextchanged = (context) => {
    try {
      applyHostContext(context);
    } catch (err) {
      console.warn('Could not apply the host theme', err);
    }
  };
  app.ontoolresult = (result) => {
    const meta = readPanelMeta(result._meta);
    if (meta && meta.apiBase !== state.apiBase) {
      update({ apiBase: meta.apiBase });
      void checkApi(meta.apiBase);
    }
  };

  try {
    await app.connect();
  } catch (err) {
    console.error('Could not connect to the host', err);
    update({ error: 'This panel could not connect to the chat. Please try again.' });
    return;
  }
  const context = app.getHostContext();
  // Mark connected before theming, so a styling problem can't leave the panel on "Loading…".
  update({ connected: true, initialView: viewForTool(context?.toolInfo?.tool.name) });
  try {
    applyHostContext(context);
  } catch (err) {
    console.warn('Could not apply the host theme', err);
  }
}

/** Opens a link in the user's browser via the host (links can't navigate the sandboxed iframe). */
export function openExternal(url: string): void {
  void app.openLink({ url }).catch((err: unknown) => console.warn('openLink failed', err));
}
