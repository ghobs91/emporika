// ── Co-visitation model ─────────────────────────────────────────────────
//
// Item-to-item collaborative filtering over the interaction log. The question
// it answers is "these products were engaged with in the same session, so a
// shopper looking at one is plausibly interested in the other" — the same
// signal behind "customers who viewed this also viewed", computed from our own
// traffic instead of a vendor feed.
//
// Deliberate choices, each of which was a fork in the road:
//
//   · Only *engagement* events count (click / add_to_cart / purchase).
//     Impressions are recorded in the log but never paired: every card in a row
//     is impressed together, so pairing impressions would make the twelve
//     neighbours of every product "whatever else was on that row" — a feedback
//     loop that recommends the row you already built.
//   · Recency is decayed *inside* a session (half-life in hours, default 72),
//     measured from the session's own last event. Using wall-clock age would
//     make the snapshot change just by rebuilding it, so the same log would
//     produce different rows on every run.
//   · Pair score is normalised by the geometric mean of both items'
//     popularity (cosine-style). Without it the globally popular item is
//     everybody's neighbour, which is just "popular" wearing a CF costume.
//   · Weights and rounding are fixed so a rebuild is byte-reproducible.
//
// Everything here is pure: `buildCovisitation` takes events and returns a
// snapshot. Persistence lives in search/recommendations/store.ts.

import type { ClientEvent, EventKind } from '@/types/events';
import type { ProductCategory } from '@/types/categories';
import {
  OTHER_PRODUCT_TYPE,
  getProductTypeRule,
  productTypeOf,
} from '@/search/product-type';

export const COVISITATION_VERSION = 1 as const;

/** How much each engagement kind says about intent. */
export const ENGAGEMENT_WEIGHT: Partial<Record<EventKind, number>> = {
  click: 1,
  add_to_cart: 3,
  purchase: 5,
};

/** Intra-session half-life: two clicks three days apart are barely related. */
export const DEFAULT_HALF_LIFE_HOURS = 72;

/** Neighbours kept per item. Enough for a row, small enough to stay readable. */
export const MAX_NEIGHBORS = 24;

/** Ignore pairs whose cosine score rounds to nothing. */
const MIN_NEIGHBOR_SCORE = 0.0005;

export interface ItemMeta {
  id: string;
  name: string;
  type?: string;
  brand?: string;
  price?: number;
  image?: string;
  url?: string;
  provider?: string;
}

export interface ItemNeighbor {
  id: string;
  /** Cosine-normalised co-engagement score, 6 decimal places. */
  score: number;
}

export interface CovisitationItem {
  /** Total engagement weight accumulated by this item. */
  pop: number;
  /** Last known card details, for rendering a recommendation without refetching. */
  meta?: ItemMeta;
  neighbors: ItemNeighbor[];
}

export interface CovisitationSnapshot {
  version: typeof COVISITATION_VERSION;
  builtAt: string;
  /** Engagement events that contributed (impressions excluded). */
  events: number;
  sessions: number;
  items: Record<string, CovisitationItem>;
}

