// ── Post-filtering for planner exclusions ───────────────────────────────
//
// Retailers with native negative filters (eBay's `-term` query syntax is
// best-effort, Walmart/Best Buy/Shopify have none) still need to honour the
// planner's `exclude` terms after results are merged. The same matcher is
// used inside each provider adapter and on the merged/client result list, so
// an exclusion cannot be silently dropped by a retailer that ignored it.

export interface ExclusionFilterable {
  title?: string;
  name?: string;
  description?: string;
  shortDescription?: string;
  brand?: string;
  features?: string[];
  specifications?: Array<{ label?: string; value?: string; name?: string }>;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeExcludeTerms(terms?: readonly string[] | null): string[] {
  if (!terms?.length) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of terms) {
    if (typeof raw !== 'string') continue;
    const term = normalizeText(raw);
    if (!term) continue;
    if (seen.has(term)) continue;
    seen.add(term);
    result.push(term);
  }
  return result;
}

/** True when normalized `term` appears as a phrase in normalized `text`. */
export function textMatchesExcludeTerm(text: string, term: string): boolean {
  const haystack = normalizeText(text);
  const needle = normalizeText(term);
  if (!haystack || !needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

/** Build the searchable text from a provider candidate or ranked product. */
export function productSearchText(product: ExclusionFilterable): string {
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) parts.push(value);
  };
  push(product.title);
  push(product.name);
  push(product.description);
  push(product.shortDescription);
  push(product.brand);
  if (Array.isArray(product.features)) {
    for (const feature of product.features) push(feature);
  }
  if (Array.isArray(product.specifications)) {
    for (const spec of product.specifications) {
      if (!spec || typeof spec !== 'object') continue;
      push(spec.label);
      push(spec.name);
      push(spec.value);
    }
  }
  return parts.join(' ');
}

/** True when any exclusion term appears anywhere in the product's text. */
export function isProductExcluded(
  product: ExclusionFilterable,
  excludeTerms?: readonly string[] | null
): boolean {
  const terms = normalizeExcludeTerms(excludeTerms);
  if (!terms.length) return false;
  const text = productSearchText(product);
  if (!text) return false;
  return terms.some((term) => textMatchesExcludeTerm(text, term));
}

/** Drop products that match any exclusion term. Order is preserved. */
export function filterByExclusions<T extends ExclusionFilterable>(
  products: readonly T[],
  excludeTerms?: readonly string[] | null
): T[] {
  const terms = normalizeExcludeTerms(excludeTerms);
  if (!terms.length) return [...products];
  return products.filter((product) => !isProductExcluded(product, terms));
}

export const filterProductsByExclusions = filterByExclusions;
