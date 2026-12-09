'use client';

// ── Client-side gift ranking ────────────────────────────────────────────
//
// Everything here runs in the browser on data that is already on the device:
// the products the server searched for, the recipient profile, the semantic
// query vector, and the local behavioural ledger. The server's role is
// "search these words"; the judgement about what is a *good gift* is local.
//
// Pipeline:
//   type-tag → semantic distance → budget proximity → learned affinity
//          → deduplicate → rank → suggest bundles
//
// Weights are explicit and bounded so the result is explainable: every idea
// carries the component scores that put it where it is.

import { budgetFit, type BudgetFit } from './budget';
import { dedupeListings } from './dedupe';
import { affinity, evidence, isSuppressed, type Ledger, type LedgerDimension } from './ledger';
import { applyExploration, planExploration } from './explore';
import {
  PRODUCT_TYPE_LABELS,
  classifyProductType,
  type ProductType,
} from './product-type';
import { semanticScore } from './semantic';
import { priceBand } from '@/lib/learning';
import { OTHER_PRODUCT_TYPE, productTypeOf } from '@/search/product-type';
import { diversifyByKey, evenShare } from '@/search/diversity';

// ── Inputs ─────────────────────────────────────────────────────────────

export interface IdeaInput {
  product: import('@/search/types').RankedProduct;
  intentId: string;
  intentQuery: string;
  intentLabel: string;
  families: string[];
  why: string;
  position: number;
}

export interface RankOptions {
  /** Resolved budget ceiling (recipient override or age-bracket default). */
  budgetMax: number;
  /** Interests the brief actually applied. */
  interests: readonly string[];
  /** Per-recipient interaction history. */
  ledger: Ledger;
  recipientId: string;
  /** Raw free-text the shopper typed, used for the semantic component. */
  semanticQuery?: string | null;
  /** Query embedding (null when semantic search is off/failed). */
  semanticVector?: Float32Array | null;
  /** Per-product embeddings keyed by canonical id. */
  ideaVectors?: Map<string, Float32Array> | null;
  /** Keep replacement parts (DIY/repair profiles). */
  allowReplacementParts?: boolean;
  /** Index authoring hints keyed by intent id. */
  productTypeHints?: Record<string, ProductType>;
  /** Trend affinity per product (canonical id), from the static manifest. */
  trend?: Map<string, { score: number; term: string; category: string }>;
  /** Trend affinity per search query, so a whole trending search can lift. */
  intentTrend?: Map<string, { score: number; term: string; category: string }>;
  /**
   * Age-bracket title exclusions, applied here rather than on the server so the
   * recipient's age never has to be inferred from them in transit.
   */
  exclusions?: readonly string[];
  now?: number;
}

// ── Score weights ──────────────────────────────────────────────────────

export const RANK_WEIGHTS = {
  /** The retailer ranker's own ordering — still the strongest prior. */
  relevance: 0.30,
  /** How well the price sits in the budget's sweet spot. */
  budget: 0.24,
  /** Cosine similarity to the shopper's free-text, when available. */
  semantic: 0.20,
  /** Learned, decayed affinity from this recipient's own interactions. */
  affinity: 0.14,
  /** Alignment with the current trend manifest for this cohort. */
  trend: 0.12,
} as const;

/** Neutral semantic score: neither rewarded nor punished when disabled. */
const SEMANTIC_NEUTRAL = 0.5;

/**
 * How the learned affinity is composed.
 *
 * These sum to 1, and the blend is a *weighted mean over the dimensions that
 * have evidence* — not over all six. That distinction matters: dividing by
 * six meant a single downvote on "candles" landed at 0.26 of the intended
 * effect, and the shopper could vote five times without the order changing.
 *
 * Weights follow how far a signal generalises: the kind of thing ("televisions")
 * and the search ("gifts for a movie buff") transfer to products you have not
 * seen; a brand transfers within itself; a price band is the weakest hint
 * available and stays a tiebreak. The retailer is not a dimension at all (see
 * `lib/gift/ledger.ts`): which stores are searched is the shopper's filter.
 */
export const AFFINITY_WEIGHTS: Record<LedgerDimension, number> = {
  productKind: 0.26,
  intent: 0.22,
  interest: 0.2,
  brand: 0.16,
  productType: 0.08,
  priceBand: 0.08,
};