export interface BuildOptions {
  halfLifeHours?: number;
  maxNeighbors?: number;
  /** Fixed timestamp for deterministic output; defaults to now. */
  now?: number;
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Build the item-item model from a raw event log.
 *
 * Input need not be sorted or deduplicated; both are handled here. Malformed
 * records are ignored rather than thrown on, because the log is append-only and
 * a single bad line must not block a rebuild.
 */
export function buildCovisitation(
  events: readonly ClientEvent[],
  options: BuildOptions = {}
): CovisitationSnapshot {
  const halfLifeHours = Math.max(1, options.halfLifeHours ?? DEFAULT_HALF_LIFE_HOURS);
  const maxNeighbors = Math.max(1, options.maxNeighbors ?? MAX_NEIGHBORS);

  const seenEventIds = new Set<string>();
  const meta = new Map<string, { at: number; value: ItemMeta }>();
  const sessions = new Map<string, ClientEvent[]>();
  let engaged = 0;

  for (const event of events) {
    if (!event?.id || seenEventIds.has(event.id)) continue;
    seenEventIds.add(event.id);

    // Metadata comes from any event carrying a product. Newest wins *per
    // field*, not per object: a later event from an older client that omits
    // `type` must not erase the type an earlier event already taught us. Whole
    // -object replacement dropped exactly that and made typed recommendations
    // vanish from every department row (observed live: 0 heads for all five
    // rows while the snapshot held 14 items).
    if (event.product) {
      const incoming = event.product;
      const at = event.ts;
      const previous = meta.get(incoming.id);
      const merged: ItemMeta = previous ? { ...previous.value } : { id: incoming.id, name: incoming.name };
      if (!previous || at >= previous.at) merged.name = incoming.name;
      if (incoming.type) merged.type = incoming.type;
      if (incoming.brand) merged.brand = incoming.brand;
      if (typeof incoming.price === 'number') merged.price = incoming.price;
      if (incoming.image) merged.image = incoming.image;
      if (incoming.url) merged.url = incoming.url;
      if (incoming.provider) merged.provider = incoming.provider;
      // Keep the newest timestamp seen, but never discard an older event's
      // contribution to fields the newest one left empty.
      meta.set(incoming.id, { at: previous ? Math.max(previous.at, at) : at, value: merged });
    }

    if (!(event.kind in ENGAGEMENT_WEIGHT)) continue;
    if (!event.product?.id) continue;

    engaged += 1;
    const bucket = sessions.get(event.sessionId);
    if (bucket) bucket.push(event);
    else sessions.set(event.sessionId, [event]);
  }

  const pairWeight = new Map<string, number>();
  const pop = new Map<string, number>();
  const tau = halfLifeHours * 3_600_000;
  let contributingSessions = 0;

  for (const sessionEvents of sessions.values()) {
    // One item can be clicked twice in a session; collapse to its strongest
    // signal so repeat views do not dominate the pair.
    const strongest = new Map<string, { event: ClientEvent; weight: number }>();
    for (const event of sessionEvents) {
      const weight = ENGAGEMENT_WEIGHT[event.kind] ?? 0;
      const id = event.product!.id;
      const existing = strongest.get(id);
      if (!existing || weight > existing.weight) strongest.set(id, { event, weight });
    }

    const items = [...strongest.values()];
    if (items.length === 0) continue;
    contributingSessions += 1;

    const latestTs = Math.max(...items.map((item) => item.event.ts));

    for (const item of items) {
      const decay = Math.pow(0.5, (latestTs - item.event.ts) / tau);
      const contribution = item.weight * decay;
      // Keyed by *product* id: two sessions that clicked the same product must
      // add up, which they cannot do if the key is the event id.
      const productId = item.event.product!.id;
      pop.set(productId, (pop.get(productId) ?? 0) + contribution);
    }

    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        // The later event is the one whose recency is discounted: it is the
        // one that is "close to" the pair forming.
        const later = a.event.ts >= b.event.ts ? a : b;
        const decay = Math.pow(0.5, (latestTs - later.event.ts) / tau);
        const weight = a.weight * b.weight * decay;
        if (weight <= 0) continue;
        const forward = `${a.event.product!.id}\u0000${b.event.product!.id}`;
        const backward = `${b.event.product!.id}\u0000${a.event.product!.id}`;
        pairWeight.set(forward, (pairWeight.get(forward) ?? 0) + weight);
        pairWeight.set(backward, (pairWeight.get(backward) ?? 0) + weight);
      }
    }
  }

  const neighbors = new Map<string, ItemNeighbor[]>();
  for (const [key, weight] of pairWeight) {
    const [from, to] = key.split('\u0000');
    const fromPop = pop.get(from) ?? 0;
    const toPop = pop.get(to) ?? 0;
    if (fromPop <= 0 || toPop <= 0) continue;
    const score = weight / Math.sqrt(fromPop * toPop);
    const bucket = neighbors.get(from);
    if (bucket) bucket.push({ id: to, score });
    else neighbors.set(from, [{ id: to, score }]);
  }

  const items: Record<string, CovisitationItem> = {};
  const allIds = new Set<string>([...pop.keys(), ...neighbors.keys()]);
  for (const id of [...allIds].sort()) {
    const list = (neighbors.get(id) ?? [])
      .map((neighbor) => ({ id: neighbor.id, score: round(neighbor.score) }))
      .filter((neighbor) => neighbor.score >= MIN_NEIGHBOR_SCORE)
      // Deterministic order: score desc, then id asc so ties never flip.
      .sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id))
      .slice(0, maxNeighbors);

    items[id] = {
      pop: round(pop.get(id) ?? 0),
      ...(meta.get(id)?.value ? { meta: meta.get(id)!.value } : {}),
      neighbors: list,
    };
  }

  return {
    version: COVISITATION_VERSION,
    builtAt: new Date(options.now ?? Date.now()).toISOString(),
    events: engaged,
    sessions: contributingSessions,
    items,
  };
}

