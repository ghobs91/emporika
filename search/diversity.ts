// ── Row diversity ───────────────────────────────────────────────────────
//
// A retailer's "bestsellers for headphones" is a legitimate popularity signal
// and a terrible category row. Observed 2026-12-06: one deep Shopify shelf
// filled the whole Electronics carousel and the Fashion carousel was shoes
// from end to end, because nothing in the pipeline bounded *how many items of
// one product type* a row may contain — only how many came from one source.
//
// This module is the missing bound. It is a deterministic selection over an
// already-ranked list:
//
//   1. Bucket the list by product type, preserving each bucket's order
//      (the retailer's own ranking is never re-scored).
//   2. Take one item per type per round, up to `maxPerType`.
//   3. Fill any remaining slots by always taking from the type with the fewest
//      cards so far, ignoring the cap.
//
// Step 3 matters twice over. A thin department still comes back full and in its
// original order, and when the supply really is lopsided the remainder is
// spread evenly instead of letting the biggest bucket reclaim the tail of the
// head. Continuing the round-robin in type order was not enough: measured live,
// a home row whose bedding and blender buckets held one item each still painted
// three cookware sets in its first twelve cards, because the overflow pass had
// reached the front of the type order again. The cap is therefore a soft cap —
// it decides what the row looks like when the input allows it, and the balanced
// fill keeps the row full when it does not. Diversity is a preference at the
// head of the row, never a reason to ship an empty shelf.

import { classifyProductType, type ProductTypeId } from './product-type';
import type { UnifiedProduct } from '@/types/unified';

/**
 * Maximum items of one product type a row may contain before the overflow
 * fill. Two is deliberate: the home carousels paint six cards per row and
 * twelve per section, so a shopper should see several kinds of thing in the
 * first screen, not "headphone, headphone, earbuds".
 *
 * Soft, not absolute. When there are not enough types to fill the row at this
 * cap, the row is filled by taking from the shortest bucket first, so the head
 * stays as even as the input allows rather than reverting to one shelf.
 */
export const DEFAULT_MAX_PER_TYPE = 2;

export type TypeResolver = (product: UnifiedProduct) => ProductTypeId;

/** Default resolver: title first, then the retailer's category string. */
/**
 * Default resolver: the product's own name, then the retailer's category
 * string. Deliberately not the description — "padded 16-inch laptop
 * compartment" describes a backpack's compatibility, not a laptop, and reading
 * it as one is how bags ended up leading the electronics row. Same rule as
 * `resolveDepartment` in search/department.ts.
 */
export const resolveProductType: TypeResolver = (product) =>
  classifyProductType({
    name: product.name,
    ...(product.category ? { category: product.category } : {}),
  }).type;

export interface DiversityOptions {
  /** Cap on items of any one type, before the overflow fill. */
  maxPerType?: number;
  /** Row length. Defaults to the input length. */
  limit?: number;
  typeOf?: TypeResolver;
}

/**
 * Reorder a ranked list so the head shows as many distinct keys as possible.
 *
 * Generic on purpose: the home rows key on product type, the gift grid keys on
 * the same taxonomy but over `RankedIdea`s, and both want exactly this
 * selection. Deterministic: the same input always produces the same output.
 * Within a key, the original order is preserved; across keys, the key whose
 * first item appeared earliest in the input leads (so the top-ranked item is
 * still the first card).
 */
/**
 * Even share of a row for each key, never below `floor`.
 *
 * A hard per-key cap only bounds the head: with a skewed pool the surplus of an
 * oversupplied key still fills the rest of the row, so one kind can own a third
 * of it no matter how the top is ordered. Sizing the cap from the pool
 * (`total / distinctKeys`) is what actually mixes the row — and it is the
 * number the balanced fill then evens out exactly.
 */
export function evenShare(total: number, distinctKeys: number, floor = DEFAULT_MAX_PER_TYPE): number {
  if (distinctKeys <= 0) return Math.max(floor, total);
  return Math.max(floor, Math.ceil(total / distinctKeys));
}

export function diversifyByKey<T, K extends string>(
  items: readonly T[],
  options: { keyOf: (item: T) => K; maxPerKey?: number; limit?: number }
): T[] {
  const maxPerKey = Math.max(1, options.maxPerKey ?? DEFAULT_MAX_PER_TYPE);
  const limit = Math.max(0, options.limit ?? items.length);

  const buckets = new Map<K, T[]>();
  for (const item of items) {
    const key = options.keyOf(item);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }

  const out: T[] = [];
  const taken = new Map<K, number>();
  const keys = [...buckets.keys()];

  // Round-robin one item per key until every key has hit the cap or the row is
  // full. `progress` stops the loop as soon as no bucket can contribute.
  let progress = true;
  while (out.length < limit && progress) {
    progress = false;
    for (const key of keys) {
      if (out.length >= limit) break;
      const count = taken.get(key) ?? 0;
      if (count >= maxPerKey) continue;
      const bucket = buckets.get(key)!;
      const next = bucket[count];
      if (!next) continue;
      out.push(next);
      taken.set(key, count + 1);
      progress = true;
    }
  }

  // Overflow: the cap could not fill the row (too few keys, or a key with a
  // single item), so keep going — but always from the key with the *fewest*
  // cards so far. Round-robin order in that situation let the largest bucket
  // backfill the head: with six types, two of which had one item each, the
  // first twelve cards came out 3/3/3/2/1. Picking the shortest bucket keeps
  // the head as even as the supply allows (2,2,2,2,2,2 in that example).
  //
  // Ties go to the key whose first item appeared earliest in the input, which
  // keeps this deterministic and keeps the retailer's ranking legible.
  while (out.length < limit) {
    let shortest: { key: K; count: number } | null = null;
    for (const [key, bucket] of buckets) {
      const count = taken.get(key) ?? 0;
      if (count >= bucket.length) continue;
      if (!shortest || count < shortest.count) shortest = { key, count };
    }
    if (!shortest) break;
    out.push(buckets.get(shortest.key)![shortest.count]);
    taken.set(shortest.key, shortest.count + 1);
  }

  return out;
}

/**
 * Reorder a ranked product list so the head of the row shows many types.
 */
export function diversifyRow(
  products: readonly UnifiedProduct[],
  options: DiversityOptions = {}
): UnifiedProduct[] {
  return diversifyByKey(products, {
    keyOf: options.typeOf ?? resolveProductType,
    ...(options.maxPerType !== undefined ? { maxPerKey: options.maxPerType } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });
}

export interface RowDiversityStats {
  /** Types seen in the first `head` cards, in order of first appearance. */
  headTypes: ProductTypeId[];
  /** Largest number of cards of one type inside the head. */
  maxPerTypeInHead: number;
  /** Distinct types in the whole row. */
  distinctTypes: number;
}

/** Measure a row's diversity for tests, logging and the API response. */
export function rowDiversityStats(
  products: readonly UnifiedProduct[],
  head = 12,
  typeOf: TypeResolver = resolveProductType
): RowDiversityStats {
  const headSlice = products.slice(0, head);
  const counts = new Map<ProductTypeId, number>();
  const headTypes: ProductTypeId[] = [];
  for (const product of headSlice) {
    const type = typeOf(product);
    if (!counts.has(type)) headTypes.push(type);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const allTypes = new Set(products.map(typeOf));
  return {
    headTypes,
    maxPerTypeInHead: counts.size === 0 ? 0 : Math.max(...counts.values()),
    distinctTypes: allTypes.size,
  };
}
