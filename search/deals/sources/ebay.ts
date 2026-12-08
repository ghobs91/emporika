import { EbayAPI, EbayApiError, ebayAPI } from '@/lib/ebay';
import { normalizeEbayProduct } from '@/types/unified';
import type { EbayDealItem } from '@/types/ebay';
import type { UnifiedProduct } from '@/types/unified';
import { rotate } from '../rotate';
import { toDealCandidate } from '../select';
import type { DealSourceResult } from '../types';

/**
 * eBay deals — the dedicated Buy Deals feed, with a documented fallback.
 *
 * Primary source: `GET /buy/deal/v1/deal_item`. Every item in that response is
 * one eBay chose to promote, and it arrives with `marketingPrice` (the seller's
 * original price and the discount eBay computed), `dealStartDate` and
 * `dealEndDate` — pure merchant-declared provenance, no inference needed.
 *
 * The endpoint requires Partner Network approval. An unapproved app gets
 * HTTP 403 (`errorId 1100`, "Insufficient permissions"), so that status is
 * handled as "fall back and say so", not as a retryable error. The fallback
 * searches Browse and keeps only items carrying eBay's `marketingPrice` block
 * (a seller discount), which is the same class of signal at lower volume. When
 * approval lands, the feed switches over with no code change.
 *
 * Known gap until approval: the Deals feed carries no condition field, so a
 * deal item's condition is left undefined rather than assumed new.
 */

const FEED_LIMIT = 50;
/** Brand queries, chosen from a live probe: category queries returned solar
 * lights, carburettors and $30 emulation handhelds, while brand queries return
 * the products a deals page is actually made of (DJI, Canon, Harman Kardon). */
const FALLBACK_QUERIES = [
  'sony',
  'dji',
  'canon',
  'nintendo',
  'anker',
  'bose',
  'jbl',
  'samsung galaxy',
  'instant pot',
  'ninja',
  'dyson',
  'shark vacuum',
] as const;
const FALLBACK_QUERIES_PER_RUN = 6;
const FALLBACK_LIMIT = 50;

export const EBAY_DEALS_PENDING_APPROVAL_WARNING =
  'eBay Buy Deals API access is not enabled for this app keyset (errorId 1100), so this page shows seller-discounted Browse listings instead. Enable “Buy API” access on the production keyset in the eBay developer portal to use the curated deals feed.';

function dealItemToProduct(item: EbayDealItem): UnifiedProduct | null {
  const id = item.itemGroupId ?? item.legacyItemId ?? item.itemId;
  const price = item.price?.value !== undefined ? Number.parseFloat(item.price.value) : NaN;
  if (!id || !Number.isFinite(price) || price <= 0) return null;

  const originalRaw =
    item.marketingPrice?.originalPrice?.value !== undefined
      ? Number.parseFloat(item.marketingPrice.originalPrice.value)
      : NaN;
  const wasPrice = Number.isFinite(originalRaw) && originalRaw > price ? originalRaw : undefined;

  const image = item.image?.imageUrl ?? item.additionalImages?.[0]?.imageUrl ?? '';

  return {
    id: `ebay-${id}`,
    name: item.title,
    price,
    originalPrice: wasPrice,
    sale: {
      kind: 'deal-feed',
      label: 'eBay deal',
      wasPrice,
      declaredBy: 'ebay',
      evidence: 'merchant-endpoint',
      endsAt: item.dealEndDate,
      // eBay publishes when the promotion started, which is exactly the
      // freshness signal the page shows as "posted Xh ago".
      postedAt: item.dealStartDate,
    },
    image,
    productUrl:
      item.dealAffiliateWebUrl ??
      item.itemAffiliateWebUrl ??
      item.dealWebUrl ??
      item.itemWebUrl ??
      `https://www.ebay.com/itm/${id}`,
    source: 'ebay',
    // The Deals feed publishes no condition; undefined is honest, 'new' is not.
    condition: undefined,
    availableOnline: true,
  };
}

/**
 * Fallback quality gates, measured 2026-11-28 against live Browse results.
 *
 * Unfiltered Browse "marketingPrice" listings are mostly dropship noise: eBay
 * sellers routinely invent the comparison price, and the fashion/home queries
 * returned adult items and $99→$49 inflations. The gates below keep the
 * fallback to new, fixed-price, well-reviewed listings with a plausible
 * discount; they are a stopgap until the Deals feed is approved.
 */
const FALLBACK_FILTER =
  'price:[25..],conditions:{NEW},buyingOptions:{FIXED_PRICE}';
/**
 * eBay's canonical "New" condition is id 1000, but the label it sends varies:
 * measured 2026-12-08 across 12 brand queries, 105 markdowns carried
 * `conditionId 1000` under both `New` (97) and `Brand New` (8). Matching the
 * string only dropped those 8 genuinely new listings.
 */
const FALLBACK_NEW_CONDITION_ID = '1000';
const FALLBACK_NEW_CONDITION_LABELS = new Set(['new', 'brand new']);
const FALLBACK_MIN_DISCOUNT = 0.1;
/** Above 60% a Browse "was" price is usually invented by the seller. */
const FALLBACK_MAX_DISCOUNT = 0.6;
const FALLBACK_MIN_SELLER_FEEDBACK_PCT = 99;
const FALLBACK_MIN_SELLER_SCORE = 100;
/** One item per seller: a single store otherwise floods the fallback. */
const FALLBACK_MAX_PER_SELLER = 1;

