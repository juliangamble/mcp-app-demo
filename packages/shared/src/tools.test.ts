import { describe, expect, it } from 'vitest';
import {
  PANEL_META_KEY,
  TOOL_NAMES,
  readPanelMeta,
  signupCompletedContext,
  viewForTool,
} from './tools.js';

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

describe('readPanelMeta', () => {
  const meta = { apiBase: 'https://api.example', token: 't'.repeat(43), tokenExpiresAt: 1 };

  it('reads the panel data from a tool result _meta', () => {
    expect(readPanelMeta({ [PANEL_META_KEY]: meta, other: 1 })).toEqual(meta);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['no key', {}],
    ['not an object', { [PANEL_META_KEY]: 'x' }],
    ['no token', { [PANEL_META_KEY]: { ...meta, token: undefined } }],
    ['bad expiry', { [PANEL_META_KEY]: { ...meta, tokenExpiresAt: 'soon' } }],
    ['NaN expiry', { [PANEL_META_KEY]: { ...meta, tokenExpiresAt: NaN } }],
  ])('returns undefined when %s', (_name, input) => {
    expect(readPanelMeta(input)).toBeUndefined();
  });
});

describe('signupCompletedContext (TASKS 7.10)', () => {
  it('is exactly the fixed sentence, as text, and nothing else', () => {
    expect(signupCompletedContext()).toStrictEqual({
      content: [{ type: 'text', text: 'Sign-up completed successfully.' }],
    });
  });
});
