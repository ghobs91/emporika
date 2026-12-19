'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, ShoppingBag, Sparkles } from 'lucide-react';
import ProductGrid from '@/components/ProductGrid';
import PersonalisationBanner from '@/components/PersonalisationBanner';
import TastePanel from '@/components/TastePanel';
import { UnifiedProduct, RetailerSource } from '@/types/unified';
import { getRetailerInfo } from '@/lib/retailer';
import { PRODUCT_CATEGORIES, ProductCategory } from '@/types/categories';
import { useTaste, useRecentVote, useVoteBaseline } from '@/hooks/useTaste';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import { personaliseUnified } from '@/lib/taste/rerank';
import { recentSeedIds } from '@/lib/events/recent';
import { withoutDisabledProviders } from '@/search/providers/availability';

const BROWSE_CATEGORIES: ProductCategory[] = [
  'all',
  'electronics',
  'home',
  'fashion',
  'sports',
  'toys',
];

const VALID_SOURCES = withoutDisabledProviders([
  'walmart', 'bestbuy', 'target', 'ebay', 'shopify', 'etsy', 'amazon', 'lowes',
] as RetailerSource[]);

/** Key for `useVoteBaseline`: this shelf is the only personalised list here. */
const BASELINE_EXPLORE = 'explore:shelf';

/** Strip the leading emoji from category names (e.g. "📱 Electronics"). */
function cleanCategoryName(name: string): string {
  return name.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '').trim();
}

/**
 * Curated browse page behind the retailer/merchant pills and the per-category
 * Explore buttons. Reads a combination of ?source, ?merchant, ?category, ?q
 * and lists only products that match, backed by /api/explore.
 */
