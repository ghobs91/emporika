// ── Slickdeals deal source ─────────────────────────────────────────────
//
// The one source on /deals that is not a retailer. Slickdeals posts are deal
// *editorial*: a human (or the community) found a price and vouched for it, and
// the post's score is the evidence of demand we otherwise get from review
// counts. That is why these items are allowed through the quality bar with no
// review history — see `passesQualityBar` in ../select.ts.
//
// What we publish from a post: the product name, the advertised price, the
// thumbnail, and the merchant name when the post states it. Everything else —
// the write-up, the discussion, the votes — stays on Slickdeals, which is where
// the link goes. That keeps the credit and the traffic with them, which is what
// their syndication model expects.
//
// Delivery is the public RSS feed (`lib/slickdeals.ts`), not the commercial
// API, so this is a stopgap: it can change or disappear without notice, and it
// carries no licence beyond the feed itself.

import type { UnifiedProduct } from '@/types/unified';
import { fetchSlickdealsFeed, isFreebie, type SlickdealsPost } from '@/lib/slickdeals';
import { categorizeProduct } from '@/lib/categorize-product';
import type { DealCandidate, DealSourceResult } from '../types';
import { toDealCandidate } from '../select';

/** Low-water mark for a frontpage post; the median post scores far higher. */
export const MIN_SLICKDEALS_VOTES = 25;
/** Below this a "deal" is not worth a card. */
export const MIN_SLICKDEALS_PRICE = 10;
/** A name shorter than this is a fragment ("$5 off"), not a product. */
const MIN_NAME_LENGTH = 8;

/** RSS dates are RFC 822; the rest of the app speaks ISO 8601. */
function toIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/** One post → one product. See the module header for what stays on Slickdeals. */
export function slickdealsPostToProduct(post: SlickdealsPost): UnifiedProduct | null {
  // Freebies are the one case where the price gate does not apply: a post that
  // says the product is free is a real deal, and `$0` is its actual price.
  const freebie = !post.price && isFreebie(post.name);
  if (!freebie && (!post.price || post.price < MIN_SLICKDEALS_PRICE)) return null;
  if (post.name.length < MIN_NAME_LENGTH) return null;
  if ((post.votes ?? 0) < MIN_SLICKDEALS_VOTES) return null;

  return {
    id: `slickdeals-${post.id}`,
    name: post.name,
    price: freebie ? 0 : post.price,
    originalPrice: post.wasPrice,
    image: post.image ?? '',
    // The thread, not the merchant: attribution and traffic stay with the
    // source that vetted the deal.
    productUrl: post.threadUrl,
    source: 'slickdeals',
    sellerName: post.merchant,
    freeShipping: post.freeShipping,
    availableOnline: true,
    sale: {
      kind: freebie ? 'freebie' : 'deal-feed',
      label: freebie ? 'Free' : 'Hot deal',
      wasPrice: post.wasPrice,
      declaredBy: 'slickdeals',
      evidence: 'syndication-feed',
      // The post's own publication date is the only honest "posted" timestamp
      // this feed has; the vote count is the community's heat signal.
      postedAt: toIso(post.postedAt),
      heat: post.votes !== undefined ? { votes: post.votes } : undefined,
      couponCode: post.couponCode,
    },
  };
}

export async function fetchSlickdealsDealCandidates(): Promise<DealSourceResult> {
  const posts = await fetchSlickdealsFeed('frontpage');
  const candidates: DealCandidate[] = [];
  const seen = new Set<string>();

  for (const post of posts) {
    const product = slickdealsPostToProduct(post);
    if (!product || seen.has(product.id)) continue;
    seen.add(product.id);

    const candidate = toDealCandidate(product, categorizeProduct(product));
    if (candidate) candidates.push(candidate);
  }

  return { source: 'slickdeals', candidates };
}
