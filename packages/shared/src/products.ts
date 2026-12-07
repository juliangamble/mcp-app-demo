/**
 * Demo product facts (DESIGN §6). Fictional and static.
 *
 * Advice rules: every product has the same fields, they are always listed in this fixed order,
 * and nothing here ranks, recommends or highlights one product over another.
 */

export interface Product {
  id: string;
  name: string;
  type: string;
  /** Indicative rate, as displayed. */
  rate: string;
  fees: string;
  minimum: string;
  access: string;
  pdsUrl: string;
  tmdUrl: string;
}

export const PRODUCT_FIELDS = [
  'id',
  'name',
  'type',
  'rate',
  'fees',
  'minimum',
  'access',
  'pdsUrl',
  'tmdUrl',
] as const satisfies readonly (keyof Product)[];

/** Labels for the display fields, in display order. */
export const PRODUCT_FIELD_LABELS = {
  type: 'Type',
  rate: 'Indicative rate',
  fees: 'Fees',
  minimum: 'Minimum',
  access: 'Access',
} as const satisfies Partial<Record<keyof Product, string>>;

const DOCS = 'https://cdfinancial.example/docs';

export const PRODUCTS: readonly Product[] = Object.freeze([
  {
    id: 'cash-account',
    name: 'CD Cash Account',
    type: 'Cash account',
    rate: '4.10% p.a. variable',
    fees: 'Nil',
    minimum: '$0',
    access: 'At call',
    pdsUrl: `${DOCS}/cash-account-pds.pdf`,
    tmdUrl: `${DOCS}/cash-account-tmd.pdf`,
  },
  {
    id: 'term-deposit-12m',
    name: 'CD Term Deposit 12m',
    type: 'Term deposit',
    rate: '4.50% p.a. fixed',
    fees: 'Nil',
    minimum: '$5,000',
    access: "12 months, 31 days' notice to break",
    pdsUrl: `${DOCS}/term-deposit-pds.pdf`,
    tmdUrl: `${DOCS}/term-deposit-tmd.pdf`,
  },
  {
    id: 'diversified-growth-fund',
    name: 'CD Diversified Growth Fund',
    type: 'Managed fund',
    rate: 'n/a (market-linked)',
    fees: '0.65% p.a.',
    minimum: '$1,000',
    access: 'Daily unit pricing',
    pdsUrl: `${DOCS}/growth-fund-pds.pdf`,
    tmdUrl: `${DOCS}/growth-fund-tmd.pdf`,
  },
]);

/** Shown with every product view (DESIGN §6). */
export const GENERAL_INFORMATION_NOTICE =
  "This is factual information only and is not financial advice. It doesn't take your objectives, " +
  'financial situation or needs into account. Read the PDS and TMD before deciding. ' +
  'Internal demo, not real products.';

/** Plain-text rendering of the product facts, for the model (no personal data, no ranking). */
export function productsAsText(products: readonly Product[] = PRODUCTS): string {
  const blocks = products.map((p) =>
    [
      p.name,
      ...Object.entries(PRODUCT_FIELD_LABELS).map(
        ([field, label]) => `  ${label}: ${p[field as keyof typeof PRODUCT_FIELD_LABELS]}`,
      ),
      `  PDS: ${p.pdsUrl}`,
      `  TMD: ${p.tmdUrl}`,
    ].join('\n'),
  );
  return [
    'CD Financial Group products (internal demo, fictional):',
    '',
    blocks.join('\n\n'),
    '',
    GENERAL_INFORMATION_NOTICE,
  ].join('\n');
}
