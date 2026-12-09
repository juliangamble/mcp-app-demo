import { describe, expect, it } from 'vitest';
import { TOOL_NAMES, viewForTool } from './tools.js';

describe('viewForTool', () => {
  it('maps each tool to its view', () => {
    expect(viewForTool(TOOL_NAMES.products)).toBe('products');
    expect(viewForTool(TOOL_NAMES.signup)).toBe('signup');
    expect(viewForTool(TOOL_NAMES.balance)).toBe('balance');
  });

  it('falls back to products for unknown or missing tools', () => {
    expect(viewForTool(undefined)).toBe('products');
    expect(viewForTool('something_else')).toBe('products');
  });
});
