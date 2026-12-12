'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, BadgePercent, ShoppingBag, Sparkles } from 'lucide-react';
import DealCard from '@/components/DealCard';
import PersonalisationBanner from '@/components/PersonalisationBanner';
import TastePanel from '@/components/TastePanel';
import { useRecentVote, useTaste, useVoteBaseline } from '@/hooks/useTaste';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import { useReorderAnimation, flipSignature } from '@/hooks/useReorderAnimation';
import { personaliseGeneric, tasteFacetsForUnified } from '@/lib/taste/rerank';
import { UnifiedProduct } from '@/types/unified';
import { PRODUCT_CATEGORIES, ProductCategory } from '@/types/categories';
import type { DealHistory } from '@/lib/deal-snapshots';
import { PRICE_BUCKETS, type DealFacets } from '@/search/deals/facets';

/** One deal as served by /api/deals (see `DealItem` in the route). */
interface DealItem {
  product: UnifiedProduct;
  category: ProductCategory;
  savings: number;
  discountPct: number;
  /** Our own observation history; absent when the snapshot store is unavailable. */
  history?: DealHistory;
}

/** Time-shaped view of the same deals: product ids into `deals`, set by the API. */
interface DealLanes {
  newToday: string[];
  endingSoon: string[];
  popular: string[];
}

/** Per-merchant outcome reported by /api/deals (degraded sources stay visible). */
interface DealSourceReport {
  source: string;
  count: number;
  warning?: string;
  error?: string;
}

/** One selectable filter; facets come from the API, never computed here. */
type DealFacetId = 'under25' | 'under50' | 'under100' | 'clearance' | 'coupons' | 'freebies';

const EMPTY_FACETS: DealFacets = {
  price: { under25: [], under50: [], under100: [] },
  clearance: [],
  coupons: [],
  freebies: [],
};

/** Filter chips in display order, cheapest ceiling first. */
const FACET_CHIPS: ReadonlyArray<{ id: DealFacetId; label: string }> = [
  ...PRICE_BUCKETS.map((bucket) => ({ id: bucket.id as DealFacetId, label: bucket.label })),
  { id: 'clearance', label: 'Clearance' },
  { id: 'coupons', label: 'Coupon codes' },
  { id: 'freebies', label: 'Freebies' },
];

function facetIds(facets: DealFacets, id: DealFacetId): string[] {
  return id === 'under25' || id === 'under50' || id === 'under100'
    ? facets.price[id]
    : facets[id];
}

/** Categories that get their own section, in display order. */
const SECTION_ORDER: ProductCategory[] = [
  'electronics',
  'home',
  'fashion',
  'sports',
  'toys',
];

/** Strip the leading emoji from category names (e.g. "📱 Electronics"). */
function cleanCategoryName(name: string): string {
  return name.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '').trim();
}

function categoryLabel(category: ProductCategory): string {
  return category === 'all' ? 'More deals' : cleanCategoryName(PRODUCT_CATEGORIES[category].name);
}

/**
 * Full deals page behind the "Deals" item in the left nav rail.
 *
 * Backed by /api/deals, which returns each deal with its deterministic category
 * (from `lib/categorize-product`) and its savings, so this page only groups and
 * filters — it never re-scores products. `?category=` is addressable so a
 * section can be linked directly.
 */
