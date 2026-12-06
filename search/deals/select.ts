import { categorizeProduct } from '@/lib/categorize-product';
import { isExpired } from '@/lib/sale-label';
import type { ProductCategory } from '@/types/categories';
import type { SaleKind, SaleSignal, UnifiedProduct } from '@/types/unified';
import { detectBrand } from './brands';
import { productType } from './product-type';
import type { DealCandidate } from './types';

// ── Selection rules ────────────────────────────────────────────────────
//
// A deal qualifies on the merchant's own declaration, never on a price
// comparison we invented. Two paths qualify:
//
//   1. The merchant published a comparison price ("was" / compare-at /
//      strikethrough) and the markdown clears the dollar + percentage floors.
//   2. The merchant published no comparison price, but flagged the item with a
//      promotion strong enough to stand alone (clearance, flash deal, deal
//      feed). Savings show as 0 rather than as a guess.
//
// `originalPrice` alone is not enough: a list price above the sale price is
// the normal state of retail, not evidence of a promotion.
//
// Provenance alone is not enough either. Measured 2026-11-28 on the live
// feeds: Walmart clearance returns marketplace sellers with invented MSRPs
// (85% off a no-name power bank), Best Buy's deepest percentSavings are
// brands that always claim 76-96% off (Sonance, bObsweep, ZAGG), and eBay
// Browse markdowns were no-name dropship listings. So a candidate must also
// look like something a deals editor would post: a recognised brand, or a
// review history that proves real demand, at a price and discount a real
// retailer could plausibly offer.

/** Minimum stated savings, in dollars. */
export const MIN_SAVINGS = 3;
/** Minimum stated markdown, as a fraction of the merchant's comparison price. */
export const MIN_DISCOUNT_PCT = 0.1;
/**
 * Maximum markdown we will publish. Above 75% the comparison price is almost
 * always invented — the live feeds were full of 85-93% "deals" on unbranded
 * marketplace stock.
 */
export const MAX_DISCOUNT_PCT = 0.75;
/** Below this price a listing is an accessory, not a deal worth a card. */
export const MIN_PRICE = 10;
/** Review evidence required when the brand is not recognised. */
export const MIN_REVIEWS_UNKNOWN_BRAND = 100;
export const MIN_RATING_UNKNOWN_BRAND = 4;
/** Default feed size. */
export const DEFAULT_DEAL_LIMIT = 36;
/** Default cap per merchant, so no single retailer owns the page. */
export const DEFAULT_MAX_PER_SOURCE = 8;
/** Default cap per category, so no single aisle owns the page. */
export const DEFAULT_MAX_PER_CATEGORY = 10;
/** Default cap per brand, so one always-on-sale label cannot fill the page. */
export const DEFAULT_MAX_PER_BRAND = 2;
/** One merchant's catalog is not a deals page (Shopify single-brand stores). */
export const DEFAULT_MAX_PER_SELLER = 2;
/** Nine cookware sets in a row is a category page, not a deals page. */
export const DEFAULT_MAX_PER_TYPE = 3;
/** Second-pass slack on the per-source cap when the strict pass leaves a gap. */
const FILL_EXTRA_SOURCE_SLOTS = 2;
/**
 * Extra slots for the syndicated editorial source.
 *
 * `DEFAULT_MAX_PER_SOURCE` exists to stop one retailer's catalog from becoming
 * the page. A deal-editorial feed is the opposite problem: capped at retailer
 * depth it supplied only 8 cards, which was exactly enough to fill the "Most
 * popular" rail and leave "New today" empty. Measured 2026-12-02.
 */
export const SYNDICATION_EXTRA_SLOTS = 6;

function sourceCap(candidate: DealCandidate, base: number): number {
  return candidate.product.sale?.evidence === 'syndication-feed'
    ? base + SYNDICATION_EXTRA_SLOTS
    : base;
}

/**
 * Is this a product the feed should be willing to show at all?
 *
 * Recognised brand, or a review record that proves the product is real and
 * well liked. Applies to every path, including standalone clearance flags.
 */
function passesQualityBar(product: UnifiedProduct): boolean {
  // Syndicated deal posts have no review history by nature; the partner's own
  // community score already stands in for it, so the review bar does not apply.
  if (product.sale?.evidence === 'syndication-feed') return true;

  if (detectBrand(product.name, product.brand)) return true;

  const reviews = product.reviewCount ?? 0;
  const rating = product.customerRating ?? 0;
  return reviews >= MIN_REVIEWS_UNKNOWN_BRAND && rating >= MIN_RATING_UNKNOWN_BRAND;
}


/**
 * Promotion kinds strong enough to qualify without a published comparison
 * price. A bare `on-sale`/`compare-at` flag with no number cannot be shown as
 * a deal, because there is nothing to show.
 */
