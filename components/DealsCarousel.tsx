'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, BadgePercent, ArrowRight } from 'lucide-react';
import { UnifiedProduct } from '@/types/unified';
import DealCard from './DealCard';
import { useTaste } from '@/hooks/useTaste';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import { useReorderAnimation, flipSignature } from '@/hooks/useReorderAnimation';
import { personaliseUnified } from '@/lib/taste/rerank';

/** One deal as served by /api/deals (see `DealItem` in the route). */
export interface DealItem {
  product: UnifiedProduct;
  category: string;
  savings: number;
  discountPct: number;
}

/**
 * "Deals for you" — horizontal carousel of discounted products.
 * Data comes from /api/deals, which mixes multiple retailers and categories
 * and keeps only genuine markdowns (see the route for the selection rules).
 */
export default function DealsCarousel() {
  const [deals, setDeals] = useState<UnifiedProduct[]>([]);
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

  // Votes taken here re-order this row immediately, exactly like the grids.
  const taste = useTaste();
  const visibleDeals = useMemo(
    () => personaliseUnified(deals, taste.vector).items,
    [deals, taste.vector]
  );
  const trackRef = useReorderAnimation(flipSignature(visibleDeals.map((product) => product.id)));

  const loadDeals = useCallback(async () => {
    try {
      const response = await fetch('/api/deals', { cache: 'no-store' });
      const data = await response.json();
      if (!mounted.current) return;
      setDeals(((data.deals ?? []) as DealItem[]).map((deal) => deal.product));
      setError(null);
    } catch (err) {
      console.error('Failed to fetch deals:', err);
      if (mounted.current) setError('Could not load deals');
    } finally {
      if (mounted.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDeals();
  }, [loadDeals]);

  // Pull-to-refresh re-fetches this row instead of reloading the document.
  useRegisterRefresh(loadDeals);

  if (error || (!isLoading && deals.length === 0)) return null;

  const scrollByAmount = (direction: 1 | -1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.round(el.clientWidth * 0.8), behavior: 'smooth' });
  };

  return (
    <section aria-label="Deals for you" className="mb-12">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <h2 className="text-xl md:text-2xl font-semibold text-gray-900 dark:text-white">
            Deals for you
          </h2>
          <BadgePercent size={20} className="text-red-500" />
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/deals"
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-100 dark:border-gray-700 dark:bg-[#242424] dark:text-gray-200 dark:hover:bg-[#2a2a2a]"
          >
            All deals
            <ArrowRight size={14} />
          </Link>
          {/* Scroll affordances are desktop-only; mobile swipes. */}
          <div className="hidden md:flex items-center gap-2">
            <button
              type="button"
              onClick={() => scrollByAmount(-1)}
              aria-label="Scroll deals left"
              className="p-2 rounded-full border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2a2a2a] transition-colors"
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              onClick={() => scrollByAmount(1)}
              aria-label="Scroll deals right"
              className="p-2 rounded-full border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#2a2a2a] transition-colors"
            >
              <ChevronRight size={18} />
            </button>
          </div>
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
          : visibleDeals.map((product) => <DealCard key={product.id} product={product} />)}
        {!isLoading && deals.length > 0 && visibleDeals.length === 0 && (
          <p className="py-6 text-sm text-gray-500 dark:text-gray-400">
            Everything here was hidden by your votes — manage them in “What Emporika learned”.
          </p>
        )}
      </div>
    </section>
  );
}