export default function DealsClient() {
  const searchParams = useSearchParams();
  const rawCategory = searchParams.get('category');
  const category =
    rawCategory && SECTION_ORDER.includes(rawCategory as ProductCategory)
      ? (rawCategory as ProductCategory)
      : undefined;

  const [deals, setDeals] = useState<DealItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [sources, setSources] = useState<DealSourceReport[]>([]);
  const [lanes, setLanes] = useState<DealLanes>({ newToday: [], endingSoon: [], popular: [] });
  const [facets, setFacets] = useState<DealFacets>(EMPTY_FACETS);
  const [facet, setFacet] = useState<DealFacetId | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/deals', { cache: 'no-store' });
      const data = await response.json();
      setDeals((data.deals ?? []) as DealItem[]);
      setWarnings((data.warnings ?? []) as string[]);
      setSources((data.sources ?? []) as DealSourceReport[]);
      setLanes(
        (data.lanes ?? { newToday: [], endingSoon: [], popular: [] }) as DealLanes
      );
      setFacets((data.facets ?? EMPTY_FACETS) as DealFacets);
      setError(data.error ?? null);
    } catch (err) {
      console.error('Failed to load deals:', err);
      setDeals([]);
      setError('Could not load deals');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Pull-to-refresh: the deal feed is the page's only data, so this is the
  // whole refresh on this route.
  useRegisterRefresh(load);

  // A facet narrows the feed; it never fetches more. The API decides membership
  // so the page cannot disagree with itself about what "under $25" means.
  const filteredDeals = useMemo(() => {
    if (!facet) return deals;
    const ids = new Set(facetIds(facets, facet));
    return deals.filter((deal) => ids.has(deal.product.id));
  }, [deals, facets, facet]);

  // ── Taste ────────────────────────────────────────────────────────────
  //
  // Deals are a browse surface, so a vote has to do the same two things it does
  // everywhere else: re-order the list it happened in, and remove what the
  // shopper rejected. Personalising each rail and each section separately keeps
  // a vote inside the row that showed it, instead of reshuffling the page.
  const taste = useTaste();
  const recentVote = useRecentVote();
  const baseline = useVoteBaseline();
  const [tasteOpen, setTasteOpen] = useState(false);

  // Each rail and each section is its own list, so each keeps its own "before"
  // order: movements are measured against what the shopper saw in that row.
  const personaliseDeals = useMemo(
    () =>
      (items: DealItem[], key: string) => {
        const previousOrder = baseline.before?.[key];
        return personaliseGeneric(items, taste.vector, {
          id: (deal) => deal.product.id,
          name: (deal) => deal.product.name,
          facets: (deal) => tasteFacetsForUnified(deal.product),
        }, previousOrder ? { previousOrder } : {});
      },
    [taste.vector, baseline.before]
  );

  // Group into sections. Uncategorized deals (categorizeProduct → 'all') land in
  // a trailing "More deals" section instead of being dropped.
  const sections = useMemo(() => {
    const wanted: ProductCategory[] = category ? [category] : [...SECTION_ORDER, 'all'];
    return wanted
      .map((cat) => {
        const outcome = personaliseDeals(filteredDeals.filter((deal) => deal.category === cat), `section:${cat}`);
        return {
          category: cat,
          deals: outcome.items,
          movements: outcome.movements,
          hiddenIds: outcome.hidden,
          suppressions: outcome.suppressions,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        };
      })
      .filter((section) => section.deals.length > 0);
  }, [filteredDeals, category, personaliseDeals]);

  // Rails resolve lane ids back into the deals already on the page, so a rail
  // can never introduce a card the feed did not select.
  const rails = useMemo(() => {
    const byId = new Map(deals.map((deal) => [deal.product.id, deal]));
    const resolve = (ids: string[]) =>
      ids.map((id) => byId.get(id)).filter((deal): deal is DealItem => Boolean(deal));
    // Each rail is a list in its own right: a vote inside a rail must move that
    // rail, not silently re-sort the page below it.
    const personalise = (items: DealItem[], key: string) => personaliseDeals(items, key);

    return [
      {
        key: 'popular',
        title: 'Most popular',
        blurb: 'Voted up by the community that found them',
        ...(() => {
          const outcome = personalise(resolve(lanes.popular), 'rail:popular');
          return {
            deals: outcome.items,
            movements: outcome.movements,
            hiddenIds: outcome.hidden,
            suppressions: outcome.suppressions,
            ...(outcome.reason ? { reason: outcome.reason } : {}),
          };
        })(),
      },
      {
        key: 'endingSoon',
        title: 'Ending soon',
        blurb: 'Merchant-published end times in the next 48 hours',
        ...(() => {
          const outcome = personalise(resolve(lanes.endingSoon), 'rail:endingSoon');
          return {
            deals: outcome.items,
            movements: outcome.movements,
            hiddenIds: outcome.hidden,
            suppressions: outcome.suppressions,
            ...(outcome.reason ? { reason: outcome.reason } : {}),
          };
        })(),
      },
      {
        key: 'newToday',
        title: 'New today',
        blurb: 'Posted by the source, or first spotted by us, in the last 24 hours',
        ...(() => {
          const outcome = personalise(resolve(lanes.newToday), 'rail:newToday');
          return {
            deals: outcome.items,
            movements: outcome.movements,
            hiddenIds: outcome.hidden,
            suppressions: outcome.suppressions,
            ...(outcome.reason ? { reason: outcome.reason } : {}),
          };
        })(),
      },
    ].filter((rail) => rail.deals.length > 0);
  }, [deals, lanes, personaliseDeals]);

  // Record what every list is showing now, so the next vote's movement is
  // measured against these rows as they appear on screen.
  baseline.record({
    ...Object.fromEntries(
      sections.map((section) => [
        `section:${section.category}`,
        section.deals.map((deal) => deal.product.id),
      ])
    ),
    ...Object.fromEntries(
      rails.map((rail) => [
        `rail:${rail.key}`,
        rail.deals.map((deal) => deal.product.id),
      ])
    ),
  });

  // ── Movement badges and FLIP ─────────────────────────────────────────
  //
  // "Moved up 3" only makes sense right after a vote: kept permanently it reads
  // as a property of the deal rather than a reaction to the shopper.
  const movementById = useMemo(() => {
    const map = new Map<string, number>();
    if (!recentVote) return map;
    for (const list of [...rails, ...sections]) {
      for (const movement of list.movements) map.set(movement.id, movement.from - movement.to);
    }
    return map;
  }, [rails, sections, recentVote]);

  const strongest = useMemo(() => {
    const lists = [...rails, ...sections];
    // Name the product the shopper voted on: the list that holds it wins over
    // the list with the biggest displacement, which may not contain it at all.
    const votedId = recentVote?.direction === 'up' ? recentVote.facets.productId : undefined;
    if (votedId) {
      const holder = lists.find((list) => list.deals.some((deal) => deal.product.id === votedId));
      if (holder) return holder;
    }
    return [...lists].sort(
      (a, b) =>
        (b.movements[0] ? Math.abs(b.movements[0].from - b.movements[0].to) : 0) -
        (a.movements[0] ? Math.abs(a.movements[0].from - a.movements[0].to) : 0)
    )[0];
  }, [rails, sections, recentVote]);

  // A deal can sit in a rail and in its category section at the same time, so
  // the count has to be de-duplicated by id — otherwise one downvote reads as two.
  const hiddenCount = useMemo(
    () => new Set([...rails, ...sections].flatMap((list) => list.hiddenIds)).size,
    [rails, sections]
  );

  const gridSignature = useMemo(
    () => flipSignature(sections.flatMap((section) => section.deals.map((deal) => deal.product.id))),
    [sections]
  );
  const gridRef = useReorderAnimation(gridSignature);

  const visibleCount = sections.reduce((total, section) => total + section.deals.length, 0);
  const totalSavings = sections.reduce(
    (total, section) => total + section.deals.reduce((sum, deal) => sum + deal.savings, 0),
    0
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
      </header>

      <main className="container mx-auto max-w-7xl px-4 sm:px-6 py-8">
        <div className="mb-6">
          <h1 className="text-2xl md:text-3xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            Deals
            <BadgePercent size={24} className="text-red-500" />
          </h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Markdowns the retailers declare — clearance, flash deals, and
            published “was” prices
            {!isLoading && !error && visibleCount > 0
              ? ` · ${visibleCount} ${visibleCount === 1 ? 'deal' : 'deals'}${
                  // Syndicated posts publish no "was" price, so a $0 total is
                  // the norm for some filters — say nothing rather than "$0 off".
                  totalSavings > 0 ? ` · $${totalSavings.toFixed(0)} off in total` : ''
                }`
              : ''}
          </p>
          {!isLoading && warnings.length > 0 && (
            <ul className="mt-2 space-y-1">
              {warnings.map((warning) => (
                <li key={warning} className="text-xs text-amber-600 dark:text-amber-400">
                  {warning}
                </li>
              ))}
            </ul>
          )}
          {!isLoading &&
            sources.some((source) => source.error) && (
              <p className="mt-2 text-xs text-gray-400 dark:text-gray-500">
                Missing from this page:{' '}
                {sources
                  .filter((source) => source.error)
                  .map((source) => source.source)
                  .join(', ')}
              </p>
            )}
        </div>

        <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-2 mb-8">
          <Link
            href="/deals"
            className={`shrink-0 px-3.5 py-1.5 rounded-full text-sm font-medium border transition-colors ${
              !category
                ? 'bg-gray-900 dark:bg-white text-white dark:text-gray-900 border-gray-900 dark:border-white'
                : 'bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-500'
            }`}
          >
            All
          </Link>
          {SECTION_ORDER.map((cat) => (
            <Link
              key={cat}
              href={`/deals?category=${cat}`}
              className={`shrink-0 px-3.5 py-1.5 rounded-full text-sm font-medium border transition-colors ${
                category === cat
                  ? 'bg-gray-900 dark:bg-white text-white dark:text-gray-900 border-gray-900 dark:border-white'
                  : 'bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-500'
              }`}
            >
              {categoryLabel(cat)}
            </Link>
          ))}
        </div>

        {(() => {
          const available = FACET_CHIPS.filter((chip) => facetIds(facets, chip.id).length > 0);
          if (available.length === 0) return null;
          return (
            <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide pb-2 -mt-4 mb-8">
              <span className="shrink-0 text-xs text-gray-400 dark:text-gray-500">Filter</span>
              {available.map((chip) => {
                const count = facetIds(facets, chip.id).length;
                const active = facet === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setFacet(active ? null : chip.id)}
                    aria-pressed={active}
                    className={`shrink-0 px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                      active
                        ? 'bg-blue-500 border-blue-500 text-white'
                        : 'bg-white dark:bg-[#242424] text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-500'
                    }`}
                  >
                    {chip.label}
                    <span className={active ? 'text-blue-100' : 'text-gray-400 dark:text-gray-500'}>
                      {' '}
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          );
        })()}

        <div className="mb-6 flex flex-wrap items-start gap-2">
          <PersonalisationBanner
            movements={strongest?.movements ?? []}
            hiddenCount={hiddenCount}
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
              <Sparkles size={13} />
              Tuned · {taste.votes} {taste.votes === 1 ? 'vote' : 'votes'}
            </button>
          )}
        </div>

        {!isLoading && !category && !facet && rails.length > 0 && (
          <div className="mb-10 space-y-8">
            {rails.map((rail) => (
              <section key={rail.key} aria-labelledby={`rail-${rail.key}`}>
                <div className="flex items-baseline justify-between mb-3">
                  <h2
                    id={`rail-${rail.key}`}
                    className="text-lg md:text-xl font-semibold text-gray-900 dark:text-white"
                  >
                    {rail.title}
                  </h2>
                  <span className="text-xs text-gray-500 dark:text-gray-400">{rail.blurb}</span>
                </div>
                <div className="flex gap-4 overflow-x-auto scrollbar-hide pb-2">
                  {rail.deals.map((deal) => (
                    <DealCard
                      key={deal.product.id}
                      product={deal.product}
                      history={deal.history}
                      movement={movementById.get(deal.product.id)}
                      className="w-60 shrink-0"
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}

        {isLoading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {[...Array(8)].map((_, i) => (
              <div
                key={i}
                className="h-96 bg-white dark:bg-[#242424] border border-gray-200 dark:border-gray-800 rounded-3xl animate-pulse"
              />
            ))}
          </div>
        ) : sections.length === 0 ? (
          <div className="text-center py-16">
            <p className="text-gray-500 dark:text-gray-400">
              {error ??
                (hiddenCount > 0
                  ? 'Every deal here was hidden by your votes.'
                  : 'No deals right now — check back shortly.')}
            </p>
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setTasteOpen(true)}
                className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-emerald-300/70 bg-emerald-50/70 px-3 py-1.5 text-[12px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
              >
                <Sparkles size={13} />
                Review what&apos;s hidden
              </button>
            )}
          </div>
        ) : (
          sections.map((section) => (
            <section key={section.category} aria-labelledby={`deals-${section.category}`} className="mb-10">
              <div className="flex items-baseline justify-between mb-4">
                <h2
                  id={`deals-${section.category}`}
                  className="text-lg md:text-xl font-semibold text-gray-900 dark:text-white"
                >
                  {categoryLabel(section.category)}
                </h2>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {section.deals.length} {section.deals.length === 1 ? 'deal' : 'deals'}
                </span>
              </div>
              <div
                ref={section.category === sections[0]?.category ? gridRef : undefined}
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
              >
                {section.deals.map((deal) => (
                  <DealCard
                    key={deal.product.id}
                    product={deal.product}
                    history={deal.history}
                    movement={movementById.get(deal.product.id)}
                    className="w-full"
                  />
                ))}
              </div>
            </section>
          ))
        )}
      </main>

      <TastePanel
        open={tasteOpen}
        onClose={() => setTasteOpen(false)}
        appliedReasons={[
          ...(strongest?.reason ? [strongest.reason] : []),
          ...taste.summary.slice(0, 3).map((entry) => entry.label),
        ]}
      />
    </div>
  );
}
