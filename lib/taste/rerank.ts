// ── Client-side re-ranking from the taste ledger ────────────────────────
//
// The server ranks with the taste vector it was sent (see
// `search/ranker.ts` → `learnedAffinity`). When a shopper votes *after* the
// results arrived, waiting for a re-fetch to show any change would feel dead:
// the card they just voted on has to move now. So the same affinity maths is
// applied here over the already-ranked list.
//
// This is not a second ranking model — it adds the identical additive term the
// server adds, over the same items, with the same deterministic tie-breaks.
// `relevance`/`price` etc. still dominate; a thumb moves the needle by tenths
// of a point, and an explicit vote is the one term strong enough to reorder.

import type { RankedProduct } from '@/search/types';
import type { UnifiedProduct } from '@/types/unified';
import {
  facetsFor,
  isDownvoted,
  suppressionFor,
  tasteAffinity,
  type Suppression,
  type TasteFacets,
  type TasteVector,
} from './ledger';

export interface Movement {
  id: string;
  name: string;
  from: number;
  to: number;
  direction: 'up' | 'down';
}

export interface PersonalisationOutcome<T> {
  items: T[];
  /** Positions that actually changed, biggest jump first. */
  movements: Movement[];
  /** Ids the shopper downvoted, or whose group they suppressed. */
  hidden: string[];
  /**
   * Groups removed from this list because the shopper asked not to see them
   * ("rugs", a brand, a retailer). Empty when only single products were hidden.
   */
  suppressions: Suppression[];
  /** Strongest reason that fired, for the banner ("More headphones…"). */
  reason?: string;
  /** True when the list differs from the server's order. */
  changed: boolean;
}

export function tasteFacetsForRanked(ranked: RankedProduct): TasteFacets {
  const best = ranked.bestOffer?.offer;
  return facetsFor({
    id: ranked.product.canonicalId,
    name: ranked.product.title,
    brand: ranked.product.brand,
    retailer: best?.providerId,
    price: best?.price?.amount,
  });
}

export function tasteFacetsForUnified(product: UnifiedProduct): TasteFacets {
  return facetsFor({
    id: product.id,
    name: product.name,
    brand: product.brand,
    retailer: product.source,
    price: product.price,
  });
}

interface Entry<T> {
  item: T;
  id: string;
  name: string;
  affinity: number;
  reason?: string;
  index: number;
}

function settle<T>(
  entries: Entry<T>[],
  hiddenIds: string[],
  originalOrder: string[],
  suppressions: Suppression[] = []
): PersonalisationOutcome<T> {
  const visible = entries.filter((entry) => !hiddenIds.includes(entry.id));
  // The server adds affinity to `productScore`, which the wire payload does not
  // carry (breakdowns are stripped). Rank position is the monotone stand-in:
  // index 0 scores 1, the last item 0, so the same additive bonus moves a card
  // the same number of places here as a re-fetch would. Stable through the
  // tie-breaks — score, then the server's own position, then id — because two
  // runs over the same inputs must return the same order.
  const span = Math.max(1, visible.length - 1);
  const scored = visible.map((entry) => ({
    entry,
    score: 1 - entry.index / span + entry.affinity,
  }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.entry.index !== b.entry.index) return a.entry.index - b.entry.index;
    return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
  });
  const ordered = scored.map((row) => row.entry);

  const movements: Movement[] = [];
  ordered.forEach((entry, position) => {
    const before = originalOrder.indexOf(entry.id);
    if (before === -1 || before === position) return;
    movements.push({
      id: entry.id,
      name: entry.name,
      from: before,
      to: position,
      direction: position < before ? 'up' : 'down',
    });
  });
  movements.sort((a, b) => Math.abs(b.from - b.to) - Math.abs(a.from - a.to));

  // The row-level explanation has to describe the *list*, not one card: "You
  // gave this a thumbs up" is a per-product fact and reads as nonsense as a
  // header, so the strongest group reason wins. The per-card chip still shows
  // the product-specific line.
  const reasonOf = (candidates: Entry<T>[]) =>
    candidates
      .filter((entry) => entry.affinity > 0 && entry.reason)
      .sort((a, b) => b.affinity - a.affinity)[0]?.reason;
  const reason =
    reasonOf(ordered.filter((entry) => !/^you gave this/i.test(entry.reason ?? ''))) ??
    reasonOf(ordered);

  return {
    items: ordered.map((entry) => entry.item),
    movements,
    hidden: hiddenIds,
    suppressions,
    ...(reason ? { reason } : {}),
    changed: movements.length > 0 || hiddenIds.length > 0,
  };
}

