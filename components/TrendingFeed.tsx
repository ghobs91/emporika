'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { UnifiedProduct } from '@/types/unified';
import { ChevronRight, Sparkles } from 'lucide-react';
import ProductCard from './ProductCard';
import ProductModal from './ProductModal';
import { getAllCategories, ProductCategory } from '@/types/categories';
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

export default function TrendingFeed() {
  const categories = getAllCategories().filter(cat => cat.id !== 'all');
  const [selectedProduct, setSelectedProduct] = useState<UnifiedProduct | null>(null);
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

  useEffect(() => {
    const fetchTrendingProducts = async () => {
      try {
        // Personalisation inputs: the session id seeds the bandit's arm choice
        // and `seeds` (recently engaged products, most recent first) drives the
        // co-visitation row. Both are best-effort — the route serves the
        // cold-start rows when either is missing.
        const sessionId = getSessionId();
        const seeds = recentSeedIds(8);
        const query = new URLSearchParams({ sessionId });
        if (seeds.length > 0) query.set('seeds', seeds.join(','));

        const response = await fetch(`/api/trending?${query.toString()}`);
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
    };

    fetchTrendingProducts();
    // Flush queued events when the tab is hidden or navigated away from.
    installEventFlush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  return (
    <div className="space-y-8">
      {categoryData.map((catData) => (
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
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-4">
              {catData.items.slice(0, TRENDING_CARDS_PER_ROW).map((product, slot) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  onClick={() => {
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
              ))}
            </div>
          ) : (
            <div className="text-center py-8">
              <p className="text-gray-500 dark:text-gray-400">No trending items available in this category.</p>
            </div>
          )}
        </section>
      ))}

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