/** Dimension where repeated downvotes hide the idea, not just demote it. */
type SuppressingDimension = 'intent' | 'interest' | 'productKind';

const SUPPRESSING_DIMENSIONS: ReadonlySet<LedgerDimension> = new Set<LedgerDimension>([
  'intent',
  'interest',
  'productKind',
]);

/**
 * Downvotes needed before a dimension may hide ideas.
 *
 * Three taps is the floor everywhere, and a whole interest takes four. Measured
 * in the browser: two dismissals inside one wide search hid all 14 of its
 * ideas, and three dismissals of coffee cards hid every coffee idea in the
 * grid — over-hiding is worse than under-hiding, because a hidden card can
 * never earn a counter-vote. The decayed score must also be past
 * `isSuppressed`; the count alone is not enough.
 *
 * Demotion still happens on the first vote (via the affinity weight), so a
 * single "not for them" always pushes that search down the grid.
 */
const SUPPRESSION_MIN_DOWNVOTES: Partial<Record<SuppressingDimension, number>> = {
  intent: 3,
  interest: 4,
  productKind: 3,
};

/** Dimensions worth explaining to the shopper (gift shape says nothing). */
const EXPLAINED_DIMENSIONS: ReadonlySet<LedgerDimension> = new Set<LedgerDimension>([
  'productKind',
  'intent',
  'interest',
  'brand',
  'priceBand',
]);

/** Value at which a vote is worth explaining to the shopper. */
const REASON_THRESHOLD = 0.25;

/**
 * Fixed mass in the affinity denominator, in the same units as
 * `AFFINITY_WEIGHTS`.
 *
 * Normalising by the evidence that *exists* would give the narrowest single
 * vote the full score (its own weight over itself = 1), so one "not this" would
 * wipe out everything that matched it. A constant prior instead means: one kind
 * vote reaches ~0.51, a price-band vote ~0.24, and all six dimensions together
 * ~0.8.
 */
const PRIOR_WEIGHT = 0.25;

/** Added to the denominator so kinds never score a flat ±1. */
export function weightAffinity(weighted: number, weightSum: number): number {
  if (weightSum <= 0) return 0;
  return weighted / (PRIOR_WEIGHT + weightSum);
}

/** Price bands in the shopper's words — `under-25` is not a phrase a person uses. */
export function priceBandLabel(band: string): string {
  switch (band) {
    case 'under-25':
      return 'gifts under $25';
    case '25-100':
      return '$25–100 gifts';
    case '100-250':
      return '$100–250 gifts';
    case '250-500':
      return '$250–500 gifts';
    case '500-plus':
      return '$500+ gifts';
    default:
      return `${band.replace(/-/g, '–')} gifts`;
  }
}

/** Multiplier applied by product type. Accessories are demoted, not hidden. */
const TYPE_MULTIPLIER: Record<ProductType, number> = {
  main: 1,
  consumable: 0.98,
  accessory: 0.86,
  replacement_part: 0.35,
};

/**
 * Cards one kind may take before the balanced fill starts.
 *
 * The affinity bonus moves a liked kind's whole supply to the head, so without
 * a bound three upvotes turned a 60-card grid into three kinds — the shopper's
 * own votes became a filter they never asked for. Two is the same soft cap the
 * home rows use (`DEFAULT_MAX_PER_TYPE`): a few of a good thing, then something
 * else. Soft, because a thin pool must still fill the grid — the balanced fill
 * takes from the kind with the fewest cards so far, so an upvoted kind keeps
 * its advantage in *order*, never in volume.
 */
export const MAX_PER_KIND = 2;

/** Server position → 0–1. Half weight by position 10, a fifth by position 50. */
export function relevanceFromPosition(position: number): number {
  return 1 / (1 + Math.max(0, position) / 10);
}

/** `interest/coffee/espresso-machine-0` → `coffee`. */
export function interestFromIntentId(intentId: string): string | null {
  const parts = intentId.split('/');
  return parts[0] === 'interest' && parts.length > 1 ? parts[1] : null;
}

