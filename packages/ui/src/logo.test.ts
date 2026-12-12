import { describe, expect, it } from 'vitest';
import { LOGO_SVG } from './logo.js';

describe('LOGO_SVG', () => {
  it('lets the whole wordmark follow the theme (TASKS 6.4)', () => {
    expect(LOGO_SVG).not.toContain('<?xml');
    expect(LOGO_SVG).not.toContain('fill="#14302E"');
    expect(LOGO_SVG).toMatch(/<text[^>]*fill="currentColor"[^>]*>CD Financial</);
    expect(LOGO_SVG).toMatch(/<text[^>]*class="logo-sub"[^>]*>GROUP</);
  });
});
