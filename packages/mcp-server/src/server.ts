import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import panelHtml from '@cdfg/ui';
import {
  API_BASE_PLACEHOLDER,
  BUILD_PLACEHOLDER,
  PANEL_META_KEY,
  TOOL_NAMES,
  TOOL_RESULT_TEXT,
  UI_RESOURCE_URI,
  productsAsText,
  type PanelMeta,
} from '@cdfg/shared';

/**
 * The CD Financial Group MCP server (DESIGN §7). Runtime-agnostic: it uses only the
 * Web-standard transport, so the same code serves Node (via Hono) and Cloudflare Workers.
 *
 * Privacy rule (DESIGN §5.2): tools take no input, and what the model receives is only static
 * product facts or fixed status strings. Panel-only data goes in the result's `_meta`.
 */

export const SERVER_INFO = { name: 'cd-financial-group-demo', version: '0.2.0' } as const;

export interface McpServerOptions {
  /** Origin of the CD Financial API, which the panel calls directly (CSP connectDomains). */
  publicUrl: string;
  /**
   * Mints a short-lived API token for the panel opened by one tool call (cd-api's
   * TokenService.mintToolToken; injected so this package doesn't depend on the store).
   */
  mintToken: () => Promise<{ token: string; expiresAt: number }>;
}

/** Guidance repeated in tool descriptions so Claude presents facts without advising (DESIGN §6). */
const NEUTRAL =
  'Present this information neutrally and factually. Do not recommend, rank or compare products, ' +
  "and do not ask about the user's personal circumstances. This is an internal demo with fictional products.";

/** Personal details belong in the panel, which sends them straight to CD (DESIGN §5.2). */
const NO_DETAILS_IN_CHAT =
  'Never ask for or accept personal details (name, email, password, phone, licence, amounts) in the chat: ' +
  'the user enters them only in the panel, which sends them directly to CD Financial Group.';

/** FNV-1a, 32-bit: a small synchronous content hash (not for security). */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };
const escapeAttribute = (value: string) => value.replace(/[&"<>]/g, (c) => ESCAPES[c] ?? c);

/** Build ID for this panel build and PUBLIC_URL (see BUILD_META_NAME). */
export function panelBuildId(publicUrl: string): string {
  return fnv1a(`${panelHtml}\n${publicUrl}`);
}

/**
 * The panel's resource URI, with the build ID. Claude caches UI resources by URI, and kept
 * showing an old build after the server changed (2026-12-09). A new build or PUBLIC_URL gives a
 * new URI, so Claude has to fetch the current panel.
 */
export function panelResourceUri(publicUrl: string): string {
  return `${UI_RESOURCE_URI}-${panelBuildId(publicUrl)}`;
}

/** Replaces a meta tag's content placeholder (the panel's script also contains the placeholder). */
function fillMeta(html: string, placeholder: string, value: string): string {
  const attribute = `content="${placeholder}"`;
  if (!html.includes(attribute)) throw new Error(`Panel HTML has no ${placeholder} meta tag`);
  return html.replace(attribute, `content="${escapeAttribute(value)}"`);
}

/** The panel HTML with the API base URL and build ID written in. */
export function panelHtmlFor(publicUrl: string): string {
  const withApi = fillMeta(panelHtml, API_BASE_PLACEHOLDER, publicUrl);
  return fillMeta(withApi, BUILD_PLACEHOLDER, panelBuildId(publicUrl));
}

export function createMcpServer({ publicUrl, mintToken }: McpServerOptions): McpServer {
  const server = new McpServer(SERVER_INFO);
  const html = panelHtmlFor(publicUrl);
  const uri = panelResourceUri(publicUrl);
  const UI_META = { ui: { resourceUri: uri } };
  // A fresh token per tool call, in _meta only: the model never sees it (spike 2.5).
  const panelMeta = async (): Promise<Record<string, PanelMeta>> => {
    const { token, expiresAt } = await mintToken();
    return { [PANEL_META_KEY]: { apiBase: publicUrl, token, tokenExpiresAt: expiresAt } };
  };

  registerAppTool(
    server,
    TOOL_NAMES.products,
    {
      title: 'Show CD Financial Group products',
      description:
        'Shows factual information about CD Financial Group (fictional demo brand) products in an ' +
        'interactive panel: the CD Cash Account, a 12-month term deposit and a managed fund. ' +
        `The panel also lets the user open a CD Cash Account. Takes no input. ${NEUTRAL}`,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: UI_META,
    },
    async () => ({
      content: [{ type: 'text', text: productsAsText() }],
      _meta: await panelMeta(),
    }),
  );

  registerAppTool(
    server,
    TOOL_NAMES.signup,
    {
      title: 'Open a CD Cash Account',
      description:
        'Opens the CD Financial Group sign-up form for a CD Cash Account in an interactive panel. ' +
        `Use it when the user wants to open an account or sign up. Takes no input. ${NO_DETAILS_IN_CHAT}`,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: UI_META,
    },
    async () => ({
      content: [{ type: 'text', text: TOOL_RESULT_TEXT.signup }],
      _meta: await panelMeta(),
    }),
  );

  registerAppTool(
    server,
    TOOL_NAMES.balance,
    {
      title: 'Check CD Cash Account balance',
      description:
        'Opens a panel where the user signs in to see their CD Cash Account balance. The balance is ' +
        'shown only in the panel; you will not receive it. Takes no input. ' +
        NO_DETAILS_IN_CHAT,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: UI_META,
    },
    async () => ({
      content: [{ type: 'text', text: TOOL_RESULT_TEXT.balance }],
      _meta: await panelMeta(),
    }),
  );

  registerAppResource(
    server,
    'CD Financial Group panel',
    uri,
    { description: 'CD Financial Group in-chat panel (internal demo)' },
    async () => ({
      contents: [
        {
          uri,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          // CSP belongs on the resource content (hosts ignore it on the tool): allow the panel to
          // call the CD Financial API directly and nothing else.
          _meta: { ui: { csp: { connectDomains: [publicUrl] }, prefersBorder: true } },
        },
      ],
    }),
  );

  return server;
}

/**
 * Returns a stateless MCP request handler: a fresh server + transport per request, as in the
 * spike (which Claude web accepted). Only POST carries MCP messages; callers send 405 otherwise.
 */
export function createMcpHandler(
  options: McpServerOptions,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const server = createMcpServer(options);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    // No explicit close: the SSE response body may still be streaming when this returns. Both
    // objects are per-request and are collected once the response completes (the SDK's own
    // stateless Hono example does the same).
    return transport.handleRequest(request);
  };
}
