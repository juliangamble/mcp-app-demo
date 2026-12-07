import { describe, expect, it } from 'vitest';
import {
  GENERAL_INFORMATION_NOTICE,
  PRODUCT_FIELDS,
  PRODUCTS,
  productsAsText,
} from './products.js';

describe('products', () => {
  it('has the three demo products in fixed order', () => {
    expect(PRODUCTS.map((p) => p.name)).toEqual([
      'CD Cash Account',
      'CD Term Deposit 12m',
      'CD Diversified Growth Fund',
    ]);
  });

  it('gives every product exactly the same, non-empty fields', () => {
    for (const product of PRODUCTS) {
      expect(Object.keys(product).sort()).toEqual([...PRODUCT_FIELDS].sort());
      for (const field of PRODUCT_FIELDS)
        expect(product[field].trim(), `${product.id}.${field}`).not.toBe('');
    }
  });

  it('has unique ids and placeholder document links', () => {
    expect(new Set(PRODUCTS.map((p) => p.id)).size).toBe(PRODUCTS.length);
    for (const p of PRODUCTS) {
      expect(p.pdsUrl).toMatch(/^https:\/\/cdfinancial\.example\//);
      expect(p.tmdUrl).toMatch(/^https:\/\/cdfinancial\.example\//);
    }
  });

  it('cannot be modified at runtime', () => {
    expect(Object.isFrozen(PRODUCTS)).toBe(true);
  });

  it('renders text with every product and the general-information notice', () => {
    const text = productsAsText();
    for (const p of PRODUCTS) expect(text).toContain(p.name);
    expect(text).toContain(GENERAL_INFORMATION_NOTICE);
    expect(text.indexOf('CD Cash Account')).toBeLessThan(text.indexOf('CD Term Deposit 12m'));
  });

  it('uses no advice language', () => {
    expect(productsAsText()).not.toMatch(/\b(best|recommend|ideal|suits you|top pick)\b/i);
  });
});
