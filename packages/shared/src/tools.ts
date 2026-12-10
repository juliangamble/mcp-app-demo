/**
 * Names and fixed strings shared by the MCP server and the in-chat panel (DESIGN §5.2, §7).
 *
 * Privacy rule: everything Claude's model receives is one of these fixed strings or the static
 * product facts. Nothing here may ever be built from user data.
 */

export const UI_RESOURCE_URI = 'ui://cdfg/app';

export const TOOL_NAMES = {
  products: 'show_cd_products',
  signup: 'start_cd_signup',
  balance: 'check_cd_balance',
} as const;

export type View = keyof typeof TOOL_NAMES;
export type ToolName = (typeof TOOL_NAMES)[View];

/** Exact text results the model receives from the UI-opening tools. */
export const TOOL_RESULT_TEXT = {
  signup: 'Sign-up form shown.',
  balance: 'Balance panel shown.',
} as const;

/** The only model-context update the panel ever sends (TASKS 7.10). */
export const SIGNUP_COMPLETED_CONTEXT = 'Sign-up completed successfully.';

/**
 * The exact `updateModelContext` parameters the panel sends when sign-up completes: this fixed
 * sentence and nothing else (no account number, name, amount or structured content), so the
 * model learns that sign-up worked and nothing about the customer (DESIGN §5.2).
 */
export function signupCompletedContext(): { content: [{ type: 'text'; text: string }] } {
  return { content: [{ type: 'text', text: SIGNUP_COMPLETED_CONTEXT }] };
}

/**
 * Data for the panel only, sent in a tool result's `_meta` (the spike confirmed the model
 * doesn't see `_meta`).
 */
export interface PanelMeta {
  apiBase: string;
  /** Bearer token for the CD Financial API, minted for this tool call (TASKS 7.4). */
  token: string;
  /** When the token stops working, in milliseconds since the epoch. */
  tokenExpiresAt: number;
}

/** Reads PanelMeta from a tool result's `_meta`, or undefined if it's missing or malformed. */
export function readPanelMeta(meta: unknown): PanelMeta | undefined {
  if (typeof meta !== 'object' || meta === null) return undefined;
  const value = (meta as Record<string, unknown>)[PANEL_META_KEY];
  if (typeof value !== 'object' || value === null) return undefined;
  const { apiBase, token, tokenExpiresAt } = value as Record<string, unknown>;
  if (typeof apiBase !== 'string' || typeof token !== 'string') return undefined;
  if (typeof tokenExpiresAt !== 'number' || !Number.isFinite(tokenExpiresAt)) return undefined;
  return { apiBase, token, tokenExpiresAt };
}

export const PANEL_META_KEY = 'cdfg';

/** Which panel view a tool opens; unknown or missing tool names show the products. */
export function viewForTool(name: string | undefined): View {
  const entry = Object.entries(TOOL_NAMES).find(([, tool]) => tool === name);
  return entry ? (entry[0] as View) : 'products';
}

/**
 * The server writes the API base URL into the panel HTML (a meta tag) when serving it, so the
 * panel can reach the API before any tool result arrives.
 */
export const API_BASE_META_NAME = 'cdfg-api-base';
export const API_BASE_PLACEHOLDER = '__CDFG_API_BASE__';

/**
 * Build ID: a hash of the panel HTML and PUBLIC_URL, written into the panel (shown in its
 * footer, sent with diagnostics) and used in its resource URI, so every panel can be traced to
 * the build that served it.
 */
export const BUILD_META_NAME = 'cdfg-build';
export const BUILD_PLACEHOLDER = '__CDFG_BUILD__';
export const BUILD_ID_PATTERN = /^[0-9a-f]{8}$/;

/**
 * Panel lifecycle events the panel reports to `POST /api/panel-event` (diagnostics). Only these
 * fixed names, a tool name and a short technical detail are sent: never user data.
 */
export const PANEL_EVENTS = [
  'loaded',
  'connect-start',
  'connected',
  'connect-error',
  'tool-input',
  'tool-result',
  'tool-cancelled',
  'model-context',
  'still-waiting',
  'error',
] as const;
export type PanelEvent = (typeof PANEL_EVENTS)[number];
