// ── Deterministic ranking engine ────────────────────────────────────────
//
// Ranks canonical products and their offers using the criteria weights
// from the SearchPlan. Does NOT use LLM for ranking — this is pure
// deterministic code.

import {
  bestTitleRelevance,
  extractQueryRelevance,
  type QueryRelevance,
} from './relevance';
import { classifyProductType } from './product-type';
import { priceBand } from '@/lib/learning';
import { facetsFor, isDownvoted, isSuppressed, sanitizeVector, tasteAffinity } from '@/lib/taste/ledger';
import type {
  CanonicalProduct,
  NormalizedOffer,
  RankedOffer,
  RankedProduct,
  SearchPlan,
  ShopperPreferences,
} from './types';

// ── Scoring helpers ────────────────────────────────────────────────────

type CriterionScore = {
  criterion: string;
  rawValue?: number | string | boolean;
  weightedContribution: number;
  reason: string;
};

/**
 * Words that carry no discriminating meaning in a requested feature.
 * "a mop with rollers" must not match a product merely because it is "with".
 */
const FEATURE_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'with', 'for', 'of', 'to', 'in', 'on', 'plus', 'that', 'this',
]);

function featureTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token.length > 1 && !FEATURE_STOPWORDS.has(token));
}

/** Plural-insensitive token so "rollers" matches "roller" and vice versa. */
function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 3 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s')) return token.slice(0, -1);
  return token;
}

/**
 * The text a requested feature is matched against.
 *
 * Before attributes were mined, `featureMatch` searched
 * `offer.evidence.fieldsProvided` — the *names* of fields ("title price
 * image") — so any request containing "price" or "image" scored as matched and
 * real features could never match at all. The haystack is now the title, the
 * description and the parsed specifications/features, tokenised so
 * "self-emptying" matches "self emptying" without either word needing to be
 * adjacent.
 */
function offerFeatureHaystack(offer: NormalizedOffer): string {
  const text = [
    offer.title,
    offer.description ?? '',
    ...(offer.features ?? []),
    ...(offer.specifications ?? []).flatMap((spec) => [spec.label, spec.value]),
  ].join(' ');
  return ` ${featureTokens(text).map(stemToken).join(' ')} `;
}

/**
 * Score a single offer against the ranking criteria.
 */
