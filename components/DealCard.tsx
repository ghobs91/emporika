'use client';

import Image from 'next/image';
import Link from 'next/link';
import { ArrowDown, Clock, Star, ThumbsUp, Ticket, Timer, TrendingDown, TrendingUp } from 'lucide-react';
import { UnifiedProduct } from '@/types/unified';
import MerchantLogo from '@/components/MerchantLogo';
import { relativeTime, saleComparisonPrice, saleLabel, timeLeft } from '@/lib/sale-label';
import type { DealHistory } from '@/lib/deal-snapshots';
import FeedbackButtons from '@/components/FeedbackButtons';
import BookmarkButton from '@/components/BookmarkButton';
import { tasteFacetsForUnified } from '@/lib/taste/rerank';
import {
  getRetailerInfo,
  decodeHtmlEntities,
  retailerExploreHref,
  merchantExploreHref,
} from '@/lib/retailer';

interface DealCardProps {
  product: UnifiedProduct;
  /** What we have observed ourselves; never presented as a merchant claim. */
  history?: DealHistory;
  /**
   * Sizing overrides. The default is the fixed-width carousel card; the
   * `/deals` page passes `w-full` so cards fill their grid cell.
   */
  className?: string;
  /**
   * Places this card just moved after a vote (positive = up). Shown for a few
   * seconds so the reaction is visible even when the card lands off-screen.
   */
  movement?: number;
}

/**
 * Wide, image-forward card for the "Deals for you" carousel and the `/deals` page.
 * Shows the dollar savings, retailer logo, rating + review count, and price.
 * The image and title open the product; the retailer row opens its explore page.
 */
