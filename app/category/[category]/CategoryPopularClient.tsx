'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Flame, ShoppingBag } from 'lucide-react';
import CategoryPillRail from '@/components/CategoryPillRail';
import ProductGrid from '@/components/ProductGrid';
import { useTaste } from '@/hooks/useTaste';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import { personaliseUnified } from '@/lib/taste/rerank';
import {
  getPopularCategoryConfig,
  getPopularCategoryRetailerNames,
  type PopularCategory,
} from '@/types/categories';
import type { UnifiedProduct } from '@/types/unified';

const FULL_PAGE_LIMIT = 60;

function cleanCategoryName(name: string): string {
  return name.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '').trim();
}

function formatRetailerList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Full category page behind the home carousel "See all" link and header
 * category pills. Requests 60 ranked items for the category from
 * /api/category-popular (four times the home carousel's 15).
 */
export default function CategoryPopularClient({ category }: { category: PopularCategory }) {
  const categoryName = cleanCategoryName(getPopularCategoryConfig(category).name);
  const retailerNames = formatRetailerList(getPopularCategoryRetailerNames(category));
  const [products, setProducts] = useState<UnifiedProduct[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const query = new URLSearchParams({
        category,
        limit: String(FULL_PAGE_LIMIT),
      });
      const response = await fetch(`/api/category-popular?${query.toString()}`, {
        cache: 'no-store',
      });
      const data = await response.json();
      setProducts((data.items ?? []).map((item: { product: UnifiedProduct }) => item.product));
      setError(data.error ?? null);
    } catch (err) {
      console.error(`Failed to load full popular ${category} page:`, err);
      setProducts([]);
      setError('Could not load popular items');
    } finally {
      setIsLoading(false);
    }
  }, [category]);

  useEffect(() => {
    void load();
  }, [load]);

  useRegisterRefresh(load);

  const taste = useTaste();
  const visibleProducts = useMemo(
    () => personaliseUnified(products, taste.vector).items,
    [products, taste.vector]
  );

  return (
    <div className="min-h-screen bg-white dark:bg-[#131313]">
      <header className="sticky top-0 z-40 border-b border-gray-200 dark:border-[#2b2b2b] bg-white/80 dark:bg-[#131313]/80 backdrop-blur-xl">
        <div className="container mx-auto max-w-7xl px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2 hover:opacity-75 transition-opacity">
            <ShoppingBag size={22} className="text-blue-500 dark:text-blue-400" />
            <span className="font-semibold text-gray-900 dark:text-white">Emporika</span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors"
          >
            <ArrowLeft size={16} />
            Back to search
          </Link>
        </div>
        <div className="border-t border-gray-100 dark:border-white/5">
          <div className="container mx-auto max-w-7xl px-4 sm:px-6 py-2">
            <CategoryPillRail />
          </div>
        </div>
      </header>

      <main className="container mx-auto max-w-7xl px-4 sm:px-6 py-8">
        <div className="mb-6">
          <h1 className="text-2xl md:text-3xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            Popular in {categoryName}
            <Flame size={22} className="text-orange-500" />
          </h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Most popular {categoryName.toLowerCase()} across {retailerNames}
            {!isLoading && !error ? ` · ${visibleProducts.length} items` : ''}
          </p>
        </div>

        {error && !isLoading && products.length === 0 ? (
          <div className="text-center py-16">
            <p className="text-gray-500 dark:text-gray-400">{error}</p>
          </div>
        ) : (
          <ProductGrid
            products={visibleProducts}
            isLoading={isLoading}
            motionSignature={visibleProducts.map((product) => product.id).join('|')}
          />
        )}
      </main>
    </div>
  );
}
