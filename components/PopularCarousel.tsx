'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Flame } from 'lucide-react';
import type { PopularItem } from '@/types/popular';
import PopularCard from './PopularCard';
import { useTaste } from '@/hooks/useTaste';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import { useReorderAnimation, flipSignature } from '@/hooks/useReorderAnimation';
import { personaliseUnified } from '@/lib/taste/rerank';

/**
 * "Popular" — horizontal carousel of what retailers currently rank as
 * trending. Data comes from /api/popular, which asks each configured
 * popularity source in priority order and keeps the retailer's own ordering
 * (see search/popular.ts). Renders nothing when no source yields items.
 */
export default function PopularCarousel() {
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

  const loadPopular = useCallback(async () => {
    try {
      const response = await fetch('/api/popular', { cache: 'no-store' });
      const data = await response.json();
      if (!mounted.current) return;
      setItems((data.items ?? []) as PopularItem[]);
      setError(null);
    } catch (err) {
      console.error('Failed to fetch popular items:', err);
      if (mounted.current) setError('Could not load popular items');
    } finally {
      if (mounted.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPopular();
  }, [loadPopular]);

  // Pull-to-refresh re-fetches this row instead of reloading the document.
  useRegisterRefresh(loadPopular);

  // Votes taken here re-order this row immediately, exactly like the grids.
  const taste = useTaste();
  const visibleItems = useMemo(() => {
    const byId = new Map(items.map((item) => [item.product.id, item]));
    return personaliseUnified(
      items.map((item) => item.product),
      taste.vector
    ).items.flatMap((product) => {
      const item = byId.get(product.id);
      return item ? [item] : [];
    });
  }, [items, taste.vector]);
  const trackRef = useReorderAnimation(
    flipSignature(visibleItems.map((item) => item.product.id))
  );

  // Stay out of the way when there is nothing real to show.
  if (error || (!isLoading && items.length === 0)) return null;

  const scrollByAmount = (direction: 1 | -1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.round(el.clientWidth * 0.8), behavior: 'smooth' });
  };

  return (
    <section aria-label="Popular" className="mb-12">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <h2 className="text-xl md:text-2xl font-semibold text-gray-900 dark:text-white">
            Popular
          </h2>
          <Flame size={20} className="text-orange-500" />
        </div>

        <div className="hidden md:flex items-center gap-2">
          <button
            type="button"
            onClick={() => scrollByAmount(-1)}
            aria-label="Scroll popular items left"
            className="p-2 rounded-full border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2a2a2a] transition-colors"
          >
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            onClick={() => scrollByAmount(1)}
            aria-label="Scroll popular items right"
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
