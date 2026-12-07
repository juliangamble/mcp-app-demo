import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { productsAsText } from '@cdfg/shared';

/**
 * The CD Financial Group MCP server (DESIGN §7). Runtime-agnostic: it uses only the
 * Web-standard transport, so the same code serves Node (via Hono) and Cloudflare Workers.
 *
 * Privacy rule (DESIGN §5.2): tools take no personal data as input, and results contain only
 * static product facts or fixed status strings.
 */

export const SERVER_INFO = { name: 'cd-financial-group-demo', version: '0.1.0' } as const;

/** Guidance repeated in tool descriptions so Claude presents facts without advising (DESIGN §6). */
const NEUTRAL =
  'Present this information neutrally and factually. Do not recommend, rank or compare products, ' +
  "and do not ask about the user's personal circumstances. This is an internal demo with fictional products.";

export function createMcpServer(): McpServer {
  const server = new McpServer(SERVER_INFO);

  server.registerTool(
    'show_cd_products',
    {
      title: 'Show CD Financial Group products',
      description:
        'Shows factual information about CD Financial Group (fictional demo brand) products: ' +
        `the CD Cash Account, a 12-month term deposit and a managed fund. Takes no input. ${NEUTRAL}`,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => ({
      content: [{ type: 'text', text: productsAsText() }],
    }),
  );

  return server;
}

/**
 * Handles one MCP request statelessly: a fresh server + transport per request, as in the spike
 * (which Claude web accepted). Only POST carries MCP messages; callers should send 405 for
 * other methods.
 */
export async function handleMcpRequest(request: Request): Promise<Response> {
  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  // No explicit close: the SSE response body may still be streaming when this returns. Both
  // objects are per-request and are collected once the response completes (the SDK's own
  // stateless Hono example does the same).
  return transport.handleRequest(request);
}
