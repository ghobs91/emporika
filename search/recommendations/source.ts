// ── Co-visitation as a row source ───────────────────────────────────────
//
// Adapts the learned item-item model back into `UnifiedProduct`s so the
// trending route can treat "what this shopper's session touched" as one more
// head set alongside Best Buy and Shopify.
//
// The adapter is intentionally strict about what it will emit, because a
// recommendation is rendered immediately with no second fetch to fix it up:
//
//   · name, image and url must all be present — a card with a blank image is
//     worse than one fewer card;
//   · `source` must be a known retailer. The log stores whatever string the
//     provider used, so it is allowlisted here rather than cast;
//   · ids are preserved verbatim, which lets the existing title dedupe and the
//     interleaver recognise a product that another source already offered.

import type { RetailerSource, UnifiedProduct } from '@/types/unified';
import { RETAILER_SOURCES } from '@/lib/search-url';
import type { ProductCategory } from '@/types/categories';
import { getProductTypeRule } from '@/search/product-type';
import { classifyProductType } from '@/search/product-type';
import { recommendFromSnapshot, type CovisitationSnapshot, type Recommendation } from './covisitation';

const SOURCE_ALLOWLIST = new Set<string>(RETAILER_SOURCES);

function toProduct(recommendation: Recommendation): UnifiedProduct | null {
  const { meta } = recommendation;
  if (!meta.name || !meta.image || !meta.url) return null;
  if (!SOURCE_ALLOWLIST.has(meta.provider ?? '')) return null;

  const classified = classifyProductType({ name: meta.name });

  return {
    id: meta.id,
    name: meta.name,
    ...(typeof meta.price === 'number' && meta.price >= 0 ? { price: meta.price } : {}),
    image: meta.image,
    productUrl: meta.url,
    source: meta.provider as RetailerSource,
    ...(meta.brand ? { brand: meta.brand } : {}),
    ...(classified.type !== 'other' ? { category: classified.label } : {}),
  };
}

export interface CovisitationHeadsParams {
  snapshot: CovisitationSnapshot | null | undefined;
  department?: Exclude<ProductCategory, 'all'>;
  /** Product ids this session engaged with, newest first. */
  seeds?: readonly string[];
  /** Ids already present in the row, so the model does not re-offer them. */
  exclude?: readonly string[];
  limit?: number;
}

/**
 * Products for one row. Returns [] (never throws) when there is no usable
 * signal — an unbuilt snapshot, a session with no engagements, or rows whose
 * items the model cannot render.
 */
export function covisitationHeads(params: CovisitationHeadsParams): UnifiedProduct[] {
  const recommendations = recommendFromSnapshot(params.snapshot, {
    ...(params.seeds ? { seeds: params.seeds } : {}),
    ...(params.exclude ? { exclude: params.exclude } : {}),
    ...(params.department ? { department: params.department } : {}),
    ...(params.limit ? { limit: params.limit } : {}),
  });

  const products: UnifiedProduct[] = [];
  const seen = new Set<string>();
  for (const recommendation of recommendations) {
    const product = toProduct(recommendation);
    if (!product || seen.has(product.id)) continue;
    seen.add(product.id);
    products.push(product);
  }
  return products;
}

/** True when the recommendation's type belongs to this department. */
export function belongsToDepartment(type: string | undefined, department: ProductCategory): boolean {
  if (!type) return false;
  if (department === 'all') return true;
  return getProductTypeRule(type)?.department === department;
}
