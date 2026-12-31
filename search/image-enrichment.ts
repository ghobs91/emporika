// ── Thumbnail enrichment for Shopify external brands ───────────────────
//
// The Global Catalog's external-brand rows can arrive with no media at all
// (Lowe's / The Home Depot measured 6/6 blank). After ranking, only the
// results that will actually be shown are worth a page lookup, so enrichment
// runs on the ranked window rather than on every raw provider candidate. It
// is bounded by count, concurrency, per-fetch timeout and a total budget, and
// never fails the search.

import type { NormalizedOffer, RankedProduct } from './types';
import { mapWithConcurrency } from './concurrency';
import { resolvePageImage } from '@/lib/product-image';
import {
  isExternalShopifySellerId,
  isExternalShopifyVariantId,
} from '@/types/shopify';

export interface EnrichRankedImagesOptions {
  limit?: number;
  concurrency?: number;
  timeoutMs?: number;
  budgetMs?: number;
  /** Test seam; defaults to the cached OG-image fetcher. */
  resolveImage?: (url: string, options?: { timeoutMs?: number }) => Promise<string | undefined>;
}

const DEFAULT_LIMIT = 40;
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_TIMEOUT_MS = 2_000;
const DEFAULT_BUDGET_MS = 3_500;

function hasImage(offer: { imageUrls?: string[] }): boolean {
  return Boolean(offer.imageUrls?.some((url) => typeof url === 'string' && url.trim().length > 0));
}

/** True when an offer came from a brand that does not sell on Shopify. */
export function isExternalShopifyOffer(offer: NormalizedOffer): boolean {
  return (
    offer.providerId === 'shopify' &&
    (isExternalShopifyVariantId(offer.providerOfferId) ||
      isExternalShopifyVariantId(offer.comparableVariant?.id) ||
      isExternalShopifySellerId(offer.seller?.id) ||
      Boolean(
        offer.variants?.some((variant) =>
          isExternalShopifyVariantId(variant.providerVariantId)
        )
      ))
  );
}

function bestExternalSourceOffer(ranked: RankedProduct): NormalizedOffer | undefined {
  const ordered: NormalizedOffer[] = [];
  if (ranked.bestOffer?.offer) ordered.push(ranked.bestOffer.offer);
  for (const alternate of ranked.alternateOffers) ordered.push(alternate.offer);
  for (const offer of ranked.product.offers) ordered.push(offer);
  return ordered.find(
    (offer) =>
      isExternalShopifyOffer(offer) &&
      typeof offer.productUrl === 'string' &&
      offer.productUrl.trim().length > 0
  );
}

/**
 * Fill missing thumbnails on the ranked window from each external brand's
 * own product page. Mutates the matched offer and canonical product in place
 * (the wire projection shares those references), and skips any product that
 * already has an image.
 */
export async function enrichRankedProductImages(
  ranked: RankedProduct[],
  options: EnrichRankedImagesOptions = {}
): Promise<void> {
  const limit = Math.max(0, options.limit ?? DEFAULT_LIMIT);
  if (limit === 0 || ranked.length === 0) return;

  const tasks: Array<{
    product: RankedProduct['product'];
    offer: NormalizedOffer;
    url: string;
  }> = [];

  for (const result of ranked) {
    if (tasks.length >= limit) break;
    if (hasImage(result.product)) continue;
    const offer = bestExternalSourceOffer(result);
    if (!offer || !offer.productUrl) continue;
    tasks.push({
      product: result.product,
      offer,
      url: offer.productUrl.trim(),
    });
  }

  if (tasks.length === 0) return;

  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const resolveImage = options.resolveImage ?? resolvePageImage;
  const deadline = budgetMs > 0 ? Date.now() + budgetMs : Number.POSITIVE_INFINITY;

  await mapWithConcurrency(tasks, concurrency, async (task) => {
    if (Date.now() > deadline) return;
    const image = await resolveImage(task.url, { timeoutMs });
    if (!image) return;
    // Another task could have hydrated this canonical product (shared offer);
    // never overwrite an image that arrived in the meantime.
    if (hasImage(task.product)) return;
    if (!hasImage(task.offer)) {
      task.offer.imageUrls = [image, ...(task.offer.imageUrls ?? [])].filter(Boolean);
    }
    task.product.imageUrls = [image];
  });
}