/**
 * Re-rank a server-ranked result set. `reorder: false` is used when the
 * shopper picked an explicit sort (price ascending, say): their ordering wins,
 * but downvoted products are still removed and the banner still explains what
 * the vote will do to relevance-ranked lists.
 */
export function personaliseRanked(
  results: readonly RankedProduct[],
  vector: TasteVector | null | undefined,
  options?: { reorder?: boolean }
): PersonalisationOutcome<RankedProduct> {
  const reorder = options?.reorder ?? true;
  const originalOrder = results.map((ranked) => ranked.product.canonicalId);
  const hiddenIds: string[] = [];
  const suppressions = new Map<string, Suppression>();
  const entries: Entry<RankedProduct>[] = results.map((ranked, index) => {
    const facets = tasteFacetsForRanked(ranked);
    const suppressed = suppressionFor(facets, vector);
    if (suppressed) suppressions.set(`${suppressed.dimension}:${suppressed.key}`, suppressed);
    if (isDownvoted(vector, facets.productId) || suppressed) hiddenIds.push(facets.productId);
    const affinity = reorder ? tasteAffinity(facets, vector) : { contribution: 0, reasons: [] };
    return {
      item: ranked,
      id: facets.productId,
      name: ranked.product.title,
      affinity: affinity.contribution,
      ...(affinity.reasons[0] ? { reason: affinity.reasons[0] } : {}),
      index,
    };
  });

  const outcome = settle(entries, hiddenIds, originalOrder, [...suppressions.values()]);
  // Keep the visible contract intact: a rank is positional, so renumber it.
  outcome.items = outcome.items.map((ranked, position) => ({ ...ranked, rank: position + 1 }));
  return outcome;
}

/**
 * The generic core: anything with an id, a name and taste facets can be
 * personalised. Every surface (search results, browse grids, deal rails) goes
 * through this one function so they cannot disagree about what a vote means.
 */
export function personaliseGeneric<T>(
  items: readonly T[],
  vector: TasteVector | null | undefined,
  select: {
    id: (item: T) => string;
    name: (item: T) => string;
    facets: (item: T) => TasteFacets;
  },
  options?: { reorder?: boolean }
): PersonalisationOutcome<T> {
  const reorder = options?.reorder ?? true;
  const originalOrder = items.map((item) => select.id(item));
  const hiddenIds: string[] = [];
  const suppressions = new Map<string, Suppression>();
  const entries: Entry<T>[] = items.map((item, index) => {
    const facets = select.facets(item);
    const suppressed = suppressionFor(facets, vector);
    if (suppressed) suppressions.set(`${suppressed.dimension}:${suppressed.key}`, suppressed);
    if (isDownvoted(vector, facets.productId) || suppressed) hiddenIds.push(facets.productId);
    const affinity = reorder ? tasteAffinity(facets, vector) : { contribution: 0, reasons: [] };
    return {
      item,
      id: facets.productId,
      name: select.name(item),
      affinity: affinity.contribution,
      ...(affinity.reasons[0] ? { reason: affinity.reasons[0] } : {}),
      index,
    };
  });
  return settle(entries, hiddenIds, originalOrder, [...suppressions.values()]);
}

/** Same maths for the browse surfaces, which carry `UnifiedProduct`s. */
export function personaliseUnified(
  products: readonly UnifiedProduct[],
  vector: TasteVector | null | undefined,
  options?: { reorder?: boolean }
): PersonalisationOutcome<UnifiedProduct> {
  return personaliseGeneric(
    products,
    vector,
    {
      id: (product) => product.id,
      name: (product) => product.name,
      facets: tasteFacetsForUnified,
    },
    options
  );
}