export interface RankedIdea extends IdeaInput {
  productType: ProductType;
  productTypeReason: string;
  /** Shared taxonomy kind (`search/product-type.ts`), when it recognises the title. */
  productKind?: string;
  interestIds: string[];
  price?: number;
  budget: BudgetFit;
  /** 0–1 cosine (null when semantic search is off). */
  semantic: number | null;
  /** −1..1 decayed affinity for this recipient. */
  affinity: number;
  /** Why the affinity is what it is, in the shopper's words. */
  learned: string[];
  /** Best matching trend term, when the manifest had one. */
  trend?: { score: number; term: string; category: string };
  /** Set when the idea was promoted as a new kind for this recipient. */
  exploration?: { kind: string; reason: string };
  score: number;
  /** Set when the idea is hidden from the main grid. */
  hiddenBy?: 'dismissed' | 'replacement_part' | 'age_excluded';
}

export interface Bundle {
  id: string;
  label: string;
  rationale: string;
  items: RankedIdea[];
}

export interface RankResult {
  ideas: RankedIdea[];
  bundles: Bundle[];
  hidden: { dismissed: number; replacementParts: number; ageExcluded: number };
  duplicatesRemoved: number;
  /** How many ideas were promoted as new kinds for this recipient. */
  explored: number;
}

// ── Ranking ────────────────────────────────────────────────────────────