function scoreOffer(
  offer: NormalizedOffer,
  plan: SearchPlan,
  preferences?: ShopperPreferences
): { score: number; breakdown: CriterionScore[] } {
  const breakdown: CriterionScore[] = [];
  let totalScore = 0;

  for (const { criterion, weight } of plan.ranking) {
    let raw: number = 0;
    let reason = '';

    switch (criterion) {
      case 'price': {
        // A provider can hand back a price object with no usable amount (e.g.
        // an unavailable Best Buy listing). Treat that as missing rather than
        // crashing the whole response on `.toFixed`.
        const amount = offer.price?.amount;
        if (typeof amount === 'number' && Number.isFinite(amount)) {
          // Landed cost = item price + cheapest known shipping. Bounded
          // inverse curve (no cliff at $1000 like a linear scale has):
          // $50 → 0.80, $200 → 0.50, $1000 → 0.17, $5000 → 0.04.
          const shipping = offer.fulfillment?.shippingCost?.amount ?? 0;
          const landed = amount + shipping;
          const normalized = 1 / (1 + landed / 200);
          raw = normalized;
          reason =
            shipping > 0
              ? `Landed ${offer.price!.currency} ${landed.toFixed(2)} (incl. ${shipping.toFixed(2)} shipping)`
              : `Listed price: ${offer.price!.currency} ${amount.toFixed(2)}`;
        } else {
          // Missing price: penalize
          raw = -0.5;
          reason = 'Price not available';
        }
        break;
      }

      case 'featureMatch': {
        // Check how many required features match
        const features = plan.hardFilters.requiredFeatures || [];
        const preferences_ = preferences?.priorities || [];
        const allFeatures = [...features, ...preferences_];
        if (allFeatures.length > 0) {
          const haystack = offerFeatureHaystack(offer);
          const matched = allFeatures.filter((feature) => {
            const tokens = featureTokens(feature).map(stemToken);
            return tokens.length > 0 && tokens.every((token) => haystack.includes(` ${token} `));
          }).length;
          raw = matched / allFeatures.length;
          reason = `Matched ${matched}/${allFeatures.length} requested features`;
        } else {
          raw = 1;
          reason = 'No specific features requested';
        }
        break;
      }

      case 'availability': {
        if (offer.availability === 'in_stock') {
          raw = 1;
          reason = 'Verified in stock';
        } else if (offer.availability === 'limited') {
          raw = 0.7;
          reason = 'Limited availability';
        } else if (offer.availability === 'out_of_stock') {
          raw = 0;
          reason = 'Out of stock';
        } else {
          raw = 0.3;
          reason = 'Availability not verified';
        }
        break;
      }

      case 'shipping': {
        if (offer.fulfillment?.shippingSupported) {
          raw = 1;
          reason = 'Shipping supported';
          // Bonus for shipping estimate
          if (offer.fulfillment.shippingEstimate) {
            raw = 1.1;
            reason = `Shipping supported (${offer.fulfillment.shippingEstimate})`;
          }
        } else if (offer.fulfillment?.shippingSupported === false) {
          raw = 0;
          reason = 'No shipping available';
        } else {
          raw = 0.3;
          reason = 'Shipping information not provided';
        }
        break;
      }

      case 'pickup': {
        if (offer.fulfillment?.pickupSupported) {
          raw = 1;
          reason = 'In-store pickup available';
        } else {
          raw = 0.3;
          reason = 'Pickup information not provided';
        }
        break;
      }

      case 'seller': {
        if (offer.seller) {
          if (offer.seller.type === 'retailer') {
            raw = 0.9;
            reason = `Direct retailer: ${offer.seller.name || 'Unknown'}`;
          } else if (offer.seller.type === 'marketplace_seller') {
            // Marketplace seller: score based on rating
            raw = offer.seller.rating ? offer.seller.rating / 100 : 0.5;
            reason = `Marketplace seller: ${offer.seller.name || 'Unknown'} (${offer.seller.rating || 'no'} rating)`;
          } else {
            raw = 0.5;
            reason = `Seller: ${offer.seller.name || 'Unknown'}`;
          }
        } else {
          raw = 0.2;
          reason = 'Seller information not available';
        }
        break;
      }

      case 'retailer': {
        // Score based on the shopper's *explicit* retailer selection. Learned
        // retailer affinity does not exist on purpose: a vote is about a
        // product, not about who sold it, and which stores are searched is the
        // shopper's filter (`includedProviders` / `excludedProviders`).
        // With no selection every retailer scores the same 0.7, so none is
        // advantaged by learning.
        const preferredProviders = preferences?.includedProviders;
        if (preferredProviders?.length) {
          raw = preferredProviders.includes(offer.providerId) ? 1 : 0.3;
          reason = `Retailer: ${offer.providerId}${preferredProviders.includes(offer.providerId) ? ' (preferred)' : ''}`;
        } else {
          raw = 0.7;
          reason = `Retailer: ${offer.providerId}`;
        }
        break;
      }

      case 'brandPreference': {
        const preferredBrands = plan.hardFilters.preferredBrands || preferences?.preferredBrands;
        const excludedBrands = plan.hardFilters.excludedBrands || preferences?.excludedBrands;

        if (excludedBrands?.length && offer.evidence.fieldsProvided.includes('seller')) {
          const sellerName = offer.seller?.name?.toLowerCase() || '';
          if (excludedBrands.some(b => sellerName.includes(b.toLowerCase()))) {
            raw = 0;
            reason = 'Brand is excluded';
            break;
          }
        }

        if (preferredBrands?.length) {
          const sellerName = offer.seller?.name?.toLowerCase() || '';
          const titleLower = offer.title.toLowerCase();
          if (preferredBrands.some(b => sellerName.includes(b.toLowerCase()) || titleLower.includes(b.toLowerCase()))) {
            raw = 1;
            reason = 'Preferred brand matched';
          } else {
            raw = 0.4;
            reason = 'Not a preferred brand';
          }
        } else {
          raw = 0.5;
          reason = 'No brand preference specified';
        }
        break;
      }

      case 'variantFit': {
        if (offer.comparableVariant?.comparability === 'equivalent') {
          raw = 1;
          reason = 'Variant matches request';
        } else if (offer.comparableVariant?.comparability === 'different_variant') {
          raw = 0.3;
          reason = 'Different variant than requested';
        } else {
          raw = 0.7;
          reason = 'Variant compatibility unknown';
        }
        break;
      }

      case 'condition': {
        if (offer.condition === 'new') {
          raw = 1;
          reason = 'New condition';
        } else if (offer.condition === 'refurbished') {
          raw = 0.7;
          reason = 'Refurbished';
        } else if (offer.condition === 'open_box') {
          raw = 0.6;
          reason = 'Open box';
        } else if (offer.condition === 'used') {
          raw = 0.4;
          reason = 'Used';
        } else {
          raw = 0.3;
          reason = 'Condition unknown';
        }

        // If user explicitly wants used/refurbished, invert scoring
        if (preferences?.allowedConditions?.includes('used') && !preferences.allowedConditions.includes('new')) {
          if (offer.condition === 'used') raw = 1;
          if (offer.condition === 'new') raw = 0.5;
        }
        break;
      }

      case 'preferenceFit': {
        // General preference fit: how well does this offer match stated priorities
        if (preferences?.priorities?.length) {
          const searchText = `${offer.title} ${offer.evidence.fieldsProvided.join(' ')}`.toLowerCase();
          const matches = preferences.priorities.filter(p => searchText.includes(p.toLowerCase())).length;
          raw = matches / preferences.priorities.length;
          reason = `Matched ${matches}/${preferences.priorities.length} user priorities`;
        } else {
          raw = 0.7;
          reason = 'No user priorities specified';
        }
        break;
      }
    }

    const contribution = raw * weight;
    totalScore += contribution;

    breakdown.push({
      criterion,
      rawValue: raw,
      weightedContribution: contribution,
      reason,
    });
  }

  return { score: totalScore, breakdown };
}

