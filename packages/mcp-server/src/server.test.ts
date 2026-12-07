import { describe, expect, it } from 'vitest';
import { productsAsText } from '@cdfg/shared';
import { handleMcpRequest } from './server.js';

/** Sends one JSON-RPC request the way Claude does, and returns the parsed result. */
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const res = await handleMcpRequest(
    new Request('https://cdfg-demo.example.com/mcp/secret', {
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

describe('MCP server', () => {
  it('initializes', async () => {
    const result = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    expect(result.serverInfo).toMatchObject({ name: 'cd-financial-group-demo' });
  });

  it('lists show_cd_products with no inputs and a neutral description', async () => {
    const { tools } = (await rpc('tools/list')) as {
      tools: { name: string; description: string; inputSchema: { properties?: object } }[];
    };
    expect(tools.map((t) => t.name)).toEqual(['show_cd_products']);
    const [tool] = tools;
    expect(Object.keys(tool!.inputSchema.properties ?? {})).toEqual([]);
    expect(tool!.description).toMatch(/Do not recommend/);
  });

  it('returns only the product facts text', async () => {
    const result = await rpc('tools/call', { name: 'show_cd_products', arguments: {} });
    expect(result.content).toEqual([{ type: 'text', text: productsAsText() }]);
    expect(result.structuredContent).toBeUndefined();
    expect(result.isError).toBeFalsy();
  });
});