export function rankGiftIdeas(input: IdeaInput[], options: RankOptions): RankResult {
  const now = options.now ?? Date.now();
  const allowParts = options.allowReplacementParts ?? false;

  // 1. Tag, score and attach explanations.
  const scored: RankedIdea[] = input.map((idea) => {
    const hint = options.productTypeHints?.[idea.intentId];
    const { type, reason } = classifyProductType(idea.product.product.title, hint);

    const price = idea.product.bestOffer?.offer.price?.amount;
    const fit = budgetFit(price, options.budgetMax);

    const vector = options.ideaVectors?.get(idea.product.product.canonicalId);
    const semantic =
      options.semanticVector && vector ? semanticScore(options.semanticVector, vector) : null;

    const interestIds = Array.from(
      new Set(
        [interestFromIntentId(idea.intentId), ...options.interests.filter((i) => idea.families.includes('interest') && idea.intentId.includes(`/${i}/`))]
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
      )
    );

    const title = idea.product.product.title;
    // The shared taxonomy, when it recognises the title. `other` is not a kind —
    // recording it would let "miscellaneous" accumulate votes of its own.
    const kindOf = productTypeOf({ name: title });
    const productKind = kindOf === 'other' ? undefined : kindOf;
    const band = priceBand(price);

    // Every dimension a vote can touch, scored here. Brand used to be
    // *recorded* by `signalsForIdea` and never read, so upvoting a brand had
    // no effect on that brand's other products. The retailer is not scored:
    // which stores are searched is the shopper's filter, never learned.
    const parts: Array<{ dimension: LedgerDimension; key: string; label: string; value: number }> = [];
    const push = (dimension: LedgerDimension, key: string, label: string, value: number): void => {
      if (Number.isFinite(value)) parts.push({ dimension, key, label, value });
    };
    const score = (dimension: LedgerDimension, key: string): number =>
      affinity(options.ledger, { recipientId: options.recipientId, dimension, key }, now);

    if (productKind) push('productKind', productKind, productKind.replace(/-/g, ' '), score('productKind', productKind));
    // The query, not the label: combo/gender intents are labelled by cohort
    // ("Adult (26–40)"), which is not what the shopper voted on.
    push('intent', idea.intentId, idea.intentQuery, score('intent', idea.intentId));
    for (const id of interestIds) push('interest', id, id.replace(/-/g, ' '), score('interest', id));
    const brand = idea.product.product.brand;
    if (brand) push('brand', brand, brand, score('brand', brand));
    push('productType', type, PRODUCT_TYPE_LABELS[type].toLowerCase(), score('productType', type));
    if (band) push('priceBand', band, priceBandLabel(band), score('priceBand', band));

    // Weighted mean over the dimensions that have evidence, softened by a fixed
    // prior so one narrow signal cannot own the whole score.
    let weightSum = 0;
    let weighted = 0;
    const seenByPart = new Map<string, ReturnType<typeof evidence>>();
    for (const part of parts) {
      const seen = evidence(
        options.ledger,
        { recipientId: options.recipientId, dimension: part.dimension, key: part.key },
        now
      );
      seenByPart.set(`${part.dimension}|${part.key}`, seen);
      if (seen.total === 0) continue;
      const weight = AFFINITY_WEIGHTS[part.dimension];
      weighted += part.value * weight;
      weightSum += weight;
    }
    const ideaAffinity = weightAffinity(weighted, weightSum);

    // Explain the affinity only when it is strong enough to have moved a card.
    const learned: string[] = [];
    for (const part of parts) {
      if (!EXPLAINED_DIMENSIONS.has(part.dimension)) continue;
      if (Math.abs(part.value) < REASON_THRESHOLD) continue;
      const seen = seenByPart.get(`${part.dimension}|${part.key}`);
      const votes = Math.max(1, Math.round(part.value > 0 ? (seen?.up ?? 0) : (seen?.down ?? 0)));
      learned.push(`${part.value > 0 ? 'Upvoted' : 'Downvoted'} ${part.label} ${votes}×`);
    }

    // Suppression needs repeated evidence, and how much depends on how far the
    // dimension generalises. Two dismissals of a specific search is a decision;
    // two of an *interest* would otherwise wipe out every idea under it, which
    // is how a grid loses the thing the recipient actually likes.
    const suppressed = parts.some((part) => {
      const minimum = SUPPRESSION_MIN_DOWNVOTES[part.dimension as SuppressingDimension];
      if (minimum === undefined) return false;
      if (!SUPPRESSING_DIMENSIONS.has(part.dimension)) return false;
      if (!isSuppressed(part.value)) return false;
      const seen = seenByPart.get(`${part.dimension}|${part.key}`);
      return (seen?.down ?? 0) >= minimum;
    });

    // Trend boost: a title that *is* a trending concept counts fully; a product
    // from a search that is trending counts at 70%, because the listing itself
    // may not be the trending thing.
    const productTrend = options.trend?.get(idea.product.product.canonicalId);
    const intentTrend = options.intentTrend?.get(idea.intentQuery);
    const intentTrendScore = (intentTrend?.score ?? 0) * 0.7;
    const trend =
      (productTrend?.score ?? 0) >= intentTrendScore ? productTrend : intentTrend;
    const trendScore = Math.max(productTrend?.score ?? 0, intentTrendScore);

    const base =
      RANK_WEIGHTS.relevance * relevanceFromPosition(idea.position) +
      RANK_WEIGHTS.budget * fit.score +
      RANK_WEIGHTS.semantic * (semantic ?? SEMANTIC_NEUTRAL) +
      RANK_WEIGHTS.affinity * ((ideaAffinity + 1) / 2) +
      RANK_WEIGHTS.trend * trendScore;

    let hiddenBy: RankedIdea['hiddenBy'];
    // Suppression is intentionally narrow: one "not for them" hides that idea
    // (the UI filters it immediately), while hiding a whole search, interest or
    // kind needs repeated evidence. Brand, price band and gift shape only ever
    // demote — hiding a brand outright on two votes is how a good brand
    // disappears for a year.
    const lowerTitle = title.toLowerCase();
    const ageExcluded = (options.exclusions ?? []).some((term) =>
      lowerTitle.includes(term.toLowerCase())
    );

    if (ageExcluded) hiddenBy = 'age_excluded';
    else if (type === 'replacement_part' && !allowParts) hiddenBy = 'replacement_part';
    else if (suppressed) hiddenBy = 'dismissed';

    return {
      ...idea,
      productType: type,
      productTypeReason: reason,
      ...(productKind ? { productKind } : {}),
      interestIds,
      price,
      budget: fit,
      semantic,
      affinity: ideaAffinity,
      learned,
      trend: trendScore > 0 && trend ? { score: trendScore, term: trend.term, category: trend.category } : undefined,
      score: base * TYPE_MULTIPLIER[type],
      hiddenBy,
    };
  });

  // 2. Deduplicate near-identical listings across intents.
  const deduped = dedupeListings(
    scored.map((idea) => ({ product: idea.product, key: idea.product.product.canonicalId, idea }))
  );
  const unique = deduped.kept.map((entry) => entry.idea);

  // 3. Rank.
  unique.sort((a, b) => b.score - a.score || a.position - b.position);
  const visible = unique.filter((idea) => !idea.hiddenBy);

  // 3b. Bound how much of the grid any one kind may take. Votes reorder the
  //     grid; they do not get to narrow it to the kinds already liked. The cap
  //     is the pool's even share rather than a constant, because the affinity
  //     bonus does not only lift a liked kind to the top — it lifts *all* of
  //     that kind's supply, so a constant head-only cap left the surplus to
  //     fill the rest of the grid. Cards beyond the share are dropped, which is
  //     the only way the mix can change; the grid loses a couple of duplicates
  //     of the same kind, never a kind.
  const kindOf = (idea: RankedIdea) => idea.productKind ?? OTHER_PRODUCT_TYPE;
  const distinctKinds = new Set(visible.map(kindOf)).size;
  const cap = Math.max(MAX_PER_KIND, evenShare(visible.length, distinctKinds));
  const mixed = diversifyByKey(visible, {
    keyOf: kindOf,
    maxPerKey: cap,
    limit: visible.length,
  });

  // 4. Reserve a few slots for kinds this recipient has never voted on, so the
  //    grid cannot collapse into "more of what they already liked".
  const bestPerKind = new Map<string, RankedIdea>();
  for (const idea of mixed) {
    if (idea.productKind && !bestPerKind.has(idea.productKind)) {
      bestPerKind.set(idea.productKind, idea);
    }
  }
  const picks = planExploration({
    candidates: Array.from(bestPerKind.values()).map((idea) => ({
      id: idea.product.product.canonicalId,
      kind: idea.productKind as string,
    })),
    ledger: options.ledger,
    recipientId: options.recipientId,
    total: mixed.length,
    now,
  });
  const ordered: RankedIdea[] = applyExploration(
    mixed.map((idea) => ({ ...idea, id: idea.product.product.canonicalId })),
    picks
  );

  return {
    ideas: ordered,
    bundles: buildBundles(visible, options),
    hidden: {
      dismissed: unique.filter((idea) => idea.hiddenBy === 'dismissed').length,
      replacementParts: unique.filter((idea) => idea.hiddenBy === 'replacement_part').length,
      ageExcluded: unique.filter((idea) => idea.hiddenBy === 'age_excluded').length,
    },
    duplicatesRemoved: deduped.removed.length,
    explored: picks.length,
  };
}

