'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import SearchBar from '@/components/SearchBar';
import ProductGrid, { RESULTS_GRID_CLASS } from '@/components/ProductGrid';
import ProductCard from '@/components/ProductCard';
import ProductModal from '@/components/ProductModal';
import ResultsHeader from '@/components/ResultsHeader';
import ThemeToggle from '@/components/ThemeToggle';
import PWAInstallPrompt from '@/components/PWAInstallPrompt';
import ShoeSizeFilter from '@/components/ShoeSizeFilter';
import ClothingSizeFilter from '@/components/ClothingSizeFilter';
import CategoryPillRail from '@/components/CategoryPillRail';
import CategoryPopularCarousel from '@/components/CategoryPopularCarousel';
import { POPULAR_CATEGORIES } from '@/types/categories';
import DealsCarousel from '@/components/DealsCarousel';
import CartSummarySection from '@/components/CartSummarySection';
import TrackedSearches from '@/components/TrackedSearches';
import TrackSearchButton from '@/components/TrackSearchButton';
import LocalAIButton from '@/components/LocalAIButton';
import QueryInterpretation from '@/components/QueryInterpretation';
import { LocalAIErrorNotice } from '@/components/WebLLMStatus';
import { UnifiedProduct, RetailerSource, ProviderStatus } from '@/types/unified';
import { ShoppingBag, SlidersHorizontal } from 'lucide-react';
import { useTargetStore } from '@/hooks/useTargetStore';
import SearchFilters, { ActiveFilters } from '@/components/SearchFilters';
import {
  ProductFilters,
  applyProductFilters,
  matchesProductFilters,
  countActiveFilters,
  getMerchantFacets,
  productMerchants,
} from '@/lib/filters';
import {
  DEFAULT_SORT,
  SEARCH_RESULTS_PATH,
  buildSearchUrl,
  parseSearchParams,
  type SearchUrlState,
} from '@/lib/search-url';
import {
  mergeSupplemental,
  rankedProductToUnified,
  supplementalEntry,
} from '@/lib/ranked-products';
import type { RankedProduct } from '@/search/types';
import { useIntelligentSearch } from '@/hooks/useIntelligentSearch';
import { toolCallToProductFilters } from '@/lib/webllm/functiongemma';
import {
  mapShoppingSort,
  shoppingPlanToFacetHints,
  shoppingPlanToProductFilters,
} from '@/lib/queryPlanner/adapter';
import type { ShoppingSearchPlan } from '@/lib/queryPlanner/types';
import {
  facetHintsFromArguments,
  mergeResolvedFacetFilters,
  resolveFacetHints,
} from '@/lib/webllm/facet-hints';
import SortSelect, { SortOption } from '@/components/SortSelect';
import Pagination from '@/components/Pagination';
import ClarificationPrompt from '@/components/ClarificationPrompt';
import PersonalisationBanner from '@/components/PersonalisationBanner';
import TastePanel from '@/components/TastePanel';
import { useTaste, useRecentVote, useVoteBaseline } from '@/hooks/useTaste';
import { personaliseRanked, personaliseUnified } from '@/lib/taste/rerank';
import { orderByPopularity } from '@/lib/popularity';
import { useReorderAnimation, flipSignature } from '@/hooks/useReorderAnimation';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import { Sparkles } from 'lucide-react';

/** Keys for `useVoteBaseline`: one per personalised list on this page. */
const BASELINE_AI = 'search:ai';
const BASELINE_CLASSIC = 'search:classic';

// Maps the UI sort to the server's ordering key (applied before the result cap).
const SORT_TO_SEARCH_SORT: Record<SortOption, import('@/search/types').SearchSort> = {
  relevance: 'relevance',
  'most-popular': 'most-popular',
  'price-asc': 'price-asc',
  'price-desc': 'price-desc',
  'rating-desc': 'rating-desc',
};

// Results are fetched once per search (server caps at 120) and paginated
// locally so turning pages never re-hits retailer APIs.
const RESULTS_PER_PAGE = 24;

/**
 * How many of the stores on screen get their own shelf fetched. Each one is a
 * scoped catalog question served only by Shopify, so the cap is what keeps a
 * broad result set from turning into four background searches.
 */
const MAX_SUPPLEMENT_STORES = 4;

