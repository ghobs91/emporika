'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Flame } from 'lucide-react';
import type { PopularItem } from '@/types/popular';
import PopularCard from './PopularCard';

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

  useEffect(() => {
    let cancelled = false;

    const loadPopular = async () => {
      try {
        const response = await fetch('/api/popular');
        const data = await response.json();
        if (cancelled) return;
        setItems((data.items ?? []) as PopularItem[]);
      } catch (err) {
        console.error('Failed to fetch popular items:', err);
        if (!cancelled) setError('Could not load popular items');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    loadPopular();
    return () => {
      cancelled = true;
    };
  }, []);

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
        ref={scrollRef}
        className="flex gap-4 overflow-x-auto scrollbar-hide snap-x snap-mandatory pb-2 -mx-4 px-4 md:mx-0 md:px-0"
      >
        {isLoading
          ? [...Array(4)].map((_, i) => (
              <div
                key={i}
                className="w-60 md:w-72 shrink-0 snap-start bg-white dark:bg-[#242424] border border-gray-200 dark:border-gray-800 rounded-3xl h-96 animate-pulse"
              />
            ))
          : items.map((item) => <PopularCard key={item.product.id} item={item} />)}
      </div>
    </section>
  );
}