export const STANDALONE_SALE_KINDS: ReadonlySet<SaleKind> = new Set<SaleKind>([
  'freebie',
  'clearance',
  'flash-deal',
  'daily-deal',
  'limited-time',
  'deal-feed',
]);

/** Normalized title key so near-identical listings collapse to one deal. */
export function titleKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 1)
    .slice(0, 5)
    .join(' ');
}

/**
 * How loudly the source itself vouched for this promotion: community votes and
 * comments on a deal post. Bounded so heat can lift a modest markdown above a
 * deep one, but cannot by itself outrank a genuinely big discount.
 */
export function heatScore(sale: SaleSignal): number {
  const votes = Math.max(0, sale.heat?.votes ?? 0);
  const comments = Math.max(0, sale.heat?.comments ?? 0);
  return Math.min(Math.log10(1 + votes) * 8 + Math.log10(1 + comments) * 4, 28);
}

/**
 * Ordering key: percentage off, then source-vouched heat, then review-backed
 * popularity, then the promotion kind, then raw dollars. Deterministic — same
 * input (including the injected `now`) always produces the same feed.
 */
function dealScore(
  product: UnifiedProduct,
  sale: SaleSignal,
  savings: number,
  discountPct: number
): number {
  const popularity = Math.log10(1 + Math.max(0, product.reviewCount ?? 0));
  const flagBonus = STANDALONE_SALE_KINDS.has(sale.kind) ? 10 : 0;
  return (
    discountPct * 100 +
    heatScore(sale) +
    Math.min(popularity * 4, 16) +
    flagBonus +
    Math.min(savings, 200) / 100
  );
}

/**
 * Turn a normalized product into a deal candidate, or `null` when the product
 * carries no merchant-declared markdown.
 */
export function toDealCandidate(
  product: UnifiedProduct,
  category?: ProductCategory,
  now: Date = new Date()
): DealCandidate | null {
  const sale = product.sale;
  if (!sale) return null;

  // A promotion whose published end time has passed is no longer a deal, even
  // if the merchant's catalog still carries the old price.
  if (isExpired(sale.endsAt, now)) return null;

  const price = product.price;
  if (price === undefined || !Number.isFinite(price) || price < 0) return null;
  // A freebie is the one deal allowed at (and below) the price floor.
  const freebie = sale.kind === 'freebie';
  if (freebie) {
    if (price !== 0) return null;
  } else if (price < MIN_PRICE) {
    return null;
  }
  if (!product.image) return null;
  if (product.availableOnline === false) return null;
  if (!passesQualityBar(product)) return null;

  // Only trust a comparison price the merchant published and that is actually
  // above the current price.
  const wasPrice =
    sale.wasPrice !== undefined && Number.isFinite(sale.wasPrice) && sale.wasPrice > price
      ? sale.wasPrice
      : undefined;

  if (wasPrice === undefined) {
    if (!STANDALONE_SALE_KINDS.has(sale.kind)) return null;
    return {
      product,
      category: category ?? categorizeProduct(product),
      savings: 0,
      discountPct: 0,
      score: dealScore(product, sale, 0, 0),
    };
  }

  const savings = wasPrice - price;
  const discountPct = savings / wasPrice;
  if (savings < MIN_SAVINGS || discountPct < MIN_DISCOUNT_PCT) return null;
  if (discountPct > MAX_DISCOUNT_PCT) return null;

  return {
    product,
    category: category ?? categorizeProduct(product),
    savings,
    discountPct,
    score: dealScore(product, sale, savings, discountPct),
  };
}

export interface SelectDealsOptions {
  limit?: number;
  maxPerSource?: number;
  maxPerCategory?: number;
  maxPerBrand?: number;
  maxPerSeller?: number;
  maxPerType?: number;
}

/**
 * Dedupe, rank, cap, and interleave candidates into the final feed order.
 *
 * Pure and deterministic: no network, clock, or randomness. Ranking is
 * `dealScore`, then stated savings, then product id, so the same candidate set
 * always produces the same page.
 */