// ── Product scoring ────────────────────────────────────────────────────

/**
 * How much weight query relevance may claim, as a share of the plan's own
 * total weight. Half is enough to put an exact model match ahead of a cheaper
 * relative or accessory, while leaving the plan's price/condition preferences
 * decisive between products that match the query equally well.
 */
const RELEVANCE_WEIGHT_SHARE = 0.5;

/**
 * Learned-affinity nudge.
 *
 * `ShopperPreferences.preferredProductTypes` / `preferredPriceBands` come from
 * the on-device profile (lib/learning.ts). The bonus is deliberately tiny and
 * additive, for two reasons:
 *
 *   · the ranker must stay deterministic and query-led — this only separates
 *     products the query already matched, and a wrong guess costs a fraction of
 *     the relevance term;
 *   · a single preference must not turn the results into a brand bubble, so the
 *     term cannot rescue a product the plan's own criteria ranked low.
 *
 * Type matching uses the shared taxonomy, not raw category strings, so a
 * shopper who keeps opening `headphones` gets the nudge for all headphones
 * regardless of which retailer's category label they arrived under.
 *
 * The signed taste vector (explicit thumbs, lib/taste/) is folded in here with
 * the same function the client re-ranks with, so a vote cast after a response
 * arrived lands in the identical place a re-fetch would put it.
 */
function learnedAffinity(
  product: CanonicalProduct,
  preferences?: ShopperPreferences
): { value: number; contribution: number; reason?: string } {
  const types = preferences?.preferredProductTypes ?? [];
  const bands = preferences?.preferredPriceBands ?? [];
  const taste = preferences?.taste;
  if (types.length === 0 && bands.length === 0 && !taste) {
    return { value: 0, contribution: 0 };
  }

  let contribution = 0;
  const reasons: string[] = [];

  if (taste) {
    const cheapest = product.offers
      .map((offer) => offer.price?.amount)
      .filter((amount): amount is number => typeof amount === 'number' && Number.isFinite(amount))
      .sort((a, b) => a - b)[0];
    const affinity = tasteAffinity(
      facetsFor({
        id: product.canonicalId,
        name: product.title,
        brand: product.brand,
        price: cheapest,
      }),
      taste
    );
    contribution += affinity.contribution;
    if (affinity.reasons.length > 0) reasons.push(...affinity.reasons.slice(0, 2));
  }

  if (types.length > 0) {
    const classified = classifyProductType({
      name: product.title,
      ...(product.description ? { description: product.description } : {}),
      ...(product.category ? { category: product.category } : {}),
    });
    if (classified.type !== 'other' && types.includes(classified.type)) {
      contribution += 0.02;
      reasons.push(`You often look at ${classified.label.toLowerCase()}`);
    }
  }

  if (bands.length > 0) {
    const cheapest = product.offers
      .map((offer) => offer.price?.amount)
      .filter((amount): amount is number => typeof amount === 'number' && Number.isFinite(amount))
      .sort((a, b) => a - b)[0];
    const band = priceBand(cheapest);
    if (band && bands.includes(band)) {
      contribution += 0.01;
      reasons.push(`In a price range you shop in`);
    }
  }

  return {
    value: Number(contribution.toFixed(3)),
    contribution,
    ...(reasons.length > 0 ? { reason: reasons.slice(0, 2).join('; ') } : {}),
  };
}