// ── Bundling ───────────────────────────────────────────────────────────

const PARTNER_TYPES = new Set<ProductType>(['consumable', 'accessory']);

/**
 * Pair a core gift with a related consumable/accessory.
 *
 * Only runs when the recipient gave more than one interest — the spec's case
 * ("Cooking" and "Baking" both active) — so a single-interest profile does not
 * get arbitrary add-ons. A bundle must not exceed the budget by more than 15%.
 */
export function buildBundles(ideas: RankedIdea[], options: RankOptions): Bundle[] {
  if (options.interests.length < 2) return [];

  const bundles: Bundle[] = [];
  const used = new Set<string>();
  const budget = options.budgetMax;

  const partnerFor = (core: RankedIdea, requireComplementary: boolean): RankedIdea | undefined =>
    ideas.find((candidate) => {
      if (candidate === core) return false;
      if (used.has(candidate.product.product.canonicalId)) return false;
      if (candidate.intentId === core.intentId) return false;
      if (requireComplementary && !PARTNER_TYPES.has(candidate.productType)) return false;

      // Different interest is the point of a bundle: "cooking tool + baking".
      const differentInterest =
        candidate.interestIds.some((id) => !core.interestIds.includes(id)) ||
        (candidate.interestIds.length === 0 && core.interestIds.length === 0);
      if (!differentInterest) return false;

      if (core.price && candidate.price && core.price + candidate.price > budget * 1.15) return false;
      return true;
    });

  for (const core of ideas) {
    if (bundles.length >= 2) break;
    if (core.productType !== 'main') continue;
    if (used.has(core.product.product.canonicalId)) continue;

    // Prefer the spec's case — a tool plus something that gets used up. If the
    // searches returned no consumable/accessory, fall back to a second gift
    // from the other interest, which is still a better suggestion than nothing.
    const complementary = partnerFor(core, true);
    const partner = complementary ?? partnerFor(core, false);
    if (!partner) continue;

    used.add(core.product.product.canonicalId);
    used.add(partner.product.product.canonicalId);
    bundles.push({
      id: `${core.intentId}::${partner.intentId}`,
      label: `${core.intentLabel} + ${partner.intentLabel}`,
      rationale: complementary
        ? 'One thing to use and one thing that gets used up — a complete gift from two interests.'
        : 'Two interests, two gifts: the pair covers both hobbies without doubling up.',
      items: [core, partner],
    });
  }

  return bundles;
}