export function selectDeals(
  candidates: readonly DealCandidate[],
  options: SelectDealsOptions = {}
): DealCandidate[] {
  const limit = options.limit ?? DEFAULT_DEAL_LIMIT;
  const maxPerSource = options.maxPerSource ?? DEFAULT_MAX_PER_SOURCE;
  const maxPerCategory = options.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY;
  const maxPerBrand = options.maxPerBrand ?? DEFAULT_MAX_PER_BRAND;
  const maxPerSeller = options.maxPerSeller ?? DEFAULT_MAX_PER_SELLER;
  const maxPerType = options.maxPerType ?? DEFAULT_MAX_PER_TYPE;

  const seenIds = new Set<string>();
  const seenTitles = new Set<string>();
  const ranked: DealCandidate[] = [];

  for (const candidate of candidates) {
    const { product } = candidate;
    if (seenIds.has(product.id)) continue;
    seenIds.add(product.id);

    const key = titleKey(product.name);
    if (key) {
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
    }

    ranked.push(candidate);
  }

  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      b.savings - a.savings ||
      a.product.id.localeCompare(b.product.id)
  );

  const selected: DealCandidate[] = [];
  const perSource = new Map<string, number>();
  const perCategory = new Map<string, number>();
  const perBrand = new Map<string, number>();
  const perSeller = new Map<string, number>();
  const perType = new Map<string, number>();
  const brandOf = (candidate: DealCandidate) =>
    detectBrand(candidate.product.name, candidate.product.brand);
  const sellerOf = (candidate: DealCandidate) =>
    candidate.product.sellerDomain ?? candidate.product.sellerName;
  const typeOf = (candidate: DealCandidate) => productType(candidate.product);

  const take = (candidate: DealCandidate) => {
    selected.push(candidate);
    const source = candidate.product.source;
    perSource.set(source, (perSource.get(source) ?? 0) + 1);
    perCategory.set(candidate.category, (perCategory.get(candidate.category) ?? 0) + 1);
    const brand = brandOf(candidate);
    if (brand) perBrand.set(brand, (perBrand.get(brand) ?? 0) + 1);
    const seller = sellerOf(candidate);
    if (seller) perSeller.set(seller, (perSeller.get(seller) ?? 0) + 1);
    const type = typeOf(candidate);
    perType.set(type, (perType.get(type) ?? 0) + 1);
  };

  for (const candidate of ranked) {
    if (selected.length >= limit) break;
    const source = candidate.product.source;
    if ((perSource.get(source) ?? 0) >= sourceCap(candidate, maxPerSource)) continue;
    if ((perCategory.get(candidate.category) ?? 0) >= maxPerCategory) continue;
    const brand = brandOf(candidate);
    if (brand && (perBrand.get(brand) ?? 0) >= maxPerBrand) continue;
    const type = typeOf(candidate);
    // Unclassified items are not capped by type: an "other" bucket is not a
    // product category, and capping it would starve the page instead of
    // diversifying it.
    if (type !== 'other' && (perType.get(type) ?? 0) >= maxPerType) continue;
    const seller = sellerOf(candidate);
    if (seller && (perSeller.get(seller) ?? 0) >= maxPerSeller) continue;
    take(candidate);
  }

  // Second pass: if the strict category caps left the page short, top it up
  // with the next-best deals, still bounding any one merchant's share.
  if (selected.length < limit) {
    const chosen = new Set(selected.map((candidate) => candidate.product.id));
    for (const candidate of ranked) {
      if (selected.length >= limit) break;
      if (chosen.has(candidate.product.id)) continue;
      const source = candidate.product.source;
      if ((perSource.get(source) ?? 0) >= sourceCap(candidate, maxPerSource + FILL_EXTRA_SOURCE_SLOTS))
        continue;
      if ((perCategory.get(candidate.category) ?? 0) >= maxPerCategory) continue;
      const brand = brandOf(candidate);
      // The top-up pass relaxes the per-merchant cap and nothing else: the caps
      // below are what keep the page from collapsing into one aisle or one
      // label claiming a permanent sale.
      if (brand && (perBrand.get(brand) ?? 0) >= maxPerBrand) continue;
      const type = typeOf(candidate);
    // Unclassified items are not capped by type: an "other" bucket is not a
    // product category, and capping it would starve the page instead of
    // diversifying it.
    if (type !== 'other' && (perType.get(type) ?? 0) >= maxPerType) continue;
      const seller = sellerOf(candidate);
      if (seller && (perSeller.get(seller) ?? 0) >= maxPerSeller) continue;
      take(candidate);
      chosen.add(candidate.product.id);
    }
  }

  return interleaveBySource(selected);
}

/**
 * Round-robin the selection across merchants so the top of the page alternates
 * retailers instead of showing one merchant's run of deals.
 */
export function interleaveBySource(deals: readonly DealCandidate[]): DealCandidate[] {
  const buckets = new Map<string, DealCandidate[]>();
  for (const deal of deals) {
    const bucket = buckets.get(deal.product.source) ?? [];
    bucket.push(deal);
    buckets.set(deal.product.source, bucket);
  }

  const keys = [...buckets.keys()];
  const out: DealCandidate[] = [];
  for (let i = 0; out.length < deals.length; i++) {
    let pushed = false;
    for (const key of keys) {
      const bucket = buckets.get(key)!;
      if (i < bucket.length) {
        out.push(bucket[i]);
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  return out;
}