function scoreProduct(
  product: CanonicalProduct,
  plan: SearchPlan,
  preferences?: ShopperPreferences,
  relevance?: QueryRelevance,
  relevanceWeight = 0
): {
  productScore: number;
  relevanceScore: number;
  breakdown: CriterionScore[];
  bestOffer?: RankedOffer;
  alternates: RankedOffer[];
} {
  // Score each offer
  const scoredOffers: RankedOffer[] = product.offers.map(offer => {
    const { score, breakdown } = scoreOffer(offer, plan, preferences);

    const reasons: string[] = [];
    const tradeoffs: string[] = [];

    // Only differentiating signals. Generic labels ("competitively priced",
    // "brand new condition", "in stock") appeared on nearly every card and
    // were noise, so they are intentionally not emitted.
    if (offer.fulfillment?.shippingCost?.amount === 0) {
      reasons.push('Free shipping');
    }

    if (!offer.price) tradeoffs.push('Price not available');
    if (offer.availability === 'out_of_stock') tradeoffs.push('Out of stock');
    if (offer.condition === 'refurbished') tradeoffs.push('Refurbished');
    else if (offer.condition === 'open_box') tradeoffs.push('Open box');
    else if (offer.condition === 'used') tradeoffs.push('Used');
    if (offer.seller?.type === 'marketplace_seller') tradeoffs.push('Marketplace seller');

    return {
      offer,
      offerScore: score,
      scoreBreakdown: breakdown,
      reasonsToChoose: reasons,
      tradeoffs,
      uncertaintyFlags: offer.uncertaintyFlags,
    };
  });

  // Sort offers by score descending
  scoredOffers.sort((a, b) => b.offerScore - a.offerScore);

  // Product score = best offer score, with some product-level adjustments
  const bestOffer = scoredOffers[0];
  const productScore = bestOffer ? bestOffer.offerScore : 0;

  // Product-level score breakdown mirrors the best offer plus coverage
  const productBreakdown = bestOffer
    ? (bestOffer.scoreBreakdown ?? []).map(b => ({ ...b }))
    : [];

  // Query relevance is scored on the product's titles, not the plan's
  // criteria: the planner has no way to express "this is the model I typed",
  // and the LLM must never be able to override it.
  let relevanceScore = 1;
  if (relevance && relevance.contentTokens.length > 0 && relevanceWeight > 0) {
    const titleRelevance = bestTitleRelevance(product.offers, relevance);
    relevanceScore = titleRelevance.score;
    productBreakdown.push({
      criterion: 'queryRelevance',
      rawValue: Number(relevanceScore.toFixed(3)),
      weightedContribution: relevanceScore * relevanceWeight,
      reason: titleRelevance.exactModel
        ? `Exact model match (${titleRelevance.matchedTokens.join(', ')})`
        : titleRelevance.matchedTokens.length > 0
          ? `Matched ${titleRelevance.matchedTokens.join(', ')}${
              titleRelevance.missingTokens.length > 0
                ? `; missing ${titleRelevance.missingTokens.join(', ')}`
                : ''
            }`
          : 'Matches none of the query terms',
    });
  }

  // Add source coverage as a bonus
  const coverageScore = Math.min(1, product.sourceProviders.length / 6);
  productBreakdown.push({
    criterion: 'sourceCoverage',
    rawValue: product.sourceProviders.length,
    weightedContribution: coverageScore * 0.02,
    reason: `Found at ${product.sourceProviders.length} of 6 sources`,
  });

  // Learned affinity is reported only when it actually applies, so unaffected
  // products carry no extra breakdown row.
  const affinity = learnedAffinity(product, preferences);
  if (affinity.contribution !== 0 && affinity.reason) {
    productBreakdown.push({
      criterion: 'learnedAffinity',
      rawValue: affinity.value,
      weightedContribution: affinity.contribution,
      reason: affinity.reason,
    });
  }

  return {
    productScore:
      productScore +
      relevanceScore * relevanceWeight +
      coverageScore * 0.02 +
      affinity.contribution,
    relevanceScore,
    breakdown: productBreakdown,
    bestOffer,
    alternates: scoredOffers.slice(1),
  };
}

