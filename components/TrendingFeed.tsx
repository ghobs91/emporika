'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { UnifiedProduct } from '@/types/unified';
import { ChevronRight, Sparkles } from 'lucide-react';
import ProductCard from './ProductCard';
import ProductModal from './ProductModal';
import { getAllCategories, ProductCategory } from '@/types/categories';
import { useTaste, useRecentVote, useVoteBaseline } from '@/hooks/useTaste';
import { personaliseUnified } from '@/lib/taste/rerank';
import { useReorderAnimation } from '@/hooks/useReorderAnimation';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import PersonalisationBanner from '@/components/PersonalisationBanner';
import TastePanel from '@/components/TastePanel';
import {
  getSessionId,
  installEventFlush,
  trackImpressions,
  trackProductClick,
} from '@/lib/events/client';
import { recentSeedIds } from '@/lib/events/recent';

interface CategoryProducts {
  category: ProductCategory;
  name: string;
  description: string;
  items: UnifiedProduct[];
  isLoading: boolean;
  error: string | null;
  /** Bandit arm that led this row; needed to attribute clicks to it. */
  armId?: string;
}

interface RowMeta {
  armId?: string;
  lead?: string;
  distinctTypesInRow?: number;
  maxOfOneTypeInHead?: number;
}

const TRENDING_CARDS_PER_ROW = 12;

/**
 * One shelf's grid. Extracted so each row can own a FLIP pass: the rows are
 * composed independently, so a vote that only reshuffles one of them must not
 * animate the others.
 */
function TrendingRow({
  items,
  movementById,
  signature,
  onSelect,
}: {
  items: UnifiedProduct[];
  movementById: Map<string, number>;
  signature: string;
  onSelect: (product: UnifiedProduct) => void;
}) {
  const gridRef = useReorderAnimation(signature);
  return (
    <div
      ref={gridRef}
      className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-4"
    >
      {items.map((product) => (
        <ProductCard
          key={product.id}
          product={product}
          movement={movementById.get(product.id)}
          onClick={() => onSelect(product)}
        />
      ))}
    </div>
  );
}

