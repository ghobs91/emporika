'use client';

import Image from 'next/image';
import Link from 'next/link';
import { Star } from 'lucide-react';
import { getRetailerInfo, decodeHtmlEntities } from '@/lib/retailer';
import FeedbackButtons from '@/components/FeedbackButtons';
import { tasteFacetsForUnified } from '@/lib/taste/rerank';
import type { PopularItem } from '@/types/popular';

interface PopularCardProps {
  item: PopularItem;
  /**
   * Position in the row *as rendered*. The source's own rank is kept in
   * `item.rank` for provenance, but the badge must not skip numbers once a
   * vote has removed a card.
   */
  position?: number;
  /** Sizing overrides; defaults to the fixed-width carousel card. */
  className?: string;
}

/**
 * Rank-forward card for the "Popular" carousel. The only badge is the
 * position the retailer itself assigned the item — no savings badge, because
 * popularity is not a discount claim.
 */
export default function PopularCard({ item, position, className }: PopularCardProps) {
  const { product } = item;
  const rank = position ?? item.rank;
  const { label: sourceLabel, favicon: sourceFavicon } = getRetailerInfo(product.source);

  return (
    <div
      className={`group ${className ?? 'w-60 md:w-72 shrink-0 snap-start'} bg-white dark:bg-[#242424] rounded-3xl overflow-hidden flex flex-col border border-gray-200 dark:border-gray-800 hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200`}
      data-flip-id={product.id}
      data-product-id={product.id}
    >
      <Link
        href={product.productUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="relative block aspect-square bg-white dark:bg-[#1a1a1a]"
        aria-label={`#${rank}: ${decodeHtmlEntities(product.name)}`}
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
        <span className="absolute top-3 left-3 bg-gray-900/90 dark:bg-white/90 text-white dark:text-gray-900 text-xs font-bold px-2.5 py-1 rounded-full shadow-sm">
          #{rank}
        </span>
      </Link>

      <div className="p-4 flex flex-col grow gap-1.5">
        <div className="flex items-center gap-1.5 max-w-full">
          {sourceFavicon && (
            <Image
              src={sourceFavicon}
              alt={sourceLabel}
              width={18}
              height={18}
              className="rounded-sm shrink-0"
              unoptimized
            />
          )}
          <span className="text-xs font-medium text-gray-600 dark:text-gray-300 truncate">
            {sourceLabel}
          </span>
        </div>

        <Link href={product.productUrl} target="_blank" rel="noopener noreferrer" className="hover:underline">
          <h3 className="text-sm font-medium text-gray-900 dark:text-gray-100 line-clamp-2 leading-snug">
            {decodeHtmlEntities(product.name)}
          </h3>
        </Link>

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

        <div className="mt-auto pt-2 flex items-baseline gap-2">
          <span className="text-xl font-bold text-gray-900 dark:text-white">
            {typeof product.price === 'number' ? `$${product.price.toFixed(2)}` : '—'}
          </span>
          {typeof product.originalPrice === 'number' &&
            typeof product.price === 'number' &&
            product.originalPrice > product.price && (
              <span className="text-sm text-gray-400 dark:text-gray-500 line-through">
                ${product.originalPrice.toFixed(2)}
              </span>
            )}
        </div>

        {/* Same control as every other card, so home is not a dead end for learning. */}
        <FeedbackButtons facets={tasteFacetsForUnified(product)} className="mt-1" />
      </div>
    </div>
  );
}