// ── Main ranking function ──────────────────────────────────────────────

/** Landed cost (price + known shipping), Infinity when price is unknown. */
function landedAmount(offer: NormalizedOffer): number {
  const amount = offer.price?.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return Infinity;
  return amount + (offer.fulfillment?.shippingCost?.amount ?? 0);
}

export function rankProducts(
  products: CanonicalProduct[],
  plan: SearchPlan,
  preferences?: ShopperPreferences
): RankedProduct[] {
  // The taste vector arrives from browser storage and may be stale or hand-
  // edited; normalise it once here rather than trusting it per product.
  const effectivePreferences: ShopperPreferences | undefined = preferences?.taste
    ? { ...preferences, taste: sanitizeVector(preferences.taste) }
    : preferences;
  const relevance = extractQueryRelevance(plan.canonicalIntent);
  const planWeight = plan.ranking.reduce((sum, criterion) => sum + criterion.weight, 0);
  const relevanceWeight = relevance.contentTokens.length > 0
    ? planWeight * RELEVANCE_WEIGHT_SHARE
    : 0;

  const scored = products
    // A downvote is the one taste signal strong enough to remove a match: the
    // shopper told us this product is not what they wanted, so re-ordering it
    // lower would be ignoring them. Dropped before scoring so the ranking (and
    // any "N results" count) reflects what will be shown. Repeated downvotes on
    // the same type/brand suppress the whole group, and that decision has to
    // happen here too — otherwise a re-fetch would resurrect exactly the cards
    // the client just hid. The retailer is never part of this: a vote about a
    // product must not take a whole retailer's results off the page.
    .filter((product) => {
      const taste = effectivePreferences?.taste;
      if (!taste) return true;
      const facets = facetsFor({
        id: product.canonicalId,
        name: product.title,
        brand: product.brand,
        price: product.offers[0]?.price?.amount,
      });
      return !isDownvoted(taste, product.canonicalId) && !isSuppressed(facets, taste);
    })
    .map(product => {
    const { productScore, relevanceScore, breakdown, bestOffer, alternates } = scoreProduct(
      product,
      plan,
      effectivePreferences,
      relevance,
      relevanceWeight
    );

    // Product-level reasons and tradeoffs
    const reasonsToChoose: string[] = [];
    const tradeoffs: string[] = [];
    const uncertaintyFlags: string[] = [];

    if (bestOffer) {
      reasonsToChoose.push(...bestOffer.reasonsToChoose.slice(0, 2));
      tradeoffs.push(...bestOffer.tradeoffs.slice(0, 2));
    }

    if (product.offers.length > 1) {
      const bestLanded = bestOffer ? landedAmount(bestOffer.offer) : Infinity;
      const minLanded = Math.min(...product.offers.map(landedAmount));
      if (Number.isFinite(bestLanded) && bestLanded <= minLanded) {
        reasonsToChoose.push(`Lowest delivered price of ${product.offers.length} offers`);
      }
    }

    if (product.warnings.length > 0) {
      uncertaintyFlags.push(...product.warnings);
    }

    return {
      product,
      rank: 0, // Set after sorting
      productScore,
      relevanceScore,
      bestOffer,
      alternateOffers: alternates,
      scoreBreakdown: breakdown,
      reasonsToChoose,
      tradeoffs,
      uncertaintyFlags,
    };
  });

  // Sort by product score descending
  scored.sort((a, b) => b.productScore - a.productScore);

  // Assign ranks with stable tie-breaking
  scored.forEach((item, index) => {
    item.rank = index + 1;
  });

  return scored;
}

// ── Wire serialization ──────────────────────────────────────────────────

/**
 * Strip per-criterion score breakdowns before sending results to clients.
 *
 * The breakdowns are useful for debugging and explanation UIs, but they can
 * double the payload size for large result sets (each offer carries ~8
 * criterion entries). No client consumes them, so they are omitted from API
 * responses. The ranker itself still produces them internally.
 */
export function toWireResults(ranked: RankedProduct[]): RankedProduct[] {
  return ranked.map(r => ({
    ...r,
    scoreBreakdown: undefined,
    bestOffer: r.bestOffer
      ? { ...r.bestOffer, scoreBreakdown: undefined }
      : undefined,
    alternateOffers: r.alternateOffers.map(o => ({
      ...o,
      scoreBreakdown: undefined,
    })),
  }));
}
