// ── Price plausibility guard ────────────────────────────────────────────
//
// External Shopify merchants sometimes feed the catalogue their monthly
// financing/lease payment as the product price (e.g. a $1,299 robot vacuum
// listed at $41.94/mo). The feed carries no installment metadata, so the only
// reliable signal is the product's own price set: an external ask that is a
// tiny fraction of every comparable ask for the same product (or the same
// model family) is not a real total price.
//
// Deterministic and conservative:
//   • only external Shopify offers are ever removed;
//   • a native retailer's price is never changed, only used as evidence;
//   • comparisons respect currency, condition and variant comparability;
//   • the ratio threshold is extreme (20% of the reference) so genuine sales,
//     older budget models and accessories are left alone.

import { classifyProductType } from '@/lib/gift/product-type';
import { areOfferPricesComparable } from './offer-normalize';
import { productTypeOf } from './product-type';
import type { CanonicalProduct, NormalizedOffer } from './types';

/** An external offer below this share of its reference price is suspect. */
export const IMPLAUSIBLE_PRICE_RATIO = 0.2;

/**
 * An isolated external ask below this share of the brand's normal main-product
 * price is rejected even without a proven seller. Deliberately tighter than
 * the proven-comparison ratio so a budget model in the same brand survives.
 */
export const ISOLATED_PRICE_FLOOR_RATIO = 0.15;

/** Below this amount a low ask is as likely a real budget item as a payment. */
export const ISOLATED_PRICE_MIN_AMOUNT = 20;

const EXTERNAL_VARIANT_PREFIX = 'gid://catalog/ExternalVariant/';
const EXTERNAL_SELLER_PREFIX = 'gid://catalog/ExternalMerchant/';

/**
 * External Shopify sellers we do not propagate a suspicion across: one odd
 * listing at Amazon/Target says nothing about the rest of their catalogue.
 */
const MAJOR_SELLER_PATTERN =
  /\b(amazon|walmart|target|best buy|home depot|lowe'?s|costco|sam'?s club|kohl'?s|wayfair|newegg|etsy|ebay)\b/i;

/** Title language for parts/accessories that the gift classifier may miss. */
const PART_OR_ACCESSORY_PATTERN =
  /\b(accessor(?:y|ies)|replacement|spare\b|compatible\b|dust bags?\b|(?:filter|brush|mop|bag|part|kit)s? for\b|for roborock\b)/i;

const GENERIC_TITLE_WORDS = new Set([
  'robot', 'robotic', 'vacuum', 'cleaner', 'cleaners', 'mop', 'and', 'with', 'for',
  'the', 'a', 'an', 'new', 'plus', 'black', 'white', 'grey', 'gray', 'silver',
  'self', 'empty', 'emptying', 'clean', 'cleaning', 'smart', 'home', 'app', 'wifi',
  'inch', 'inches', 'series', 'pack', 'packs', 'combo', 'edition', 'model', '2024',
  '2025', '2026', '2027',
]);

/** True when the offer came from Shopify's external-merchant catalogue. */
export function isExternalShopifyOffer(offer: NormalizedOffer): boolean {
  if (offer.providerId !== 'shopify') return false;
  const ids = [
    offer.providerOfferId,
    offer.seller?.id,
    ...(offer.variants ?? []).map((variant) => variant.providerVariantId),
  ];
  return ids.some(
    (id): id is string =>
      typeof id === 'string' &&
      (id.startsWith(EXTERNAL_VARIANT_PREFIX) || id.startsWith(EXTERNAL_SELLER_PREFIX))
  );
}

function priceAmount(offer: NormalizedOffer): number | undefined {
  const amount = offer.price?.amount;
  return typeof amount === 'number' && Number.isFinite(amount) ? amount : undefined;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

/** Nearest-rank 75th percentile: ignores a minority of implausibly low asks. */
function upperPrice(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.75) - 1)];
}

function brandOf(product: CanonicalProduct, offer: NormalizedOffer): string {
  const brand =
    product.brand ??
    offer.identityHints?.brand ??
    offer.attributes?.brand ??
    product.identity.brand ??
    '';
  return brand.trim().toLowerCase();
}

