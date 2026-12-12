import { describe, expect, it } from 'vitest';
import { PANEL_META_KEY, TOOL_RESULT_TEXT, UI_RESOURCE_URI, productsAsText } from '@cdfg/shared';
import { createMcpHandler, panelBuildId, panelResourceUri } from './server.js';

const PUBLIC_URL = 'https://cdfg-demo.example.com';
let minted = 0;
const EXPIRES_AT = Date.UTC(2026, 11, 10, 9, 10);
const handle = createMcpHandler({
  publicUrl: PUBLIC_URL,
  mintToken: async () => ({ token: `test-token-${++minted}`, expiresAt: EXPIRES_AT }),
});

/** Sends one JSON-RPC request the way Claude does, and returns the parsed result. */
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const res = await handle(
    new Request(`${PUBLIC_URL}/mcp/secret`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  expect(res.status).toBe(200);
  const body = await res.text();
  // Streamable HTTP may answer with SSE ("data: {...}") or plain JSON.
  const json = body.includes('data:')
    ? body
        .split('\n')
        .find((line) => line.startsWith('data:'))!
        .slice(5)
    : body;
  const message = JSON.parse(json) as { result?: Record<string, unknown>; error?: unknown };
  expect(message.error).toBeUndefined();
  return message.result!;
}

interface ListedTool {
  name: string;
  description: string;
  inputSchema: { properties?: object };
  _meta?: { ui?: { resourceUri?: string } };
}

const call = (name: string) => rpc('tools/call', { name, arguments: {} });

describe('panelResourceUri', () => {
  it('is stable for the same build and changes with PUBLIC_URL', () => {
    expect(panelResourceUri(PUBLIC_URL)).toBe(panelResourceUri(PUBLIC_URL));
    expect(panelResourceUri('https://other.example.com')).not.toBe(panelResourceUri(PUBLIC_URL));
  });
});

describe('MCP server', () => {
  it('initializes', async () => {
    const result = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    expect(result.serverInfo).toMatchObject({ name: 'cd-financial-group-demo' });
  });

  it('lists the three tools, with no inputs, all opening the panel', async () => {
    const { tools } = (await rpc('tools/list')) as { tools: ListedTool[] };
    expect(tools.map((t) => t.name)).toEqual([
      'show_cd_products',
      'start_cd_signup',
      'check_cd_balance',
    ]);
    for (const tool of tools) {
      expect(Object.keys(tool.inputSchema.properties ?? {}), tool.name).toEqual([]);
      expect(tool._meta?.ui?.resourceUri, tool.name).toBe(panelResourceUri(PUBLIC_URL));
    }
  });

  it('tells Claude not to advise, and not to take personal details in chat', async () => {
    const { tools } = (await rpc('tools/list')) as { tools: ListedTool[] };
    const byName = Object.fromEntries(tools.map((t) => [t.name, t.description]));
    expect(byName.show_cd_products).toMatch(/Do not recommend/);
    expect(byName.start_cd_signup).toMatch(/Never ask for or accept personal details/);
    expect(byName.check_cd_balance).toMatch(/Never ask for or accept personal details/);
  });

  it('gives the model only fixed text, and the panel its API base and a fresh token in _meta', async () => {
    const expected = {
      show_cd_products: productsAsText(),
      start_cd_signup: TOOL_RESULT_TEXT.signup,
      check_cd_balance: TOOL_RESULT_TEXT.balance,
    };
    for (const [name, text] of Object.entries(expected)) {
      const result = await call(name);
      expect(result.content, name).toEqual([{ type: 'text', text }]);
      expect(result.structuredContent, name).toBeUndefined();
      expect(result._meta, name).toEqual({
        [PANEL_META_KEY]: {
          apiBase: PUBLIC_URL,
          token: `test-token-${minted}`,
          tokenExpiresAt: EXPIRES_AT,
        },
      });
      expect(JSON.stringify(result.content), name).not.toContain('test-token');
    }
  });

  it('serves the panel as one MCP Apps HTML resource, allowed to reach only the API', async () => {
    const { resources } = (await rpc('resources/list')) as { resources: { uri: string }[] };
    const uri = panelResourceUri(PUBLIC_URL);
    expect(uri).toMatch(new RegExp(`^${UI_RESOURCE_URI}-[0-9a-f]{8}$`));
    expect(resources.map((r) => r.uri)).toEqual([uri]);

    const { contents } = (await rpc('resources/read', { uri })) as {
      contents: { mimeType: string; text: string; _meta: unknown }[];
    };
    expect(contents).toHaveLength(1);
    const [panel] = contents;
    expect(panel!.mimeType).toBe('text/html;profile=mcp-app');
    expect(panel!.text).toMatch(/^<!doctype html>/i);
    expect(panel!.text).not.toMatch(/<script[^>]+src=/); // single file: nothing to fetch
    expect(panel!.text).toContain(`<meta name="cdfg-api-base" content="${PUBLIC_URL}"`);
    expect(panel!.text).not.toContain('content="__CDFG_API_BASE__"');
    const build = panelBuildId(PUBLIC_URL);
    expect(uri).toBe(`${UI_RESOURCE_URI}-${build}`);
    expect(panel!.text).toContain(`<meta name="cdfg-build" content="${build}"`);
    expect(panel!._meta).toEqual({
      ui: { csp: { connectDomains: [PUBLIC_URL] }, prefersBorder: true },
    });
  });
});

describe('panel HTML', () => {
  it('has no payment-card autofill hints (TASKS 7.9)', async () => {
    const { default: html } = await import('@cdfg/ui');
    expect(html).not.toMatch(/cc-(?:number|name|exp|csc|type|given|family|additional)/i);
  });

  it('sends Claude only the fixed sign-up sentence (TASKS 7.10)', async () => {
    const { default: html } = await import('@cdfg/ui');
    expect(html).toContain('Sign-up completed successfully.');
    // ext-apps' own method definition plus the panel's single call: no other model context.
    expect(html.match(/updateModelContext\(/g)?.length ?? 0).toBeLessThanOrEqual(2);
  });

  it('has a sign-in form that lets password managers fill it (TASKS 8.3)', async () => {
    const { default: html } = await import('@cdfg/ui');
    expect(html).toContain('current-password');
    expect(html).toContain("That email and password don't match.");
  });

  it('stays within the size budget', async () => {
    const { default: html } = await import('@cdfg/ui');
    expect(new TextEncoder().encode(html).length).toBeLessThan(300 * 1024);
  });
});