export default function ExploreClient() {
  const searchParams = useSearchParams();
  const rawSource = searchParams.get('source');
  const rawCategory = searchParams.get('category');
  const source = VALID_SOURCES.includes(rawSource as RetailerSource)
    ? (rawSource as RetailerSource)
    : undefined;
  const category =
    rawCategory && Object.prototype.hasOwnProperty.call(PRODUCT_CATEGORIES, rawCategory)
      ? (rawCategory as ProductCategory)
      : undefined;
  const merchant = searchParams.get('merchant') || undefined;
  const merchantDomain = searchParams.get('merchantDomain') || undefined;
  const q = searchParams.get('q') || undefined;

  const paramsKey = searchParams.toString();

  const [products, setProducts] = useState<UnifiedProduct[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [becauseYouViewed, setBecauseYouViewed] = useState<string | null>(null);
  const [tasteOpen, setTasteOpen] = useState(false);

  const taste = useTaste();
  const recentVote = useRecentVote();
  const baseline = useVoteBaseline();

  const load = useCallback(async () => {
    try {
      // Session context travels with the request: the co-visitation model can
      // then order the shelf around what this shopper actually opened. The
      // signed taste profile does NOT travel — it is applied in the browser
      // below, so a vote never needs a refetch and can never be applied twice.
      const seeds = recentSeedIds(8);
      const query = new URLSearchParams(paramsKey);
      if (seeds.length > 0 && !query.has('q')) query.set('seeds', seeds.join(','));
      const response = await fetch(`/api/explore?${query.toString()}`, { cache: 'no-store' });
      const data = await response.json();
      setProducts((data.products ?? []) as UnifiedProduct[]);
      setBecauseYouViewed(data.personalisation?.becauseYouViewed ?? null);
      setError(data.error ?? null);
    } catch (err) {
      console.error('Failed to load explore feed:', err);
      setProducts([]);
      setError('Could not load products');
    } finally {
      // Marking the key last is what drops the skeleton, so a failed load still
      // shows its error instead of spinning forever.
      setLoadedKey(paramsKey);
    }
  }, [paramsKey]);

  useEffect(() => {
    void load();
  }, [load]);

  // Pull-to-refresh re-reads the current ?source/?merchant/?q shelf.
  useRegisterRefresh(load);

  const isLoading = loadedKey !== paramsKey;

  // Taste is applied client-side on top of the server's session ordering, so
  // the shelf responds to a vote on the very next paint. Movements are measured
  // against the shelf as the shopper last saw it, not against the server order.
  const shelfBefore = baseline.before?.[BASELINE_EXPLORE];
  const personalised = useMemo(
    () =>
      personaliseUnified(products, taste.vector, {
        ...(shelfBefore ? { previousOrder: shelfBefore } : {}),
      }),
    [products, taste.vector, shelfBefore]
  );
  const visibleProducts = personalised.items;
  baseline.record({
    [BASELINE_EXPLORE]: personalised.items.map((product) => product.id),
  });
  const movementById = useMemo(() => {
    const map = new Map<string, number>();
    if (!recentVote) return map;
    for (const movement of personalised.movements) {
      map.set(movement.id, movement.from - movement.to);
    }
    return map;
  }, [personalised.movements, recentVote]);

  const retailer = source ? getRetailerInfo(source) : null;
  const categoryLabel =
    category && category !== 'all' ? cleanCategoryName(PRODUCT_CATEGORIES[category].name) : null;

  const title = merchant ?? retailer?.label ?? (q ? `Results for “${q}”` : categoryLabel ?? 'Explore');
  const subtitle = merchant
    ? `Everything from ${merchant}`
    : retailer
      ? `Popular products from ${retailer.label}`
      : categoryLabel
        ? `Top ${categoryLabel} picks across retailers`
        : 'Popular products across retailers';

  const categoryLinks = useMemo(() => {
    return BROWSE_CATEGORIES.map((cat) => {
      const params = new URLSearchParams();
      if (source) params.set('source', source);
      if (merchant) params.set('merchant', merchant);
      if (merchantDomain) params.set('merchantDomain', merchantDomain);
      if (cat !== 'all') params.set('category', cat);
      const query = params.toString();
      return { cat, href: query ? `/explore?${query}` : '/explore' };
    });
  }, [source, merchant, merchantDomain]);

  const showCategoryRail = Boolean(source || category || merchant);

  return (
    <>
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
        </header>

        <main className="container mx-auto max-w-7xl px-4 sm:px-6 py-8">
          <div className="mb-6">
            <h1 className="text-2xl md:text-3xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
              {title}
              {!merchant && <Sparkles size={20} className="text-yellow-500" />}
            </h1>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              {subtitle}
              {!isLoading && !error ? ` · ${visibleProducts.length} items` : ''}
            </p>
            {(becauseYouViewed || taste.hasSignal) && (
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-gray-400 dark:text-gray-500">
                {becauseYouViewed && (
                  <span className="inline-flex items-center gap-1">
                    <Sparkles size={11} strokeWidth={2.3} className="text-emerald-500" />
                    Because you viewed {becauseYouViewed.slice(0, 48)}
                  </span>
                )}
                {taste.hasSignal && (
                  <button
                    type="button"
                    onClick={() => setTasteOpen(true)}
                    aria-label="What Emporika learned about your taste"
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-300/60 bg-emerald-50/60 px-2 py-0.5 font-medium text-emerald-700 transition-colors hover:bg-emerald-100/70 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
                  >
                    <Sparkles size={10} strokeWidth={2.4} />
                    Tuned to {taste.votes} vote{taste.votes === 1 ? '' : 's'} · see what changed
                  </button>
                )}
              </p>
            )}
          </div>

          {showCategoryRail && (
            <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-2 mb-6">
              {categoryLinks.map(({ cat, href }) => {
                const active = (category ?? 'all') === cat;
                const label =
                  cat === 'all' ? 'All' : cleanCategoryName(PRODUCT_CATEGORIES[cat].name);
                return (
                  <Link
                    key={cat}
                    href={href}
                    className={`shrink-0 px-3.5 py-1.5 rounded-full text-sm font-medium border transition-colors ${
                      active
                        ? 'bg-gray-900 dark:bg-white text-white dark:text-gray-900 border-gray-900 dark:border-white'
                        : 'bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-500'
                    }`}
                  >
                    {label}
                  </Link>
                );
              })}
            </div>
          )}

          {error && !isLoading && products.length === 0 ? (
            <div className="text-center py-16">
              <p className="text-gray-500 dark:text-gray-400">{error}</p>
            </div>
          ) : (
            <>
              <PersonalisationBanner
                movements={personalised.movements}
                hiddenCount={personalised.hidden.length}
                {...(personalised.reason ? { reason: personalised.reason } : {})}
                onOpenProfile={() => setTasteOpen(true)}
                className="mb-5"
              />
              <ProductGrid
                products={visibleProducts}
                isLoading={isLoading}
                movementById={movementById}
                motionSignature={visibleProducts.map((product) => product.id).join('|')}
              />
            </>
          )}
        </main>
      </div>

      <TastePanel
        open={tasteOpen}
        onClose={() => setTasteOpen(false)}
        appliedReasons={[
          ...(personalised.reason ? [personalised.reason] : []),
          ...(becauseYouViewed ? [`Because you viewed ${becauseYouViewed}`] : []),
        ]}
      />
    </>
  );
}
