'use client';

import Link from 'next/link';
import { UnifiedProduct } from '@/types/unified';
import type { RankedProduct } from '@/search/types';
import { Star, ExternalLink, Sparkles, TrendingUp, TrendingDown } from 'lucide-react';
import Image from 'next/image';
import MerchantLogo from '@/components/MerchantLogo';
import FeedbackButtons from '@/components/FeedbackButtons';
import BookmarkButton from '@/components/BookmarkButton';
import { useMemo } from 'react';
import { useTaste } from '@/hooks/useTaste';
import { tasteFacetsForUnified } from '@/lib/taste/rerank';
import { REASON_THRESHOLD, type TasteFacets } from '@/lib/taste/ledger';
import { getRetailerInfo, decodeHtmlEntities, retailerExploreHref, merchantExploreHref } from '@/lib/retailer';

interface ProductCardProps {
  product: UnifiedProduct;
  /** 1-based rank, shown as a subtle label when the result is from ranked search. */
  rank?: number;
  /** Full ranked contract (best offer, alternates) when available. */
  ranked?: RankedProduct;
  onClick?: () => void;
  /**
   * Gift Genie surfaces bring their own per-recipient verdict row; a shopper
   * taste vote there would train the wrong profile, so it is suppressed.
   */
  hideFeedback?: boolean;
  /**
   * Position change caused by the latest vote (`+3` = climbed three places),
   * used for the short-lived "moved up" marker. Only the search grid passes it.
   */
  movement?: number;
}

const STAR_SLOTS = [1, 2, 3, 4, 5];

/**
 * Five star glyphs filled to the rounded rating, plus the review count.
 * The numeric rating stays in the accessible label so screen readers get
 * the exact value while the card stays visually quiet.
 */
function RatingRow({ rating, count }: { rating?: number; count?: number }) {
  if (rating == null) return null;
  const filled = Math.round(rating);
  return (
    <div
      className="flex items-center gap-1"
      aria-label={`Rated ${rating.toFixed(1)} out of 5${
        count ? ` from ${count.toLocaleString()} reviews` : ''
      }`}
    >
      <span className="flex items-center gap-[1px]" aria-hidden="true">
        {STAR_SLOTS.map((slot) => (
          <Star
            key={slot}
            size={11}
            strokeWidth={0}
            className={slot <= filled ? 'fill-amber-400' : 'fill-gray-200 dark:fill-gray-600'}
          />
        ))}
      </span>
      {count != null && count > 0 && (
        <span className="text-[11px] text-gray-400 dark:text-gray-500" aria-hidden="true">
          ({count.toLocaleString()})
        </span>
      )}
    </div>
  );
}