export default function TrendingFeed() {
  // The catalogue taxonomy is static; memoising it keeps `loadTrending` stable,
  // which in turn keeps the refresh registration from churning every render.
  const categories = useMemo(() => getAllCategories().filter(cat => cat.id !== 'all'), []);
  const [selectedProduct, setSelectedProduct] = useState<UnifiedProduct | null>(null);
  const [tasteOpen, setTasteOpen] = useState(false);
  const taste = useTaste();
  const recentVote = useRecentVote();
  const [categoryData, setCategoryData] = useState<CategoryProducts[]>(() =>
    categories.map(cat => ({
      category: cat.id,
      name: cat.name,
      description: cat.description,
      items: [],
      isLoading: true,
      error: null,
    }))
  );

  const fetchTrendingProducts = useCallback(async () => {
    try {
      // Personalisation inputs: the session id seeds the bandit's arm choice
      // and `seeds` (recently engaged products, most recent first) drives the
      // co-visitation row. Both are best-effort — the route serves the
      // cold-start rows when either is missing.
      const sessionId = getSessionId();
      const seeds = recentSeedIds(8);
      const query = new URLSearchParams({ sessionId });
      if (seeds.length > 0) query.set('seeds', seeds.join(','));

      const response = await fetch(`/api/trending?${query.toString()}`, { cache: 'no-store' });
      const data = await response.json();

      const rows: Record<string, RowMeta> = data.rows ?? {};

      if (data.categorizedProducts) {
        const updatedCategories = categories.map(cat => ({
          category: cat.id,
          name: cat.name,
          description: cat.description,
          items: data.categorizedProducts[cat.id] || [],
          isLoading: false,
          error: data.error || null,
          ...(rows[cat.id]?.armId ? { armId: rows[cat.id].armId as string } : {}),
        }));

        setCategoryData(updatedCategories);
      } else {
        const errorCategories = categories.map(cat => ({
          category: cat.id,
          name: cat.name,
          description: cat.description,
          items: [],
          isLoading: false,
          error: data.error || 'Failed to load items',
        }));

        setCategoryData(errorCategories);
      }
    } catch (err) {
      console.error('Failed to fetch trending products:', err);
      const errorCategories = categories.map(cat => ({
        category: cat.id,
        name: cat.name,
        description: cat.description,
        items: [],
        isLoading: false,
        error: 'Failed to load items',
      }));

      setCategoryData(errorCategories);
    }
  }, [categories]);

  useEffect(() => {
    // One microtask later: the loader's first act after fetching is a state
    // update, and scheduling it as a callback keeps this effect free of the
    // synchronous setState that `react-hooks/set-state-in-effect` rejects.
    void Promise.resolve().then(fetchTrendingProducts);
    // Flush queued events when the tab is hidden or navigated away from.
    installEventFlush();
  }, [fetchTrendingProducts]);

  // Pull-to-refresh rebuilds the shelves (and their bandit draws) in place.
  useRegisterRefresh(fetchTrendingProducts);

  // Log what each row actually painted — once per (row, product) per page —
  // after data arrives. Impressions are what the bandit measures its rows
  // against; without them a click has no denominator.
  useEffect(() => {
    for (const catData of categoryData) {
      if (catData.isLoading || catData.items.length === 0) continue;
      trackImpressions({
        surface: 'home',
        rowId: `home:${catData.category}`,
        ...(catData.armId ? { armId: catData.armId } : {}),
        products: catData.items.slice(0, TRENDING_CARDS_PER_ROW),
      });
    }
  }, [categoryData]);

  // Taste reorders each row against what the shopper has voted on. Applied
  // after the bandit/co-visitation composition, so a vote is visible without
  // waiting for the hourly snapshot rebuild. Each row keeps its own "before"
  // order: a card's movement is only true inside the row that showed it.
  const baseline = useVoteBaseline();
  const rowsBefore = baseline.before;
  const personalisedRows = useMemo(
    () =>
      categoryData.map((catData) => {
        const previousOrder = rowsBefore?.[`row:${catData.category}`];
        const outcome = personaliseUnified(
          catData.items,
          taste.vector,
          previousOrder ? { previousOrder } : {}
        );
        return {
          ...catData,
          items: outcome.items.slice(0, TRENDING_CARDS_PER_ROW),
          // The row's whole order, before the display slice: positions below
          // the fold are still positions, and the baseline must be comparable.
          order: outcome.items.map((item) => item.id),
          movements: outcome.movements,
          hidden: outcome.hidden.length,
          suppressions: outcome.suppressions,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        };
      }),
    [categoryData, taste.vector, rowsBefore]
  );

  baseline.record(
    Object.fromEntries(
      personalisedRows.map((row) => [`row:${row.category}`, row.order])
    )
  );

  const movementById = useMemo(() => {
    const map = new Map<string, number>();
    if (!recentVote) return map;
    for (const row of personalisedRows) {
      for (const movement of row.movements) map.set(movement.id, movement.from - movement.to);
    }
    return map;
  }, [personalisedRows, recentVote]);

  // The first row that a vote actually moved explains itself at the top of the
  // page: on the home shelf a card can move three rows down, and without this
  // the shopper just sees their favourite disappear. The row holding the voted
  // card wins over the row with the biggest displacement, so the banner names
  // the product the shopper actually clicked.
  const strongest = useMemo(() => {
    const votedId = recentVote?.direction === 'up' ? recentVote.facets.productId : undefined;
    if (votedId) {
      const holder = personalisedRows.find((row) => row.items.some((item) => item.id === votedId));
      if (holder) return holder;
    }
    const ranked = [...personalisedRows].sort(
      (a, b) => (b.movements[0] ? Math.abs(b.movements[0].from - b.movements[0].to) : 0) -
        (a.movements[0] ? Math.abs(a.movements[0].from - a.movements[0].to) : 0)
    );
    return ranked[0];
  }, [personalisedRows, recentVote]);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start gap-2">
        <PersonalisationBanner
          movements={strongest?.movements ?? []}
          hiddenCount={personalisedRows.reduce((total, row) => total + row.hidden, 0)}
          {...(strongest?.reason ? { reason: strongest.reason } : {})}
          onOpenProfile={() => setTasteOpen(true)}
          className="flex-1"
        />
        {taste.hasSignal && (
          <button
            type="button"
            onClick={() => setTasteOpen(true)}
            aria-label="What Emporika learned about your taste"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-300/70 bg-emerald-50/70 px-3 py-1.5 text-[11.5px] font-medium text-emerald-700 transition-colors hover:bg-emerald-100/70 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
          >
            <Sparkles size={12} strokeWidth={2.4} />
            Tuned · {taste.votes} vote{taste.votes === 1 ? '' : 's'}
          </button>
        )}
      </div>

      {personalisedRows.map((catData) => (
        <section
          key={catData.category}
          className="bg-[#f8f9fa] dark:bg-[#1a1a1a] rounded-3xl p-4 md:p-6 border border-gray-200 dark:border-gray-800"
        >
          {/* Section header */}
          <div className="flex items-start justify-between gap-4 mb-4">
            <div>
              <h2 className="text-xl md:text-2xl font-semibold text-gray-900 dark:text-white">
                {catData.name}
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
                {catData.description}
              </p>
            </div>
            <Link
              href={`/explore?category=${catData.category}`}
              className="shrink-0 flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-gray-600 dark:text-gray-300 bg-white dark:bg-[#242424] hover:bg-gray-100 dark:hover:bg-[#2a2a2a] rounded-full border border-gray-200 dark:border-gray-700 transition-colors"
            >
              Explore
              <ChevronRight size={14} />
            </Link>
          </div>

          {/* Sublabel */}
          <div className="flex items-center gap-1.5 mb-3">
            <Sparkles size={14} className="text-yellow-500" />
            <span className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
              Top deals
            </span>
          </div>

          {catData.error ? (
            <div className="text-center py-8">
              <p className="text-red-500 dark:text-red-400">{catData.error}</p>
            </div>
          ) : catData.isLoading ? (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
              {[...Array(TRENDING_CARDS_PER_ROW)].map((_, i) => (
                <div key={i} className="animate-pulse bg-white dark:bg-[#242424] border border-gray-200 dark:border-gray-800 rounded-3xl h-72" />
              ))}
            </div>
          ) : catData.items.length > 0 ? (
            <>
              <TrendingRow
                items={catData.items}
                movementById={movementById}
                signature={catData.items.map((product) => product.id).join('|')}
                onSelect={(product) => {
                  const slot = catData.items.findIndex((item) => item.id === product.id);
                  trackProductClick({
                    surface: 'home',
                    rowId: `home:${catData.category}`,
                    slot,
                    ...(catData.armId ? { armId: catData.armId } : {}),
                    product,
                  });
                  setSelectedProduct(product);
                }}
              />
              {(catData.reason || catData.hidden > 0) && (
                <p className="mt-3 flex flex-wrap items-center gap-x-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                  <Sparkles size={10} strokeWidth={2.4} />
                  {catData.reason ?? `${catData.hidden} item${catData.hidden === 1 ? '' : 's'} hidden from this shelf`}
                </p>
              )}
            </>
          ) : (
            <div className="text-center py-8">
              <p className="text-gray-500 dark:text-gray-400">No trending items available in this category.</p>
            </div>
          )}
        </section>
      ))}

      <TastePanel
        open={tasteOpen}
        onClose={() => setTasteOpen(false)}
        appliedReasons={[
          ...(strongest?.reason ? [strongest.reason] : []),
          ...taste.summary.slice(0, 3).map((entry) =>
            entry.weight >= 0 ? `Ranking ${entry.label} higher` : `Ranking ${entry.label} lower`
          ),
        ]}
      />

      {selectedProduct && (
        <ProductModal
          key={selectedProduct.id}
          product={selectedProduct}
          isOpen={true}
          onClose={() => setSelectedProduct(null)}
        />
      )}
    </div>
  );
}
