'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { CATEGORY_STYLES } from './CategoryPillRail';
import PopularCard from './PopularCard';
import { useTaste } from '@/hooks/useTaste';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import { useReorderAnimation, flipSignature } from '@/hooks/useReorderAnimation';
import { personaliseUnified } from '@/lib/taste/rerank';
import {
  getPopularCategoryConfig,
  type PopularCategory,
} from '@/types/categories';
import type { PopularItem } from '@/types/popular';

interface CategoryPopularCarouselProps {
  category: PopularCategory;
  /** Cards to show in the horizontal row. Defaults to 15. */
  limit?: number;
}

function cleanCategoryName(name: string): string {
  return name.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '').trim();
}

/**
 * One horizontal "<category>" row on the home page.
 * Pulls 15 ranked items for this category from /api/category-popular, which
 * merges the retailers that sell it: Best Buy's recommendation feeds (the four
 * common shelves only), Walmart bestseller search, eBay Buy Marketing
 * bestsellers — falling back to eBay category Best Match when the Marketing
 * scope is unavailable — and Shopify's taxonomy-filtered, review-ranked
 * Global Catalog picks. "See all" opens /category/<category> with 60 items.
 */
export default function CategoryPopularCarousel({
  category,
  limit = 15,
}: CategoryPopularCarouselProps) {
  const categoryName = cleanCategoryName(getPopularCategoryConfig(category).name);
  const categoryStyle = CATEGORY_STYLES[category];
  const CategoryIcon = categoryStyle.icon;
  const [items, setItems] = useState<PopularItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    []
  );

  const taste = useTaste();
  const visibleProducts = useMemo(
    () => personaliseUnified(items.map((item) => item.product), taste.vector).items,
    [items, taste.vector]
  );
  const itemById = useMemo(
    () => new Map(items.map((item) => [item.product.id, item])),
    [items]
  );
  const visibleItems = useMemo(
    () =>
      visibleProducts
        .map((product) => itemById.get(product.id))
        .filter((item): item is PopularItem => Boolean(item)),
    [visibleProducts, itemById]
  );
  const trackRef = useReorderAnimation(
    flipSignature(visibleItems.map((item) => item.product.id))
  );

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ category, limit: String(limit) });
      const response = await fetch(`/api/category-popular?${query.toString()}`, {
        cache: 'no-store',
      });
      const data = await response.json();
      if (!mounted.current) return;
      setItems((data.items ?? []) as PopularItem[]);
      setError(data.error ?? null);
    } catch (err) {
      console.error(`Failed to load popular ${category} items:`, err);
      if (mounted.current) {
        setItems([]);
        setError('Could not load popular items');
      }
    } finally {
      if (mounted.current) setIsLoading(false);
    }
  }, [category, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  useRegisterRefresh(load);

  if (error || (!isLoading && items.length === 0)) return null;

  const scrollByAmount = (direction: 1 | -1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.round(el.clientWidth * 0.8), behavior: 'smooth' });
  };

  return (
    <section aria-label={categoryName} className="mb-12">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <span
            className={`flex h-8 w-8 items-center justify-center rounded-full ${categoryStyle.className}`}
            aria-hidden="true"
          >
            <CategoryIcon size={16} strokeWidth={2} />
          </span>
          <h2 className="text-xl md:text-2xl font-semibold text-gray-900 dark:text-white">
            {categoryName}
          </h2>
        </div>

        <div className="hidden md:flex items-center gap-2">
          <Link
            href={`/category/${category}`}
            className="inline-flex items-center gap-1 text-sm font-medium text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors mr-1"
          >
            See all {categoryName}
            <ArrowRight size={14} />
          </Link>
          <button
            type="button"
            onClick={() => scrollByAmount(-1)}
            aria-label={`Scroll popular ${categoryName} left`}
            className="p-2 rounded-full border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2a2a2a] transition-colors"
          >
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            onClick={() => scrollByAmount(1)}
            aria-label={`Scroll popular ${categoryName} right`}
            className="p-2 rounded-full border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2a2a2a] transition-colors"
          >
            <ChevronRight size={18} />
          </button>
        </div>
      </div>

      <div
        ref={(node) => {
          scrollRef.current = node;
          trackRef.current = node;
        }}
        className="flex gap-4 overflow-x-auto scrollbar-hide snap-x snap-mandatory pb-2 -mx-4 px-4 md:mx-0 md:px-0"
        data-category-popular={category}
      >
        {isLoading
          ? [...Array(4)].map((_, i) => (
              <div
                key={i}
                className="w-60 md:w-72 shrink-0 snap-start bg-white dark:bg-[#242424] border border-gray-200 dark:border-gray-800 rounded-3xl h-96 animate-pulse"
              />
            ))
          : visibleItems.map((item, index) => (
              <PopularCard key={item.product.id} item={item} position={index + 1} />
            ))}
        {!isLoading && items.length > 0 && visibleItems.length === 0 && (
          <p className="py-6 text-sm text-gray-500 dark:text-gray-400">
            Everything here was hidden by your votes — manage them in “What Emporika learned”.
          </p>
        )}
      </div>
    </section>
  );
}