function titleTokens(title: string, brand: string): Set<string> {
  const brandTokens = new Set(
    brand
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter(Boolean)
  );
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter(
        (token) =>
          token.length >= 2 &&
          !GENERIC_TITLE_WORDS.has(token) &&
          !brandTokens.has(token)
      )
  );
}

/** Two products share a model family when at least two model tokens and one
 *  digit-bearing token overlap (e.g. "saros 20" or "qrevo curv 2 flow"). */
function sharesModelFamily(a: Set<string>, b: Set<string>): boolean {
  let shared = 0;
  let hasDigit = false;
  for (const token of a) {
    if (!b.has(token)) continue;
    shared += 1;
    if (/\d/.test(token)) hasDigit = true;
  }
  return shared >= 2 && hasDigit;
}

function isMainProduct(product: CanonicalProduct): boolean {
  if (PART_OR_ACCESSORY_PATTERN.test(product.title)) return false;
  return classifyProductType(product.title).type === 'main';
}

type ProductOffer = { product: CanonicalProduct; offer: NormalizedOffer };

/**
 * Remove external Shopify offers whose price is implausibly low compared with
 * the same product's other offers, the same model family's other offers, or —
 * for a seller already proven to publish installment prices — the brand's
 * normal main-product price.
 */
export function filterImplausibleOffers(products: CanonicalProduct[]): CanonicalProduct[] {
  const removed = new Set<NormalizedOffer>();
  const removedBySeller = new Map<string, number>();

  const markRemoved = (offer: NormalizedOffer) => {
    if (removed.has(offer)) return;
    removed.add(offer);
    const sellerId = offer.seller?.id;
    if (sellerId) {
      removedBySeller.set(sellerId, (removedBySeller.get(sellerId) ?? 0) + 1);
    }
  };

  // 1. Same canonical product. This is the strongest evidence: entity
  // resolution already matched these offers to the identical listing.
  for (const product of products) {
    for (const candidate of product.offers) {
      if (!isExternalShopifyOffer(candidate)) continue;
      const amount = priceAmount(candidate);
      if (amount === undefined) continue;

      const comparable = product.offers.filter((other) => {
        if (other === candidate) return false;
        const otherAmount = priceAmount(other);
        if (otherAmount === undefined) return false;
        return areOfferPricesComparable(candidate, other);
      });
      if (comparable.length === 0) continue;

      const reference = median(comparable.map((other) => priceAmount(other)!));
      if (reference > 0 && amount < reference * IMPLAUSIBLE_PRICE_RATIO) {
        markRemoved(candidate);
      }
    }
  }

  // 2. Same model family in the result set (e.g. another Saros 20 listing).
  // Entity resolution can split identical models across clusters when the
  // titles differ slightly; the model tokens still catch them.
  const entries: ProductOffer[] = products.flatMap((product) =>
    product.offers.map((offer) => ({ product, offer }))
  );
  const tokenCache = new Map<CanonicalProduct, Set<string>>();
  const typeCache = new Map<CanonicalProduct, string>();
  const typeFor = (product: CanonicalProduct): string => {
    const cached = typeCache.get(product);
    if (cached) return cached;
    const type = productTypeOf({ name: product.title });
    typeCache.set(product, type);
    return type;
  };
  const tokensFor = (product: CanonicalProduct, offer: NormalizedOffer): Set<string> => {
    const cached = tokenCache.get(product);
    if (cached) return cached;
    const tokens = titleTokens(product.title || offer.title, brandOf(product, offer));
    tokenCache.set(product, tokens);
    return tokens;
  };

  for (const candidateEntry of entries) {
    const { product, offer: candidate } = candidateEntry;
    if (removed.has(candidate) || !isExternalShopifyOffer(candidate)) continue;
    const amount = priceAmount(candidate);
    if (amount === undefined) continue;
    if (!isMainProduct(product)) continue;

    const brand = brandOf(product, candidate);
    if (!brand) continue;
    const candidateTokens = tokensFor(product, candidate);

    const familyAmounts = entries
      .filter(({ product: otherProduct, offer: other }) => {
        if (otherProduct === product) return false;
        if (removed.has(other)) return false;
        if (!isMainProduct(otherProduct)) return false;
        if (brandOf(otherProduct, other) !== brand) return false;
        if (priceAmount(other) === undefined) return false;
        if (!areOfferPricesComparable(candidate, other)) return false;
        return sharesModelFamily(candidateTokens, tokensFor(otherProduct, other));
      })
      .map(({ offer }) => priceAmount(offer)!);

    if (familyAmounts.length === 0) continue;
    const reference = upperPrice(familyAmounts);
    if (reference > 0 && amount < reference * IMPLAUSIBLE_PRICE_RATIO) {
      markRemoved(candidate);
    }
  }

  // 3. A merchant whose own feed has already produced provable installment
  // prices (two or more flagged offers) is checked against the brand's normal
  // main-product price for its remaining singleton listings.
  const suspectSellers = new Set(
    [...removedBySeller.entries()]
      .filter(([, count]) => count >= 2)
      .map(([sellerId]) => sellerId)
  );
  for (const { product, offer } of entries) {
    if (removed.has(offer) || !isExternalShopifyOffer(offer)) continue;
    const sellerId = offer.seller?.id;
    if (!sellerId || !suspectSellers.has(sellerId)) continue;
    if (offer.seller?.name && MAJOR_SELLER_PATTERN.test(offer.seller.name)) continue;
    const amount = priceAmount(offer);
    if (amount === undefined) continue;
    if (!isMainProduct(product)) continue;

    const brand = brandOf(product, offer);
    if (!brand) continue;
    const referenceAmounts = entries
      .filter(({ product: otherProduct, offer: other }) => {
        if (other === offer || removed.has(other)) return false;
        if (!isMainProduct(otherProduct)) return false;
        if (brandOf(otherProduct, other) !== brand) return false;
        if (priceAmount(other) === undefined) return false;
        if (!areOfferPricesComparable(offer, other)) return false;
        if (!isExternalShopifyOffer(other) || !other.seller?.id) return true;
        return !suspectSellers.has(other.seller.id);
      })
      .map(({ offer: other }) => priceAmount(other)!);

    if (referenceAmounts.length < 2) continue;
    const reference = median(referenceAmounts);
    if (reference > 0 && amount < reference * IMPLAUSIBLE_PRICE_RATIO) {
      markRemoved(offer);
    }
  }

  // 4. Conservative floor for any remaining external main product: an ask
  // below 8% of the brand's typical price for the same product type is not a
  // real total price even when no comparable listing exists in this result set.
  for (const { product, offer } of entries) {
    if (removed.has(offer) || !isExternalShopifyOffer(offer)) continue;
    const amount = priceAmount(offer);
    if (amount === undefined) continue;
    if (amount < ISOLATED_PRICE_MIN_AMOUNT) continue;
    if (!isMainProduct(product)) continue;
    const brand = brandOf(product, offer);
    if (!brand) continue;
    const type = typeFor(product);
    const referenceAmounts = entries
      .filter(({ product: otherProduct, offer: other }) => {
        if (other === offer || removed.has(other)) return false;
        if (!isMainProduct(otherProduct)) return false;
        if (brandOf(otherProduct, other) !== brand) return false;
        if (typeFor(otherProduct) !== type) return false;
        if (priceAmount(other) === undefined) return false;
        return areOfferPricesComparable(offer, other);
      })
      .map(({ offer: other }) => priceAmount(other)!);
    if (referenceAmounts.length < 3) continue;
    const reference = median(referenceAmounts);
    if (reference > 0 && amount < reference * ISOLATED_PRICE_FLOOR_RATIO) {
      markRemoved(offer);
    }
  }

  if (removed.size === 0) return products;

  return products
    .map((product) => ({
      ...product,
      offers: product.offers.filter((offer) => !removed.has(offer)),
    }))
    .filter((product) => product.offers.length > 0);
}
