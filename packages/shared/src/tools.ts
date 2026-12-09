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
 * Data for the panel only, sent in a tool result's `_meta` (the spike confirmed the model
 * doesn't see `_meta`). The API token joins this in step 7.
 */
export interface PanelMeta {
  apiBase: string;
}

export const PANEL_META_KEY = 'cdfg';

/** Which panel view a tool opens; unknown or missing tool names show the products. */
export function viewForTool(name: string | undefined): View {
  const entry = Object.entries(TOOL_NAMES).find(([, tool]) => tool === name);
  return entry ? (entry[0] as View) : 'products';
}