/** Titles that never belong in a mainstream shopping feed. */
const FALLBACK_TITLE_BLOCKLIST =
  /\b(sex|sexual|fetish|bdsm|jockstrap|lingerie|thong|dildo|vibrator|butt\s*plug|adult\s+toy)\b/i;

/** Browse listings that pass the fallback gates (see above). Exported for tests. */
export function isFallbackQuality(summary: {
  condition?: string;
  conditionId?: string;
  title?: string;
  price?: { value?: string };
  marketingPrice?: { originalPrice?: { value?: string } };
  seller?: { feedbackPercentage?: string; feedbackScore?: number };
}): boolean {
  // The `conditions:{NEW}` filter is not enforced server-side — open-box items
  // (conditionId 1500) still came back in 59 of 164 markdowns measured — so
  // condition is checked here too, against the id and both new labels.
  const isNew =
    summary.conditionId === FALLBACK_NEW_CONDITION_ID ||
    (summary.condition !== undefined &&
      FALLBACK_NEW_CONDITION_LABELS.has(summary.condition.toLowerCase()));
  if (!isNew) return false;
  if (!summary.title || FALLBACK_TITLE_BLOCKLIST.test(summary.title)) return false;

  const price = Number.parseFloat(summary.price?.value ?? '');
  const original = Number.parseFloat(summary.marketingPrice?.originalPrice?.value ?? '');
  if (!Number.isFinite(price) || !Number.isFinite(original) || original <= price) return false;

  const discount = 1 - price / original;
  if (discount < FALLBACK_MIN_DISCOUNT || discount > FALLBACK_MAX_DISCOUNT) return false;

  const feedbackPct = Number.parseFloat(summary.seller?.feedbackPercentage ?? '');
  if (!Number.isFinite(feedbackPct) || feedbackPct < FALLBACK_MIN_SELLER_FEEDBACK_PCT) return false;
  return (summary.seller?.feedbackScore ?? 0) >= FALLBACK_MIN_SELLER_SCORE;
}

/** Browse listings that carry eBay's own `marketingPrice` discount block. */
async function fetchBrowseMarkdownCandidates(now: Date) {
  const hour = Math.floor(now.getTime() / 3_600_000);
  const queries = rotate(FALLBACK_QUERIES, hour).slice(0, FALLBACK_QUERIES_PER_RUN);

  // Queries run concurrently but results are consumed in `queries` order, so
  // candidate order (and therefore every downstream deterministic tie-break)
  // stays identical to a sequential run. Measured 2026-12-08: 6 queries cost
  // 3.1s in parallel vs 5.5s sequential, against a 15s source budget.
  const responses = await Promise.all(
    queries.map((query) =>
      ebayAPI.searchProducts({
        q: query,
        limit: FALLBACK_LIMIT,
        fieldgroups: 'EXTENDED',
        filter: FALLBACK_FILTER,
      })
    )
  );

  const candidates = [];
  const seenSellers = new Map<string, number>();
  for (const response of responses) {
    for (const summary of response.itemSummaries ?? []) {
      if (!isFallbackQuality(summary)) continue;
      const seller = summary.seller?.username;
      if (seller) {
        const count = seenSellers.get(seller) ?? 0;
        if (count >= FALLBACK_MAX_PER_SELLER) continue;
        seenSellers.set(seller, count + 1);
      }
      const candidate = toDealCandidate(normalizeEbayProduct(summary));
      if (candidate) candidates.push(candidate);
    }
  }
  return candidates;
}

export async function fetchEbayDealCandidates(now = new Date()): Promise<DealSourceResult> {
  if (!process.env.EBAY_CLIENT_ID || !process.env.EBAY_CLIENT_SECRET) {
    return {
      source: 'ebay',
      candidates: [],
      error: 'eBay credentials are not configured',
    };
  }

  try {
    const feed = await ebayAPI.getDealItems({ limit: FEED_LIMIT });
    const candidates = [];
    for (const item of feed.dealItems ?? []) {
      const product = dealItemToProduct(item);
      const candidate = product ? toDealCandidate(product) : null;
      if (candidate) candidates.push(candidate);
    }

    if (candidates.length === 0) {
      // An approved app can still return an empty feed; fall back rather than
      // render an empty eBay row.
      return {
        source: 'ebay',
        candidates: await fetchBrowseMarkdownCandidates(now),
        warning: 'eBay returned no deal-feed items; showing seller-discounted listings.',
      };
    }

    return { source: 'ebay', candidates };
  } catch (error) {
    if (error instanceof EbayApiError && error.status === 403) {
      return {
        source: 'ebay',
        candidates: await fetchBrowseMarkdownCandidates(now),
        warning: EBAY_DEALS_PENDING_APPROVAL_WARNING,
      };
    }
    throw error;
  }
}

/** Exposed for diagnostics: is this eBay app not yet approved for Deals? */
export function isEbayDealsPendingApproval(error: unknown): boolean {
  return error instanceof EbayApiError && error.status === 403;
}

/** Shared client export, so a caller can probe approval state directly. */
export { EbayAPI };