export default function EmporikaApp() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // ── The URL is the source of truth ────────────────────────────────
  // On `/search/results` the query string owns the query, the filters, the
  // retailer set and the sort order, so a shared link reproduces the view:
  //   /search/results?query=mac%20mini&inStock=true&maxPrice=990
  // None of it is mirrored into React state — editing a filter rewrites the
  // URL instead, which keeps links, back/forward and the UI in lockstep.
  const urlState = useMemo(
    () => parseSearchParams(new URLSearchParams(searchParams.toString())),
    [searchParams]
  );
  const {
    query: searchQuery,
    filters,
    sources: selectedSources,
    sort: sortBy,
  } = urlState;

  const [products, setProducts] = useState<UnifiedProduct[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedShoeSize, setSelectedShoeSize] = useState<string | null>(null);
  const [selectedClothingSize, setSelectedClothingSize] = useState<string | null>(null);
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus[]>([]);

  const [selectedProduct, setSelectedProduct] = useState<UnifiedProduct | null>(null);
  const { storeInfo, location } = useTargetStore();
  const destinationPostal = location?.postalCode ?? storeInfo?.zip;
  const destination = {
    country: location?.country ?? 'US',
    ...(destinationPostal ? { postalCode: destinationPostal } : {}),
  };
  const {
    state: aiState,
    search: aiSearch,
    parseLocalQuery,
    fetchStoreResults,
    enableLocalAI,
  } = useIntelligentSearch();

  // Detect if search query is shoe-related
  const isShoeSearch = searchQuery.toLowerCase().match(/\b(shoe|shoes|sneaker|sneakers|boot|boots|sandal|sandals|slipper|slippers|heel|heels|loafer|loafers|oxford|oxfords|moccasin|moccasins|clog|clogs)\b/);
  
  // Detect if search query is clothing-related
  const topsKeywords = ['shirt', 'shirts', 't-shirt', 'tshirt', 'tee', 'blouse', 'top', 'tops', 'sweater', 'sweatshirt', 'hoodie', 'jacket', 'coat', 'dress', 'dresses'];
  const bottomsKeywords = ['pant', 'pants', 'jean', 'jeans', 'trouser', 'trousers', 'short', 'shorts', 'skirt', 'skirts', 'legging', 'leggings'];
  
  const searchLower = searchQuery.toLowerCase();
  const isTopsSearch = topsKeywords.some(keyword => searchLower.includes(keyword));
  const isBottomsSearch = bottomsKeywords.some(keyword => searchLower.includes(keyword));
  const isClothingSearch = isTopsSearch || isBottomsSearch;
  
  const clothingType: 'tops' | 'bottoms' | 'general' = isTopsSearch ? 'tops' : isBottomsSearch ? 'bottoms' : 'general';


  // Derive per-retailer status from the intelligent-search metadata/results
  // so the UI can show who actually returned results (vs. errored/empty).
  useEffect(() => {
    const response = aiState.response;
    if (!response?.metadata) return;
    const counts: Record<string, number> = {};
    for (const ranked of response.results ?? []) {
      for (const providerId of ranked.product.sourceProviders) {
        counts[providerId] = (counts[providerId] ?? 0) + 1;
      }
    }
    const failed = new Map(response.metadata.providersFailed.map((f) => [f.providerId, f.errorType]));
    const unavailable = new Map(
      (response.metadata.providersUnavailable ?? []).map((u) => [u.providerId, u])
    );
    const ids = Array.from(
      new Set<string>([
        ...response.metadata.providersSearched,
        ...response.metadata.providersFailed.map((f) => f.providerId),
        ...(response.metadata.providersUnavailable ?? []).map((u) => u.providerId),
      ])
    );
    setProviderStatus(
      ids.map((id) => {
        const entry = unavailable.get(id as RetailerSource);
        return {
          providerId: id as RetailerSource,
          count: counts[id] ?? 0,
          error: failed.get(id as RetailerSource),
          unavailable: entry ? { kind: entry.kind, detail: entry.detail } : undefined,
        };
      })
    );
  }, [aiState.response]);

  // ── URL ⇄ state plumbing ───────────────────────────────────────────
  const isResultsRoute = pathname === SEARCH_RESULTS_PATH;

  /** Rewrite the results URL. `replace` keeps filter tweaks out of history. */
  const syncUrl = useCallback(
    (state: SearchUrlState, mode: 'push' | 'replace') => {
      const href = buildSearchUrl(state);
      if (mode === 'push') router.push(href, { scroll: false });
      else router.replace(href, { scroll: false });
    },
    [router]
  );

  const runSearch = async (
    query: string,
    overrides?: { sources?: RetailerSource[]; sort?: SortOption }
  ) => {
    if (!query) return;
    const sources = overrides?.sources ?? selectedSources;
    const sort = overrides?.sort ?? sortBy;
    setIsLoading(true);
    setProviderStatus([]); // Reset retailer status when searching

    // ── Intelligent search (POST /api/search) ──
    if (aiState.aiEnabled) {
      console.log('[AI Search] Firing POST /api/search for:', query);
      // A store's shelf is not something a fetched page can be filtered into
      // (the catalog answers "coffee table" from its popularity model, not by
      // relevance), so it arrives separately — see the supplement effect
      // below. The request itself stays unscoped, which is what keeps it
      // cached per query and shared across store picks.
      aiSearch(query, undefined, sources, destination, SORT_TO_SEARCH_SORT[sort]).catch((err) => {
        console.error('AI search failed:', err);
      });
    }

    
    try {
      // Build search URL with Target store info and selected sources
      const params = new URLSearchParams({
        query,
        numItems: '120',
        sources: sources.join(','),
      });
      
      if (storeInfo?.storeId) {
        params.append('targetStoreId', storeInfo.storeId);
      }
      if (storeInfo?.zip) {
        params.append('targetZip', storeInfo.zip);
      }
      params.append('country', destination.country);
      if (destinationPostal) {
        params.append('postalCode', destinationPostal);
      }
      
      const response = await fetch(`/api/search?${params.toString()}`);
      const data = await response.json();
      
      if (response.ok) {
        setProducts(data.items || []);
        // Classic mode has no AI metadata; map the per-source summary.
        if (!aiState.aiEnabled && data.sources) {
          setProviderStatus(
            (Object.entries(data.sources) as Array<[RetailerSource, { count: number; error?: string }]>).map(
              ([providerId, summary]) => ({
                providerId,
                count: summary.count,
                error: summary.error,
              })
            )
          );
        }
      } else {
        console.error('Search error:', data.error);
        setProducts([]);
      }
    } catch (error) {
      console.error('Search failed:', error);
      setProducts([]);
    } finally {
      setIsLoading(false);
    }
  };

  // ── (Re)run the search when the URL's *search* inputs change ─────────
  // Deliberately keyed on query + retailers only. Filter edits rewrite the
  // URL but are applied client-side over the fetched set, so they must never
  // trigger a fetch — including a store pick, which fires nothing at all: the
  // store's shelf was already fetched in the background (see the supplement
  // effect further down).
  const searchKey = [searchQuery, selectedSources.join(',')].join('|');
  const lastSearchKey = useRef<string | null>(null);
  const appliedFacetHintsKey = useRef<string | null>(null);

  useEffect(() => {
    if (!searchQuery) return;
    // A deep link, a back/forward jump and a fresh submit all land here; a
    // filter-only URL change keeps the same key and is skipped.
    if (lastSearchKey.current === searchKey) return;
    lastSearchKey.current = searchKey;
    setCurrentPage(1);
    runSearch(searchQuery, { sources: selectedSources, sort: sortBy });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchKey]);

  /**
   * Submit a new query. Filters reset (a new search starts clean) and the
   * results route records it in the URL, which is what triggers the fetch.
   */
  const handleSearch = async (query: string) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setSelectedShoeSize(null);
    setSelectedClothingSize(null);
    setCurrentPage(1);
    setProviderStatus([]);

    let nextState: SearchUrlState = {
      query: trimmed,
      filters: {},
      sources: selectedSources,
      sort: DEFAULT_SORT,
    };

    // Local Qwen parser: translate the question into merchant API
    // parameters before writing the results URL, so the URL (and therefore
    // the grid, filters, stores and sort) reflects the parsed call directly.
    // Returns null immediately without WebGPU / while the model isn't ready,
    // leaving the existing server-side fallback untouched.
    const parsed = await parseLocalQuery(trimmed);
    const call = parsed?.call;
    if (call?.tool === 'search_products') {
      const args = call.arguments;
      const nextFilters = toolCallToProductFilters(args);
      // The model never chooses stores or condition: keep the shopper's
      // current retailer selection and let sidebar facets narrow later.
      appliedFacetHintsKey.current = null;
      const sortMap: Record<string, SortOption> = {
        relevance: 'relevance',
        price_low_to_high: 'price-asc',
        price_high_to_low: 'price-desc',
        rating: 'rating-desc',
      };
      const nextSort = args.sort ? sortMap[args.sort] ?? DEFAULT_SORT : DEFAULT_SORT;
      nextState = {
        query: trimmed,
        filters: nextFilters,
        sources: selectedSources,
        sort: nextSort,
      };
    } else if (call?.tool === 'plan_shopping_search') {
      const plan = call.arguments;
      appliedFacetHintsKey.current = null;
      nextState = {
        query: trimmed,
        filters: shoppingPlanToProductFilters(plan),
        sources: selectedSources,
        sort: mapShoppingSort(plan.sort) as SortOption,
      };
    }

    // Re-submitting the same query with the same state leaves the URL
    // untouched, so the trigger effect can't fire — fetch directly instead.
    if (isResultsRoute && buildSearchUrl(nextState) === buildSearchUrl(urlState)) {
      runSearch(trimmed, { sources: nextState.sources, sort: nextState.sort });
    }

    syncUrl(nextState, 'push');
  };

  const sourceFilteredProducts = useMemo(
    () => products.filter((product) => selectedSources.includes(product.source)),
    [products, selectedSources]
  );

  // Apply property-based filters from the left sidebar
  let filteredProducts = applyProductFilters(sourceFilteredProducts, filters);

  // Filter products by shoe size if a size is selected
  filteredProducts = selectedShoeSize
    ? filteredProducts.filter((product) => {
        const searchText = `${product.name} ${product.shortDescription || ''}`.toLowerCase();
        // Look for the size in various formats: "Size 10", "10.5", "size:10", etc.
        const sizePatterns = [
          new RegExp(`\\bsize\\s*:?\\s*${selectedShoeSize.replace('.', '\\.')}\\b`, 'i'),
          new RegExp(`\\b${selectedShoeSize.replace('.', '\\.')}\\s*(m|w|d|b|us)?\\b`, 'i'),
          new RegExp(`\\(${selectedShoeSize.replace('.', '\\.').replace(/\(/g, '\\(').replace(/\)/g, '\\)')}\\)`, 'i'),
        ];
        return sizePatterns.some(pattern => pattern.test(searchText));
      })
    : filteredProducts;

  // Filter products by clothing size if a size is selected
  filteredProducts = selectedClothingSize
    ? filteredProducts.filter((product) => {
        const searchText = `${product.name} ${product.shortDescription || ''}`.toLowerCase();
        // Look for the size in various formats: "Size M", "M", "Size: Medium", "32W", "Size 32", etc.
        const escapedSize = selectedClothingSize.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const sizePatterns = [
          new RegExp(`\\bsize\\s*:?\\s*${escapedSize}\\b`, 'i'),
          new RegExp(`\\b${escapedSize}\\s*(w|l|r)?\\b`, 'i'),
          new RegExp(`\\(${escapedSize}\\)`, 'i'),
          // For numeric sizes like "32", also match "32W", "32L", "32x34"
          ...(!/[a-z]/i.test(selectedClothingSize) ? [
            new RegExp(`\\b${escapedSize}(w|l|x\\d+)?\\b`, 'i')
          ] : []),
        ];
        return sizePatterns.some(pattern => pattern.test(searchText));
      })
    : filteredProducts;

  // Sort products based on selected option. Most-popular weaves products
  // without a published review count (usually external merchants) through the
  // reviewed ordering instead of treating a missing count as -1.
  const sortedProducts =
    sortBy === 'most-popular'
      ? orderByPopularity(filteredProducts, (product) => ({
          reviewCount: product.reviewCount,
          rating: product.customerRating,
        }))
      : [...filteredProducts].sort((a, b) => {
          switch (sortBy) {
            case 'relevance':
              return 0;
            case 'price-asc':
              if (a.price === undefined && b.price === undefined) return 0;
              if (a.price === undefined) return 1;
              if (b.price === undefined) return -1;
              return a.price - b.price;
            case 'price-desc':
              if (a.price === undefined && b.price === undefined) return 0;
              if (a.price === undefined) return 1;
              if (b.price === undefined) return -1;
              return b.price - a.price;
            case 'rating-desc': {
              // Products without ratings go to the end
              const aRating = a.customerRating ?? -1;
              const bRating = b.customerRating ?? -1;
              return bRating - aRating;
            }
            default:
              return 0;
          }
        });

  const activeFilterCount = countActiveFilters(filters);

  // ── Filter / sort / retailer edits are URL writes ─────────────────────
  // They `replace` (so tweaking a filter doesn't stack history entries) and
  // re-paginate. The fetched result set is filtered client-side, so none of
  // these refetch.
  const handleFiltersChange = (next: ProductFilters) => {
    setCurrentPage(1);
    syncUrl(
      { query: searchQuery, filters: next, sources: selectedSources, sort: sortBy },
      'replace'
    );
  };

  /**
   * Filter and retailer edits are two halves of one URL write. The URL is the
   * only state, so a caller that changes both (a store click that clears a
   * merchant narrowing in the same gesture) passes both — otherwise the second
   * write re-applies the state the first one just replaced.
   */
  const handleSourcesChange = (
    next: RetailerSource[],
    nextFilters?: ProductFilters
  ) => {
    setCurrentPage(1);
    syncUrl(
      {
        query: searchQuery,
        filters: nextFilters ?? filters,
        sources: next,
        sort: sortBy,
      },
      'replace'
    );
  };

  // Sort is part of the URL too. In AI mode the server applies the order
  // before capping results, so a sort change also re-runs the search (cheap:
  // responses are cached per sort). Classic mode sorts the fetched set.
  const handleSortChange = (next: SortOption) => {
    setCurrentPage(1);
    syncUrl(
      { query: searchQuery, filters, sources: selectedSources, sort: next },
      'replace'
    );
    if (aiState.aiEnabled && searchQuery) {
      aiSearch(searchQuery, undefined, selectedSources, destination, SORT_TO_SEARCH_SORT[next]).catch((err) => {
        console.error('AI re-sort failed:', err);
      });
    }
  };

  // ── Pagination ──────────────────────────────────────────────────────
  // The server applies the requested ordering before capping results and
  // renumbers ranks to match, so the returned order is already correct here.
  // Ranked results are projected into the unified shape so the same sidebar
  // filters that drive the classic grid also apply to AI-ranked results.
  //
  // A store's own shelf is appended to that list (see the supplement effect
  // below). It is keyed on the query it was fetched for, so results for a
  // query the shopper has already left are ignored rather than painted.
  const supplementScopeKey = [searchQuery, selectedSources.join(',')].join('|');
  const [supplementState, setSupplementState] = useState<{
    key: string;
    results: RankedProduct[];
  }>({ key: '', results: [] });
  // Shelves belong to the question they answered: a row fetched for a query
  // the shopper has since changed would be painted onto the new one.
  const supplementResults = useMemo(
    () => (supplementState.key === supplementScopeKey ? supplementState.results : []),
    [supplementState, supplementScopeKey]
  );

  const aiProducts = useMemo(
    () =>
      mergeSupplemental(
        (aiState.response?.results ?? []).map((ranked) => ({
          ranked,
          product: rankedProductToUnified(ranked),
        })),
        supplementResults.map(supplementalEntry)
      ),
    [aiState.response, supplementResults]
  );
  const filteredAiProducts = aiProducts.filter(({ product }) =>
    selectedSources.includes(product.source) && matchesProductFilters(product, filters)
  );

  // Facets are derived from whichever result set is on screen, so the options
  // and counts always match what the filters act on.
  const filterFacetProducts = useMemo(
    () =>
      aiState.aiEnabled
        ? aiProducts
            .map((entry) => entry.product)
            .filter((product) => selectedSources.includes(product.source))
        : sourceFilteredProducts,
    [aiState.aiEnabled, aiProducts, sourceFilteredProducts, selectedSources]
  );

  // The local model's brand/feature/colour/size hints are free text, while
  // ProductFilters holds exact values mined from the retailer payloads. Once
  // the final result set (and therefore the discovered facets) is here, match
  // each hint to the offered facet values and switch those options on in the
  // URL. Applied once per parsed query so manually unticking a suggestion does
  // not make the effect turn it back on.
  useEffect(() => {
    const parsed = aiState.parsedQuery;
    if (
      !aiState.aiEnabled ||
      !parsed ||
      (parsed.tool !== 'search_products' && parsed.tool !== 'plan_shopping_search') ||
      parsed.query !== searchQuery
    ) {
      return;
    }
    if (aiState.isLoading || aiState.streaming || !aiState.response) return;
    if (filterFacetProducts.length === 0) return;

    const hints = parsed.tool === 'plan_shopping_search'
      ? shoppingPlanToFacetHints(parsed.arguments as unknown as ShoppingSearchPlan)
      : facetHintsFromArguments(parsed.arguments);
    const hintKey = `${searchKey}|${JSON.stringify(hints)}`;
    if (appliedFacetHintsKey.current === hintKey) return;

    // The shopper's own query participates in facet selection alongside the
    // model's hints: a facet is chosen only when its whole concise label
    // appears in the query/hints, never because one query word occurs inside a
    // long title fragment.
    const resolved = resolveFacetHints(filterFacetProducts, hints, parsed.query);
    if (
      !resolved.brands?.length &&
      !resolved.features?.length &&
      !resolved.colors?.length &&
      !resolved.sizes?.length &&
      !resolved.specRanges
    ) {
      return;
    }

    appliedFacetHintsKey.current = hintKey;
    syncUrl(
      {
        query: searchQuery,
        filters: mergeResolvedFacetFilters(filters, resolved),
        sources: selectedSources,
        sort: sortBy,
      },
      'replace'
    );
  }, [
    aiState.aiEnabled,
    aiState.isLoading,
    aiState.parsedQuery,
    aiState.response,
    aiState.streaming,
    filterFacetProducts,
    filters,
    searchKey,
    searchQuery,
    selectedSources,
    sortBy,
    syncUrl,
  ]);

  // Stores reached through Shopify's catalog are real stores, so they are
  // stated in the retailers row next to the retailers themselves. Derived from
  // the same set the facet panel uses, so the row and the panel never disagree.
  const merchantFacets = useMemo(
    () => getMerchantFacets(filterFacetProducts),
    [filterFacetProducts]
  );

  // ── A store's shelf arrives in the background, never on a click ──────
  // The catalog answers a bare "coffee table" with the listings its own
  // popularity model picked, not by relevance: across ten pages of that feed
  // Wayfair held 4 of ~490 rows, so the row said "Wayfair 2" while the store's
  // scoped shelf holds 135 (measured 2026-12-13). Asking each store the scoped
  // question once — in the background, cached per (query, store) — makes that
  // count real, and because the answer is already here by the time the shopper
  // picks the store, the pick itself only filters. One request per store per
  // query, no matter how many times the filters are toggled.
  const supplementFetched = useRef(new Map<string, RankedProduct[]>());
  // The store list comes from the response the search returned, never from the
  // merged list below: the merge changes the facets, and feeding a changed
  // store list back into this effect would re-run it mid-flight (aborting the
  // shelf it was fetching) for as long as the counts keep moving.
  const supplementStores = useMemo(
    () =>
      getMerchantFacets(
        (aiState.response?.results ?? [])
          .map((ranked) => rankedProductToUnified(ranked))
          .filter((product) => selectedSources.includes(product.source))
      )
        .slice(0, MAX_SUPPLEMENT_STORES)
        .map((facet) => facet.value)
        .join('|'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [aiState.response, selectedSources.join(',')]
  );
  useEffect(() => {
    const stores = supplementStores ? supplementStores.split('|') : [];
    if (!aiState.aiEnabled || !searchQuery || stores.length === 0) return;
    if (!selectedSources.includes('shopify')) return;
    // While the base answer is still streaming, its store list grows with every
    // frame — starting now aborts a shelf mid-flight and asks for it again under
    // a new list (measured: IKEA requested twice on one page load).
    if (aiState.streaming) return;
    const controller = new AbortController();
    void (async () => {
      for (const store of stores) {
        if (controller.signal.aborted) return;
        const cacheKey = `${searchQuery}|${store}`;
        if (!supplementFetched.current.has(cacheKey)) {
          try {
            const ranked = await fetchStoreResults(searchQuery, store, {
              signal: controller.signal,
              destination,
            });
            // Only that store's own rows: the catalog blends storefronts even
            // for a scoped question, and a row from another store would inflate
            // the count the shopper is about to click.
            supplementFetched.current.set(
              cacheKey,
              ranked.filter((entry) =>
                productMerchants(rankedProductToUnified(entry)).some(
                  (merchant) => merchant.name === store
                )
              )
            );
          } catch {
            // A refused store keeps the count the page already showed; it is
            // not retried on every filter change.
            if (controller.signal.aborted) return;
            supplementFetched.current.set(cacheKey, []);
          }
        }
        if (controller.signal.aborted) return;
        setSupplementState({
          key: supplementScopeKey,
          results: stores.flatMap(
            (name) => supplementFetched.current.get(`${searchQuery}|${name}`) ?? []
          ),
        });
      }
    })();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplementStores, supplementScopeKey, aiState.aiEnabled, aiState.streaming]);

  // ── Personalisation ─────────────────────────────────────────────────
  // Votes are applied on top of the server's order, never instead of it: the
  // server ranked with the same taste vector it was sent, so a vote cast after
  // the response arrived has to land the same way a re-fetch would. Reordering
  // is skipped when the shopper picked an explicit sort — their order wins —
  // but downvoted products are still removed from view.
  const taste = useTaste();
  const recentVote = useRecentVote();
  // Each grid is its own coordinate space for movement claims, so the "before"
  // order is tracked per list: a vote in the AI grid must not be measured
  // against where the classic grid had the card.
  const baseline = useVoteBaseline();
  const [tasteOpen, setTasteOpen] = useState(false);

  const aiPreviousOrder = baseline.before?.[BASELINE_AI];
  const classicPreviousOrder = baseline.before?.[BASELINE_CLASSIC];

  const personalisedAi = useMemo(
    () =>
      personaliseRanked(
        filteredAiProducts.map((entry) => entry.ranked),
        taste.vector,
        {
          reorder: sortBy === 'relevance',
          ...(aiPreviousOrder ? { previousOrder: aiPreviousOrder } : {}),
        }
      ),
    [filteredAiProducts, taste.vector, sortBy, aiPreviousOrder]
  );
  const personalisedAiProducts = useMemo(
    () =>
      personalisedAi.items.map((ranked) => ({
        ranked,
        product: rankedProductToUnified(ranked),
      })),
    [personalisedAi]
  );

  const aiPersonalTotalPages = Math.max(
    1,
    Math.ceil(personalisedAiProducts.length / RESULTS_PER_PAGE)
  );
  const aiPersonalPage = Math.min(currentPage, aiPersonalTotalPages);
  const aiPersonalPageItems = personalisedAiProducts.slice(
    (aiPersonalPage - 1) * RESULTS_PER_PAGE,
    aiPersonalPage * RESULTS_PER_PAGE
  );

  // Displacement vs. the order the server returned = "what my vote just did".
  // Only surfaced while the vote is fresh, so the badge reads as feedback.
  const movementById = useMemo(() => {
    const map = new Map<string, number>();
    if (!recentVote) return map;
    for (const movement of personalisedAi.movements) {
      map.set(movement.id, movement.from - movement.to);
    }
    return map;
  }, [personalisedAi.movements, recentVote]);

  const gridRef = useReorderAnimation<HTMLDivElement>(
    flipSignature(aiPersonalPageItems.map((entry) => entry.product.id))
  );

  const personalisedClassic = useMemo(
    () =>
      personaliseUnified(sortedProducts, taste.vector, {
        reorder: sortBy === 'relevance',
        ...(classicPreviousOrder ? { previousOrder: classicPreviousOrder } : {}),
      }),
    [sortedProducts, taste.vector, sortBy, classicPreviousOrder]
  );

  // Hand the baseline hook what these grids are showing, so the next vote's
  // "moved up N" is measured against the order the shopper can see.
  baseline.record({
    [BASELINE_AI]: personalisedAi.items.map((ranked) => ranked.product.canonicalId),
    [BASELINE_CLASSIC]: personalisedClassic.items.map((product) => product.id),
  });

  const classicTotalPages = Math.max(
    1,
    Math.ceil(personalisedClassic.items.length / RESULTS_PER_PAGE)
  );
  const classicPage = Math.min(currentPage, classicTotalPages);
  const classicPageItems = personalisedClassic.items.slice(
    (classicPage - 1) * RESULTS_PER_PAGE,
    classicPage * RESULTS_PER_PAGE
  );

  /**
   * What "track this search" snapshots: exactly the products the grid is
   * showing, in the grid's order — in AI mode the ranked products, otherwise
   * the classically ranked ones. Tracking a different set here than the shopper
   * is looking at would make the home row a claim about a search they never saw.
   */
  const trackableItems = aiState.aiEnabled
    ? personalisedAiProducts.map((entry) => entry.product)
    : personalisedClassic.items;

  // Pull-to-refresh reruns the current search instead of reloading the page,
  // so the grid, retailer status and counts all come back together.
  useRegisterRefresh(() => {
    if (!searchQuery) return;
    return runSearch(searchQuery, { sources: selectedSources, sort: sortBy });
  });

  return (
    <>
      {/* Header — search row + category rail. Both rows live in one sticky
          container so they stay pinned together while the page scrolls. */}
      <header className="sticky top-0 z-50 bg-white/90 dark:bg-[#131313]/90 backdrop-blur-xl backdrop-saturate-150 border-b border-gray-200/70 dark:border-[#2b2b2b] shadow-sm shadow-black/5 dark:shadow-black/40">
        {/* Row 1: logo, search, actions */}
        <div className="container mx-auto px-4 sm:px-6">
          <div className="flex h-16 items-center gap-3 md:gap-4">
            <Link
              href="/"
              className="flex shrink-0 items-center gap-2 transition-opacity hover:opacity-75 cursor-pointer"
            >
              <ShoppingBag size={24} className="text-blue-500 dark:text-blue-400" />
              <span className="hidden sm:block font-semibold text-lg text-gray-900 dark:text-white whitespace-nowrap">
                Emporika
              </span>
            </Link>

            {/* Always visible: the navbar is the app's single search surface. */}
            <div className="flex-1 min-w-0 max-w-2xl mx-auto">
              <SearchBar
                onSearch={handleSearch}
                isLoading={isLoading || aiState.isLoading}
                initialQuery={searchQuery}
              />
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <ThemeToggle />
            </div>
          </div>
        </div>

        {/* Row 2: horizontally scrolling category pills */}
        <div className="border-t border-gray-100 dark:border-white/5">
          <div className="container mx-auto px-4 sm:px-6 py-2">
            <CategoryPillRail />
          </div>
        </div>
      </header>

      {/* Main Content — extra bottom padding on mobile clears the floating dock */}
      <main className="container mx-auto px-4 sm:px-6 pt-6 pb-28 lg:pb-8 max-w-7xl">
        {/* Empty state: starts straight at the curated feeds */}
        {!searchQuery && !isLoading && !aiState.isLoading && (
          <>
            {/* Remembered searches come first: a shopper's own question beats
                the retailer's trending shelf. Renders nothing when empty. */}
            <TrackedSearches />

            <DealsCarousel />

            {POPULAR_CATEGORIES.map((category) => (
              <CategoryPopularCarousel key={category} category={category} limit={15} />
            ))}

            <CartSummarySection />
          </>
        )}

        {/* Show search results when user has searched */}
        {searchQuery && (
          <div className="flex flex-col lg:flex-row gap-6">
            {/* Desktop filters sidebar */}
            <aside className="hidden lg:block w-64 shrink-0">
              {/* Independently scrollable: the sidebar no longer inherits the
                  page height, so it scrolls without reaching the end of the
                  results column first. */}
              <div className="sticky top-32 h-[calc(100vh-9.5rem)]">
                <SearchFilters
                  products={filterFacetProducts}
                  filters={filters}
                  onChange={handleFiltersChange}
                  selectedSources={selectedSources}
                  onSourcesChange={handleSourcesChange}
                />
              </div>
            </aside>

            {/* Mobile filter drawer */}
            {isFiltersOpen && (
              <div className="fixed inset-0 z-50 lg:hidden">
                <div
                  className="absolute inset-0 bg-black/50"
                  onClick={() => setIsFiltersOpen(false)}
                />
                <div className="absolute inset-y-0 left-0 w-[23rem] max-w-[92vw] p-3">
                  <SearchFilters
                    products={filterFacetProducts}
                    filters={filters}
                    onChange={handleFiltersChange}
                    selectedSources={selectedSources}
                    onSourcesChange={handleSourcesChange}
                    onClose={() => setIsFiltersOpen(false)}
                  />
                </div>
              </div>
            )}

            {/* Results area */}
            <div className="flex-1 min-w-0">
              {searchQuery && aiState.webllmStatus.error && (
                <LocalAIErrorNotice message={aiState.webllmStatus.error} />
              )}
              {aiState.parsedQuery &&
                aiState.parsedQuery.query === searchQuery &&
                (aiState.parsedQuery.tool === 'search_products' ||
                  aiState.parsedQuery.tool === 'plan_shopping_search') && (
                  <QueryInterpretation
                    original={aiState.parsedQuery.query}
                    args={aiState.parsedQuery.arguments}
                    elapsedMs={aiState.parsedQuery.elapsedMs}
                    tool={aiState.parsedQuery.tool}
                    source={aiState.parsedQuery.source}
                  />
                )}
              {!isLoading && (
                <div className="mb-6">
                  {!aiState.aiEnabled && (
                    <div className="mb-4">
                      <ResultsHeader
                        query={searchQuery}
                        onQueryChange={(q) => handleSearch(q)}
                        itemCount={filteredProducts.length}
                        statuses={providerStatus}
                        merchants={merchantFacets.map((facet) => ({
                          name: facet.value,
                          count: facet.count,
                          ...(facet.domain ? { domain: facet.domain } : {}),
                        }))}
                        {...(aiState.streaming ? { streaming: true } : {})}
                        {...(taste.hasSignal
                          ? { tuned: { votes: taste.votes, onOpen: () => setTasteOpen(true) } }
                          : {})}
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <button
                      type="button"
                      onClick={() => setIsFiltersOpen(true)}
                      className="lg:hidden inline-flex items-center gap-2 rounded-full border border-gray-200 dark:border-[#4a4a4a] bg-white dark:bg-[#232323] px-3.5 py-1.5 text-[13px] font-medium text-gray-700 dark:text-gray-100 hover:border-gray-400 dark:hover:border-gray-400 transition-colors"
                    >
                      <SlidersHorizontal size={15} />
                      Filters
                      {activeFilterCount > 0 && (
                        <span className="ml-0.5 rounded-full bg-gray-900 dark:bg-white px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white dark:text-gray-900">
                          {activeFilterCount}
                        </span>
                      )}
                    </button>
                    <div className="ml-auto flex items-center gap-2">
                      <LocalAIButton
                        policy={aiState.localAI}
                        status={aiState.webllmStatus.status}
                        progress={aiState.webllmStatus.progress}
                        onEnable={enableLocalAI}
                      />
                      <TrackSearchButton
                        state={urlState}
                        items={trackableItems}
                        disabled={isLoading || aiState.isLoading}
                      />
                      <SortSelect value={sortBy} onChange={handleSortChange} />
                    </div>
                  </div>

                  <ActiveFilters filters={filters} onChange={handleFiltersChange} />

                  {/* Show shoe size filter for shoe-related searches */}
                  {isShoeSearch && (
                    <ShoeSizeFilter
                      onSizeSelect={(size) => {
                        setSelectedShoeSize(size);
                        setCurrentPage(1);
                      }}
                      selectedSize={selectedShoeSize}
                    />
                  )}

                  {/* Show clothing size filter for clothing-related searches */}
                  {isClothingSearch && (
                    <ClothingSizeFilter
                      onSizeSelect={(size) => {
                        setSelectedClothingSize(size);
                        setCurrentPage(1);
                      }}
                      selectedSize={selectedClothingSize}
                      clothingType={clothingType}
                    />
                  )}
                </div>
              )}

              {/* Per-retailer status used to sit here as a row of coloured pills;
                  it is now the second row of ResultsHeader, next to the query it
                  belongs to. */}

              {/* AI mode: show ranked intelligent results; otherwise classic grid */}
              {aiState.aiEnabled && aiState.response?.results && aiState.response.results.length > 0 ? (
                <div className="space-y-3">
                  <div className="mb-4">
                    <ResultsHeader
                      query={searchQuery}
                      onQueryChange={(q) => handleSearch(q)}
                      itemCount={personalisedAiProducts.length}
                      statuses={providerStatus}
                      merchants={merchantFacets.map((facet) => ({
                        name: facet.value,
                        count: facet.count,
                        ...(facet.domain ? { domain: facet.domain } : {}),
                      }))}
                      {...(aiState.streaming ? { streaming: true } : {})}
                      {...(taste.hasSignal
                        ? { tuned: { votes: taste.votes, onOpen: () => setTasteOpen(true) } }
                        : {})}
                    />
                  </div>

                  {aiState.streaming && (
                    <div className="flex items-center gap-2 text-xs text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg px-3 py-2 mb-1" role="status">
                      <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-purple-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-purple-500"></span>
                      </span>
                      Showing early results — still searching more retailers…
                    </div>
                  )}

                  {aiState.response.clarification && (
                    <ClarificationPrompt
                      field={aiState.response.clarification.field}
                      question={aiState.response.clarification.question}
                      reason={aiState.response.clarification.reason}
                      onDismiss={() => {}}
                    />
                  )}

                  {aiState.response.suggestionForNoResults && aiState.response.suggestionForNoResults.length > 0 && (
                    <div className="bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-xl p-4 mb-4">
                      <p className="text-sm text-blue-800 dark:text-blue-200 mb-2">Suggestions to find more results:</p>
                      <ul className="text-sm text-blue-700 dark:text-blue-300 list-disc pl-5 space-y-1">
                        {aiState.response.suggestionForNoResults.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Learning, made visible: a persistent entry point plus the
                      transient "what your vote just did" explanation. */}
                  <div className="flex flex-wrap items-start gap-2">
                    <PersonalisationBanner
                      movements={personalisedAi.movements}
                      hiddenCount={personalisedAi.hidden.length}
                      {...(personalisedAi.reason ? { reason: personalisedAi.reason } : {})}
                      onOpenProfile={() => setTasteOpen(true)}
                      className="flex-1"
                    />
                  </div>

                  {/* The general reason, stated once instead of on every card. */}
                  {personalisedAi.reason && (
                    <p className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-emerald-700 dark:text-emerald-300">
                      <Sparkles size={11} strokeWidth={2.4} />
                      {personalisedAi.reason}
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => setTasteOpen(true)}
                        className="underline underline-offset-2 hover:no-underline"
                      >
                        why
                      </button>
                    </p>
                  )}

                  {aiPersonalPageItems.length === 0 ? (
                    <p className="py-12 text-center text-sm text-gray-500 dark:text-gray-400">
                      {personalisedAi.hidden.length > 0
                        ? 'Everything here was hidden by your votes. Undo one, or clear your profile.'
                        : 'No results match your filters.'}
                    </p>
                  ) : (
                    <div className={RESULTS_GRID_CLASS} ref={gridRef}>
                      {aiPersonalPageItems.map(({ ranked, product }) => (
                        <ProductCard
                          key={ranked.product.canonicalId}
                          product={product}
                          rank={ranked.rank}
                          ranked={ranked}
                          movement={movementById.get(product.id)}
                          onClick={() => setSelectedProduct(product)}
                        />
                      ))}
                    </div>
                  )}

                  <Pagination
                    currentPage={aiPersonalPage}
                    totalPages={aiPersonalTotalPages}
                    totalItems={personalisedAiProducts.length}
                    pageSize={RESULTS_PER_PAGE}
                    onPageChange={setCurrentPage}
                  />
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Same learning surface as the AI path: classic results are
                      re-ranked from the same taste vector, so they must
                      explain themselves the same way. */}
                  <div className="flex flex-wrap items-start gap-2">
                    <PersonalisationBanner
                      movements={personalisedClassic.movements}
                      hiddenCount={personalisedClassic.hidden.length}
                      {...(personalisedClassic.reason ? { reason: personalisedClassic.reason } : {})}
                      onOpenProfile={() => setTasteOpen(true)}
                      className="flex-1"
                    />
                  </div>

                  {personalisedClassic.reason && (
                    <p className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-emerald-700 dark:text-emerald-300">
                      <Sparkles size={11} strokeWidth={2.4} />
                      {personalisedClassic.reason}
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => setTasteOpen(true)}
                        className="underline underline-offset-2 hover:no-underline"
                      >
                        why
                      </button>
                    </p>
                  )}

                  {classicPageItems.length === 0 && personalisedClassic.hidden.length > 0 ? (
                    <p className="py-12 text-center text-sm text-gray-500 dark:text-gray-400">
                      Everything here was hidden by your votes. Undo one, or clear your profile.
                    </p>
                  ) : (
                    <ProductGrid
                      products={classicPageItems}
                      isLoading={isLoading || aiState.isLoading}
                      movementById={movementById}
                      motionSignature={classicPageItems.map((product) => product.id).join('|')}
                    />
                  )}
                  <Pagination
                    currentPage={classicPage}
                    totalPages={classicTotalPages}
                    totalItems={personalisedClassic.items.length}
                    pageSize={RESULTS_PER_PAGE}
                    onPageChange={setCurrentPage}
                  />
                </div>
              )}
            </div>
          </div>
        )}

      </main>

      {/* Footer */}
      <footer className="bg-gray-100 dark:bg-[#0f0f0f] mt-20 py-12 border-t border-gray-200 dark:border-gray-800">
        <div className="container mx-auto px-6 text-center">
          <p className="text-gray-500 dark:text-gray-500 text-sm">
            © 2025 Emporika
          </p>
        </div>
      </footer>

      {/* PWA Install Prompt */}
      <PWAInstallPrompt />

      {/* What the learning actually is — inspectable and resettable. */}
      <TastePanel
        open={tasteOpen}
        onClose={() => setTasteOpen(false)}
        appliedReasons={[
          ...(personalisedAi.reason ? [personalisedAi.reason] : []),
          ...taste.summary.slice(0, 3).map((entry) =>
            entry.weight >= 0
              ? `Ranking ${entry.label} higher`
              : `Ranking ${entry.label} lower`
          ),
        ]}
      />

      {/* Product detail modal (AI cards) */}
      {selectedProduct && (
        <ProductModal
          key={selectedProduct.id}
          product={selectedProduct}
          isOpen={true}
          onClose={() => setSelectedProduct(null)}
        />
      )}
    </>
  );
}
