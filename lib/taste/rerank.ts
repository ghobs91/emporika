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
   * ("rugs", a brand). Empty when only single products were hidden.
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
    price: best?.price?.amount,
  });
}

export function tasteFacetsForUnified(product: UnifiedProduct): TasteFacets {
  return facetsFor({
    id: product.id,
    name: product.name,
    brand: product.brand,
    price: product.price,
    ...(product.category ? { category: product.category } : {}),
  });
}

interface Entry<T> {
  item: T;
  id: string;
  name: string;
  /** Product type, used only to keep the top of a list from becoming one shelf. */
  type: string;
  affinity: number;
  /** The shopper voted for this exact product, so it outranks the type cap. */
  pinned: boolean;
  reason?: string;
  index: number;
}

/** The narrowest cap a page can be held to: three cards of one type up front. */
const MAX_PER_TYPE_IN_HEAD = 3;
/** How far down the list that cap is defended. */
const HEAD_SIZE = 12;

/**
 * Affinity alone turns a page into the thing the shopper just liked: one
 * headphones vote pushed every headphone above every laptop on a 60-item
 * electronics page. This spreads the visible head across product types instead
 * — the same soft diversity rule the search rows use, applied where affinity is
 * strongest.
 *
 * The cap is `max(3, headSize / types present)`: a page with two types cannot
 * show 3 + 3 and still fill twelve slots, and starving the head until nothing
 * is left to interleave would be worse than repeating a type. Supply still
 * decides the tail — this only stops one type from owning the whole viewport.
 */
function spreadByType<T>(ordered: Entry<T>[]): Entry<T>[] {
  const buckets = new Map<string, Entry<T>[]>();
  for (const entry of ordered) {
    const bucket = buckets.get(entry.type) ?? [];
    bucket.push(entry);
    buckets.set(entry.type, bucket);
  }
  const cap = Math.max(MAX_PER_TYPE_IN_HEAD, Math.ceil(HEAD_SIZE / Math.max(1, buckets.size)));
  // Bucket order follows affinity (the liked type's bucket is created first),
  // and taking one card per bucket per round interleaves the head — three rows
  // of headphones still read as "all headphones" even when a laptop is sixth.
  const typeOrder = [...buckets.keys()];
  const taken = new Map<string, number>();
  const head: Entry<T>[] = [];
  // Every card that reaches the head is recorded here, including the pinned
  // prefill. The bucket cursor below has to know about them: a pinned card is
  // only lifted to the front of its bucket when its explicit-up affinity beats
  // the base score of the cards above it, so on a long single-type list it can
  // still sit mid-bucket. Trusting `bucket[used]` then pushed that same card
  // twice — the duplicate React key that made a product render as two cards.
  const consumed = new Set<Entry<T>>();
  const pinned = ordered.filter((entry) => entry.pinned);
  for (const entry of pinned.slice(0, MAX_PER_TYPE_IN_HEAD)) {
    head.push(entry);
    consumed.add(entry);
    taken.set(entry.type, (taken.get(entry.type) ?? 0) + 1);
  }
  let exhausted = false;
  while (head.length < HEAD_SIZE && !exhausted) {
    exhausted = true;
    for (const type of typeOrder) {
      if (head.length >= HEAD_SIZE) break;
      let used = taken.get(type) ?? 0;
      if (used >= cap) continue;
      const bucket = buckets.get(type)!;
      // Walk the cursor forward past anything already on screen, instead of
      // assuming the pinned cards occupy this bucket's first slots.
      let next: Entry<T> | undefined;
      while (used < bucket.length) {
        const candidate = bucket[used];
        used += 1;
        if (consumed.has(candidate)) continue;
        next = candidate;
        break;
      }
      taken.set(type, used);
      if (!next) continue;
      head.push(next);
      consumed.add(next);
      exhausted = false;
    }
  }
  const tail = ordered.filter((entry) => !consumed.has(entry));
  return [...head, ...tail];
}

/**
 * Where a card sat in the list the shopper was actually looking at, before this
 * re-rank.
 *
 * `originalOrder` is the server's ranking, and it is *not* what the shopper saw:
 * `spreadByType` interleaves the head even at zero votes, so a card the server
 * put at #117 can be the third card on screen. Measuring the movement against
 * the server index would then tell them a card at #3 "moved up 116 spots".
 * Callers that know the previously rendered order pass it here — that is the
 * only baseline in which "moved up 2" is true. Ids it does not contain produce
 * no movement at all rather than a made-up number.
 */
function settle<T>(
  entries: Entry<T>[],
  hiddenIds: string[],
  originalOrder: string[],
  suppressions: Suppression[] = [],
  previousOrder?: readonly string[]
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
  const ordered = spreadByType(scored.map((row) => row.entry));

  const movements: Movement[] = [];
  const baseline = previousOrder ?? originalOrder;
  ordered.forEach((entry, position) => {
    const before = baseline.indexOf(entry.id);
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
export interface PersonaliseOptions {
  reorder?: boolean;
  /** The order the list showed before this call — see `settle`. */
  previousOrder?: readonly string[] | undefined;
}

export function personaliseRanked(
  results: readonly RankedProduct[],
  vector: TasteVector | null | undefined,
  options?: PersonaliseOptions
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
      type: facets.type,
      pinned: (vector?.products?.[facets.productId] ?? 0) > 0,
      affinity: affinity.contribution,
      ...(affinity.reasons[0] ? { reason: affinity.reasons[0] } : {}),
      index,
    };
  });

  const outcome = settle(
    entries,
    hiddenIds,
    originalOrder,
    [...suppressions.values()],
    options?.previousOrder
  );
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
  options?: PersonaliseOptions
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
      type: facets.type,
      pinned: (vector?.products?.[facets.productId] ?? 0) > 0,
      affinity: affinity.contribution,
      ...(affinity.reasons[0] ? { reason: affinity.reasons[0] } : {}),
      index,
    };
  });
  return settle(
    entries,
    hiddenIds,
    originalOrder,
    [...suppressions.values()],
    options?.previousOrder
  );
}

/** Same maths for the browse surfaces, which carry `UnifiedProduct`s. */
export function personaliseUnified(
  products: readonly UnifiedProduct[],
  vector: TasteVector | null | undefined,
  options?: PersonaliseOptions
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
