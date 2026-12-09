import {
  GENERAL_INFORMATION_NOTICE,
  PRODUCT_FIELD_LABELS,
  PRODUCTS,
  type Product,
} from '@cdfg/shared/products.js';
import { openExternal } from '../host.js';

/**
 * Product facts (DESIGN §6): every card has the same fields in the same order, nothing is
 * ranked or highlighted, and the general-information notice is always shown.
 */

const FIELDS = Object.entries(PRODUCT_FIELD_LABELS) as [
  keyof typeof PRODUCT_FIELD_LABELS,
  string,
][];

function ProductCard({ product }: { product: Product }) {
  return (
    <article class="card product">
      <h3>{product.name}</h3>
      <dl>
        {FIELDS.map(([field, label]) => (
          <div key={field}>
            <dt>{label}</dt>
            <dd>{product[field]}</dd>
          </div>
        ))}
      </dl>
      <p class="docs">
        <button type="button" class="link" onClick={() => openExternal(product.pdsUrl)}>
          PDS
        </button>
        {' · '}
        <button type="button" class="link" onClick={() => openExternal(product.tmdUrl)}>
          TMD
        </button>
      </p>
    </article>
  );
}

export function ProductsView({ onOpenAccount }: { onOpenAccount: () => void }) {
  return (
    <section aria-labelledby="products-heading">
      <h2 id="products-heading">Products</h2>
      <div class="products">
        {PRODUCTS.map((product) => (
          <ProductCard key={product.id} product={product} />
        ))}
      </div>
      <p class="notice" role="note">
        {GENERAL_INFORMATION_NOTICE}
      </p>
      <div class="actions">
        <button type="button" class="primary" onClick={onOpenAccount}>
          Open a CD Cash Account
        </button>
      </div>
    </section>
  );
}