// ── Query side ──────────────────────────────────────────────────────────

export interface RecommendOptions {
  /** Products this session engaged with, most recent first. */
  seeds?: readonly string[];
  /** Items to keep out of the result (already shown, seeds, own item). */
  exclude?: readonly string[];
  /** Restrict to one home-page department. */
  department?: Exclude<ProductCategory, 'all'>;
  limit?: number;
}

export interface Recommendation {
  id: string;
  score: number;
  meta: ItemMeta;
}

/**
 * Turn a snapshot into a ranked list for one session.
 *
 * With seeds (the shopper has engaged with something) the result is the
 * aggregate of those items' neighbours. Without seeds — a cold start — it is
 * the department's most-engaged items, which is a popularity signal rather than
 * a personal one, and is labelled as such by the caller.
 */
export function recommendFromSnapshot(
  snapshot: CovisitationSnapshot | null | undefined,
  options: RecommendOptions = {}
): Recommendation[] {
  if (!snapshot || !snapshot.items) return [];

  const limit = Math.max(1, options.limit ?? 8);
  const exclude = new Set(options.exclude ?? []);
  for (const seed of options.seeds ?? []) exclude.add(seed);

  const scores = new Map<string, number>();

  if (options.seeds && options.seeds.length > 0) {
    for (const seed of options.seeds) {
      const item = snapshot.items[seed];
      if (!item) continue;
      for (const neighbor of item.neighbors) {
        scores.set(neighbor.id, (scores.get(neighbor.id) ?? 0) + neighbor.score);
      }
    }
  } else {
    for (const [id, item] of Object.entries(snapshot.items)) {
      if (item.pop > 0) scores.set(id, item.pop);
    }
  }

  const department = options.department;

  return [...scores.entries()]
    .filter(([id, score]) => score > 0 && !exclude.has(id))
    .map(([id, score]) => ({ id, score, item: snapshot.items[id] }))
    .filter((entry) => {
      if (!department) return true;
      const type = entry.item?.meta?.type;
      // Untyped metadata still gets a fair read: a producer that omits `type`
      // must not silently delete the item from a department row.
      const resolved = type ?? (entry.item?.meta?.name ? productTypeOf({ name: entry.item.meta.name }) : OTHER_PRODUCT_TYPE);
      return getProductTypeRule(resolved)?.department === department;
    })
    // Renderable only: without a title and a link the card cannot be built, and
    // fabricating either would be worse than showing one fewer recommendation.
    .filter((entry) => Boolean(entry.item?.meta?.name && entry.item?.meta?.url))
    .sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((entry) => ({ id: entry.id, score: round(entry.score), meta: entry.item.meta! }));
}