export default function ProductCard({ product, rank, ranked, onClick, hideFeedback = false, movement }: ProductCardProps) {
  const formatPrice = (price: number | null | undefined) =>
    typeof price === 'number' && Number.isFinite(price) ? `$${price.toFixed(2)}` : '—';

  // One facet derivation per card, shared by the thumbs and the "why" chip so
  // the reason shown is exactly the term that moved this product.
  const facets: TasteFacets = useMemo(() => tasteFacetsForUnified(product), [product]);
  const { affinityFor, isVoted } = useTaste();
  const currentVote = hideFeedback ? 0 : isVoted(product.id);
  const affinity = useMemo(
    () => (hideFeedback ? { contribution: 0, reasons: [] as string[] } : affinityFor(facets)),
    [affinityFor, facets, hideFeedback]
  );
  // The chip is for the card the shopper's vote actually moved, not for every
  // card the same signal happens to touch — a page of identical "more
  // headphones" labels is noise, not explanation. The row-level line (see
  // EmporikaApp/TrendingFeed) states the general reason once.
  const reason =
    !hideFeedback && Math.abs(affinity.contribution) >= REASON_THRESHOLD
      ? affinity.reasons[0]
      : undefined;
  const showReason = Boolean(reason) && currentVote !== 0;

  const discount = product.originalPrice && typeof product.price === 'number' && product.originalPrice > product.price
    ? Math.round(((product.originalPrice - product.price) / product.originalPrice) * 100)
    : 0;

  const { label: sourceLabel, favicon: sourceFavicon } = getRetailerInfo(product.source);

  // Shopify is a fulfillment platform, not the merchant — surface the actual
  // storefront as the primary label and keep Shopify as a secondary badge.
  const hasMerchant = product.source === 'shopify' && !!product.sellerName;

  // For Shopify, prefer merchant name from title; clean up display title
  const displayTitle = product.source === 'shopify' && product.name.includes(' — ')
    ? product.name.split(' — ')[0]
    : product.name;

  // ── Cross-retailer price context ──────────────────────────────────────
  const offers = ranked
    ? [ranked.bestOffer, ...ranked.alternateOffers].filter(
        (offer): offer is NonNullable<typeof offer> => Boolean(offer)
      )
    : [];
  const storeCount = new Set(offers.map((offer) => offer.offer.providerId)).size;
  const priceValues = offers
    .map((offer) => offer.offer.price?.amount)
    .filter((amount): amount is number => amount !== undefined);
  const minPrice = priceValues.length > 0 ? Math.min(...priceValues) : undefined;
  const multipleStores = storeCount > 1;
  // A product with no published price (Target's catalog has none) should still
  // be actionable: link out to the retailer rather than showing a bare dash.
  const canLinkOut = /^https?:\/\//i.test(product.productUrl ?? '');

  const handleExternalLinkClick = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  // Classically-ranked results carry the retailer's flags (`twoDay`, `speed`,
  // free shipping) rather than a prose label. Render the same evidence the
  // ranker scored so the card never silently drops a shipping signal.
  const shippingLabel =
    product.shipping?.label ??
    (product.shipping?.twoDay
      ? '2-day shipping'
      : product.shipping?.twoThreeDay
        ? '2-3 day shipping'
        : product.shipping?.speed);
  const shippingFree =
    product.freeShipping ||
    product.shipping?.freeShipping ||
    product.shippingCost === 0;

  return (
    <div
      className="group flex min-w-0 cursor-pointer flex-col rounded-2xl border border-gray-200 bg-white p-2 transition-colors hover:border-gray-300 dark:border-gray-800 dark:bg-[#242424] dark:hover:border-gray-700"
      onClick={onClick}
      data-flip-id={product.id}
      data-product-id={product.id}
    >
      {/* Image plate — square, neutral ground, generous padding */}
      <div className="relative aspect-square overflow-hidden rounded-2xl bg-gray-100 dark:bg-[#333333]">
        {product.image && (
          <Image
            src={product.image}
            alt={product.name}
            fill
            className="object-contain p-5 transition-transform duration-300 group-hover:scale-[1.04]"
            sizes="(max-width: 768px) 50vw, (max-width: 1200px) 33vw, 25vw"
            quality={85}
            unoptimized
          />
        )}

        {/* Discount / savings badge, top-left */}
        {discount > 0 && (
          <div className="absolute left-2.5 top-2.5 rounded-lg bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white">
            {discount}% off
          </div>
        )}

        {/* Just-moved marker: the visible answer to "did my vote do anything?" */}
        {typeof movement === 'number' && movement !== 0 && (
          <div
            className={`taste-rise absolute bottom-2.5 right-2.5 inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm ${
              movement > 0 ? 'bg-emerald-600' : 'bg-zinc-500'
            }`}
            aria-label={
              movement > 0
                ? `Moved up ${movement} ${movement === 1 ? 'spot' : 'spots'}`
                : `Moved down ${Math.abs(movement)} ${Math.abs(movement) === 1 ? 'spot' : 'spots'}`
            }
          >
            {movement > 0 ? <TrendingUp size={10} strokeWidth={3} /> : <TrendingDown size={10} strokeWidth={3} />}
            {movement > 0 ? `+${movement}` : movement}
          </div>
        )}

        {/* Rank is positional, so it stays small and secondary */}
        {rank !== undefined && (
          <div
            className="absolute bottom-2.5 left-2.5 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-gray-600 dark:bg-black/70 dark:text-gray-200"
            aria-label={`Rank ${rank}`}
          >
            #{rank}
          </div>
        )}

        {/* External link — revealed on hover/focus to keep the plate clean */}
        <a
          href={product.productUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={handleExternalLinkClick}
          className="absolute right-2.5 top-2.5 rounded-full bg-white/90 p-1.5 text-gray-600 opacity-0 shadow-sm transition-opacity hover:bg-white focus-visible:opacity-100 group-hover:opacity-100 dark:bg-black/70 dark:text-gray-200 dark:hover:bg-black/90"
          aria-label={`Open ${displayTitle} at ${sourceLabel}`}
        >
          <ExternalLink size={13} />
        </a>
      </div>

      {/* Caption — merchant, title, rating, price, then the vote bar. */}
      <div className="flex min-w-0 grow flex-col gap-1 px-0.5 pt-2.5">
        {/* Provenance block: the merchant on its own line (it is the thing the
            shopper reads), the selling rail beneath it. Keeping the rail out of
            the merchant's line stops a two-word storefront from being truncated
            to "shoeca…" just to make room for a badge. */}
        <div className="flex min-w-0 flex-col gap-0.5 text-[11px] text-gray-500 dark:text-gray-400">
          <div className="flex min-w-0 items-center gap-1">
            {hasMerchant ? (
              <Link
                href={merchantExploreHref(product.sellerName!, product.sellerDomain)}
                onClick={handleExternalLinkClick}
                className="flex min-w-0 items-center gap-1 hover:underline"
                title={`Explore ${product.sellerName}`}
              >
                <MerchantLogo
                  domain={product.sellerDomain}
                  alt={product.sellerName!}
                  size={13}
                  className="rounded-sm shrink-0"
                />
                <span className="truncate">{product.sellerName}</span>
              </Link>
            ) : (
              <Link
                href={retailerExploreHref(product.source)}
                onClick={handleExternalLinkClick}
                className="flex min-w-0 items-center gap-1 hover:underline"
                title={`Explore ${sourceLabel}`}
              >
                {sourceFavicon && (
                  <Image
                    src={sourceFavicon}
                    alt=""
                    width={13}
                    height={13}
                    className="rounded-sm shrink-0"
                    unoptimized
                  />
                )}
                <span className="truncate">{sourceLabel}</span>
              </Link>
            )}
            {multipleStores && (
              <span className="shrink-0 text-gray-400 dark:text-gray-500">
                · {storeCount} stores
              </span>
            )}

          </div>

          {/* Shopify is the rail, not the shop: a merchant on it is checkoutable
              in-app, while an external brand is not and must be told apart
              before the shopper opens anything. */}
          {hasMerchant && (
            <span
              data-merchant-source={product.shopifySource ?? 'shopify'}
              title={
                product.shopifySource === 'external'
                  ? `${product.sellerName} does not sell through Shopify checkout — the purchase finishes on their site`
                  : `Sold and fulfilled through Shopify`
              }
              className={`inline-flex items-center gap-1 self-start text-[9.5px] font-semibold uppercase tracking-wide ${
                product.shopifySource === 'external'
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-gray-400 dark:text-gray-500'
              }`}
            >
              <Image
                src="/shopify-logo.svg"
                alt=""
                width={10}
                height={10}
                className="rounded-sm"
                unoptimized
              />
              {product.shopifySource === 'external' ? 'External' : 'Shopify'}
              {product.shopifySource === 'external' && (
                <ExternalLink size={9} strokeWidth={2.6} aria-hidden />
              )}
            </span>
          )}
        </div>

        <div className="flex min-w-0 items-start gap-1">
          <h3 className="min-w-0 flex-1 text-[13px] leading-snug text-gray-900 dark:text-gray-50">
            {/* The title is the keyboard entry point into the detail view. */}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onClick?.();
              }}
              className="line-clamp-2 w-full text-left [overflow-wrap:anywhere] hover:underline focus-visible:underline"
            >
              {decodeHtmlEntities(displayTitle)}
            </button>
          </h3>
          <BookmarkButton product={product} className="-my-1 -mr-0.5" />
        </div>

        <RatingRow rating={product.customerRating} count={product.reviewCount} />

        <div className="mt-0.5 flex items-baseline gap-2">
          {typeof product.price === 'number' ? (
            <>
              <span className="text-[15px] font-semibold text-gray-900 dark:text-white">
                {multipleStores && minPrice !== undefined && minPrice < product.price
                  ? `from ${formatPrice(minPrice)}`
                  : formatPrice(product.price)}
              </span>
              {discount > 0 && product.originalPrice && (
                <span className="text-[12px] text-gray-400 line-through dark:text-gray-500">
                  {formatPrice(product.originalPrice)}
                </span>
              )}
            </>
          ) : canLinkOut ? (
            // Not a fake $0.00 and not a meaningless dash: send them to the shelf.
            <a
              href={product.productUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleExternalLinkClick}
              className="text-[13px] font-medium text-blue-600 underline-offset-2 hover:underline dark:text-blue-400"
            >
              Check price at {sourceLabel}
            </a>
          ) : (
            <span className="text-[13px] text-gray-400 dark:text-gray-500">
              Price unavailable
            </span>
          )}
        </div>

        {/* Merchant-stated shipping speed / cost, when the result carries one.
            The ranker already scores this; showing it lets a shopper see why a
            two-day listing leads a slow one before opening the modal. */}
        {(shippingLabel || shippingFree || product.shippingCost !== undefined) && (
          <div
            className="flex flex-wrap items-center gap-1 text-[11px]"
            data-shipping-speed=""
          >
            {shippingLabel && (
              <span className="text-blue-600 dark:text-blue-400">
                {shippingLabel}
              </span>
            )}
            {shippingFree &&
              !shippingLabel?.toLowerCase().includes('free shipping') && (
                <span className="text-green-600 dark:text-green-400">Free shipping</span>
              )}
            {!shippingFree &&
              product.shippingCost !== undefined &&
              product.shippingCost > 0 && (
                <span className="text-gray-500 dark:text-gray-400">
                  +${product.shippingCost.toFixed(2)} shipping
                </span>
              )}
          </div>
        )}

        {/* Why this ranked here. Only rendered when a learned term crosses the
            threshold AND this specific card earned it, so quiet cards stay
            quiet. */}
        {showReason && reason && (
          <div
            data-taste-reason=""
            className="inline-flex min-w-0 items-center gap-1 self-start rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
          >
            <Sparkles size={10} strokeWidth={2.4} className="shrink-0" />
            <span className="truncate">{reason}</span>
          </div>
        )}

        {/* The learning control itself: two equal pills spanning the card foot,
            pushed to the bottom so cards of unequal title length still line up. */}
        {/* A hairline separates what the product is from what the shopper can do
            about it: provenance/title/price above, the vote controls below. */}
        {!hideFeedback && (
          <FeedbackButtons facets={facets} className="mt-auto border-t border-gray-100 pt-2 dark:border-[#333]" />
        )}
      </div>
    </div>
  );
}