export default function DealCard({ product, history, className, movement }: DealCardProps) {
  const { label: sourceLabel, favicon: sourceFavicon } = getRetailerInfo(product.source);
  // Target publishes no price, so `price` is optional; without one there is no
  // saving to compute.
  const wasPrice = saleComparisonPrice(product);
  const savings =
    wasPrice && typeof product.price === 'number' && wasPrice > product.price
      ? wasPrice - product.price
      : 0;
  const promotion = product.sale ? saleLabel(product.sale) : undefined;
  // Freshness comes from the source when it publishes a time; otherwise we say
  // "first seen", which is our own observation and is labelled as such.
  const posted = relativeTime(product.sale?.postedAt);
  const firstSeen = posted || !history ? undefined : relativeTime(history.firstSeenAt);
  // Only claim a low when we watched the price fall, not on first sighting.
  const newLow =
    history?.isNewLow && history.lowPrice !== undefined && history.sightings > 1
      ? `lowest yet $${history.lowPrice.toFixed(2)}`
      : undefined;
  const ends = timeLeft(product.sale?.endsAt);
  const votes = product.sale?.heat?.votes ?? 0;
  const coupon = product.sale?.couponCode;
  // A freebie's price is zero by definition; "$0.00" reads like a bug.
  const free = product.sale?.kind === 'freebie';

  const hasMerchant = product.source === 'shopify' && !!product.sellerName;
  const exploreHref = hasMerchant
    ? merchantExploreHref(product.sellerName!, product.sellerDomain)
    : retailerExploreHref(product.source);
  const retailerLabel = hasMerchant ? product.sellerName! : sourceLabel;

  return (
    <div className={`group ${className ?? 'w-60 md:w-72 shrink-0 snap-start'} bg-white dark:bg-[#242424] rounded-3xl overflow-hidden flex flex-col border border-gray-200 dark:border-gray-800 hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200`} data-flip-id={product.id} data-product-id={product.id}>
      {/* Image */}
      <Link
        href={product.productUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="relative block aspect-square bg-white dark:bg-[#1a1a1a]"
        aria-label={`${decodeHtmlEntities(product.name)}${savings > 0 ? ` — Save $${savings.toFixed(0)}` : ''}${promotion ? ` — ${promotion}` : ''}`}
      >
        {product.image && (
          <Image
            src={product.image}
            alt={product.name}
            fill
            className="object-contain p-4 group-hover:scale-105 transition-transform duration-300"
            sizes="(max-width: 768px) 240px, 288px"
            unoptimized
          />
        )}
        {savings > 0 && (
          <span className="absolute top-3 left-3 bg-red-600 text-white text-xs font-bold px-2.5 py-1 rounded-full shadow-sm">
            Save ${savings.toFixed(0)}
          </span>
        )}
        {typeof movement === 'number' && movement !== 0 && (
          <span
            className={`taste-rise absolute bottom-3 right-3 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold shadow-sm ${
              movement > 0
                ? 'bg-emerald-500/95 text-white'
                : 'bg-zinc-500/90 text-white'
            }`}
            data-taste-movement=""
          >
            {movement > 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
            {movement > 0 ? `+${movement}` : movement}
          </span>
        )}
        {promotion && (
          <span className="absolute top-3 right-3 bg-gray-900/85 text-white text-[11px] font-semibold px-2 py-0.5 rounded-full backdrop-blur-sm">
            {promotion}
          </span>
        )}
      </Link>

      {/* Content */}
      <div className="p-4 flex flex-col grow gap-1.5">
        {/* Retailer / merchant — links to their explore page */}
        <Link
          href={exploreHref}
          className="flex items-center gap-1.5 self-start max-w-full hover:underline"
          title={`Explore ${retailerLabel}`}
        >
          {hasMerchant ? (
            <MerchantLogo
              domain={product.sellerDomain}
              alt={retailerLabel}
              size={18}
              className="rounded-sm shrink-0"
            />
          ) : (
            sourceFavicon && (
              <Image
                src={sourceFavicon}
                alt={retailerLabel}
                width={18}
                height={18}
                className="rounded-sm shrink-0"
                unoptimized
              />
            )
          )}
          <span className="text-xs font-medium text-gray-600 dark:text-gray-300 truncate">
            {retailerLabel}
          </span>
        </Link>

        <Link
          href={product.productUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:underline"
        >
          <h3 className="text-sm font-medium text-gray-900 dark:text-gray-100 line-clamp-2 leading-snug">
            {decodeHtmlEntities(product.name)}
          </h3>
        </Link>

        {/* Rating */}
        {product.customerRating != null && (
          <div className="flex items-center gap-1">
            <Star className="fill-yellow-400 text-yellow-400" size={14} />
            <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">
              {product.customerRating.toFixed(1)}
            </span>
            {product.reviewCount != null && (
              <span className="text-xs text-gray-400 dark:text-gray-500">
                ({product.reviewCount.toLocaleString()})
              </span>
            )}
          </div>
        )}

        {/* Freshness · heat · closing time */}
        {(posted || firstSeen || newLow || ends || votes > 0 || coupon) && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-gray-500 dark:text-gray-400">
            {posted && (
              <span className="inline-flex items-center gap-1">
                <Clock size={11} />
                posted {posted}
              </span>
            )}
            {firstSeen && (
              <span className="inline-flex items-center gap-1">
                <Clock size={11} />
                first seen {firstSeen}
              </span>
            )}
            {newLow && (
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <ArrowDown size={11} />
                {newLow}
              </span>
            )}
            {votes > 0 && (
              <span className="inline-flex items-center gap-1">
                <ThumbsUp size={11} />
                {votes.toLocaleString()}
              </span>
            )}
            {coupon && (
              <span className="inline-flex items-center gap-1 rounded bg-blue-50 dark:bg-blue-500/10 px-1.5 py-0.5 font-medium text-blue-700 dark:text-blue-300">
                <Ticket size={11} />
                {coupon}
              </span>
            )}
            {ends && (
              <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                <Timer size={11} />
                {ends}
              </span>
            )}
          </div>
        )}

        {/* Price */}
        <div className="mt-auto pt-2 flex items-center gap-2">
          <span className="text-xl font-bold text-gray-900 dark:text-white">
            {free
              ? 'Free'
              : typeof product.price === 'number'
                ? `$${product.price.toFixed(2)}`
                : '—'}
          </span>
          {savings > 0 && wasPrice && (
            <span className="text-sm text-gray-400 dark:text-gray-500 line-through">
              ${wasPrice.toFixed(2)}
            </span>
          )}
          <BookmarkButton product={product} variant="pill" className="ml-auto" />
        </div>

        {/* Same control as every other card, so home is not a dead end for learning. */}
        <FeedbackButtons facets={tasteFacetsForUnified(product)} className="mt-1" />
      </div>
    </div>
  );
}
