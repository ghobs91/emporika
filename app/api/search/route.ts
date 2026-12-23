import { NextRequest, NextResponse } from 'next/server';
import { walmartAPI } from '@/lib/walmart';
import { bestBuyAPI } from '@/lib/bestbuy';
import { ebayAPI } from '@/lib/ebay';
import { etsyAPI } from '@/lib/etsy';
import { amazonAPI } from '@/lib/amazon';
import { isLowesConfigured, lowesAPI } from '@/lib/lowes';
import {
  searchShopifyProducts,
  searchShopifyWithExternalMerchants,
  convertShopifyToUnified,
} from '@/lib/shopify';
import { WalmartSearchParams } from '@/types/walmart';
import { 
  UnifiedSearchResponse, 
  normalizeWalmartProduct, 
  normalizeBestBuyProduct, 
  normalizeEbayProduct,
  normalizeEtsyProduct,
  normalizeAmazonProduct,
  normalizeLowesProduct,
  UnifiedProduct,
  RetailerSource,
} from '@/types/unified';
import { searchRequestSchema } from '@/search/schemas';
import { withoutDisabledProviders } from '@/search/providers/availability';
import { executeSearch, executeSearchStream } from '@/search/orchestrator';
import { getProvider } from '@/search/providers/adapter';
import {
  countryFromHost,
  isCrossBorderMarketplaceHost,
  normalizeCountryCode,
} from '@/search/shipping';
import type { ProviderSearchResult } from '@/search/types';

const VALID_SORT_VALUES = ['relevance', 'price', 'title', 'bestseller', 'customerRating', 'new'] as const;
const VALID_ORDER_VALUES = ['ascending', 'descending'] as const;

type ValidSortValue = typeof VALID_SORT_VALUES[number];
type ValidOrderValue = typeof VALID_ORDER_VALUES[number];

function isValidSort(value: string | null): value is ValidSortValue {
  return value !== null && VALID_SORT_VALUES.includes(value as ValidSortValue);
}

function isValidOrder(value: string | null): value is ValidOrderValue {
  return value !== null && VALID_ORDER_VALUES.includes(value as ValidOrderValue);
}

function parseSources(param: string | null): RetailerSource[] {
  const valid: RetailerSource[] = [
    'walmart', 'bestbuy', 'target', 'ebay', 'shopify', 'etsy', 'amazon', 'lowes', 'backmarket',
  ];
  // Disabled retailers are never searched, even when a caller names them.
  const enabled = withoutDisabledProviders(valid);
  if (!param) {
    // Lowe's joins the default set only when its partner credentials exist:
    // an unconfigured provider would otherwise cost every legacy search a
    // guaranteed 401.
    return withoutDisabledProviders([
      'walmart', 'bestbuy', 'target', 'ebay', 'shopify', 'etsy', 'amazon',
      ...(isLowesConfigured() ? (['lowes'] as const) : []),
    ]);
  }
  const requested = param
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is RetailerSource => enabled.includes(s as RetailerSource));
  // A request that only names unavailable retailers falls back to the default
  // set rather than running zero providers.
  return requested.length > 0 ? requested : enabled;
}

function countryFromRequest(request: NextRequest, override?: string | null): string | undefined {
  const explicit = normalizeCountryCode(override);
  if (explicit) return explicit;
  for (const header of ['x-vercel-ip-country', 'cf-ipcountry', 'x-country-code']) {
    const country = normalizeCountryCode(request.headers.get(header));
    if (country) return country;
  }
  const acceptLanguage = request.headers.get('accept-language');
  if (acceptLanguage) {
    for (const part of acceptLanguage.split(',')) {
      const locale = part.trim().split(';')[0]?.trim();
      if (!locale) continue;
      const segments = locale.split(/[-_]/);
      if (segments.length > 1) {
        const country = normalizeCountryCode(segments[segments.length - 1]);
        if (country) return country;
      }
    }
  }
  return undefined;
}

// ── POST: Intelligent natural-language search with planning ────────────

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = searchRequestSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          status: 'error',
          error: 'Invalid request',
          details: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`),
        },
        { status: 400 }
      );
    }

    // A browser normally sends its resolved locality in the body. Direct
    // callers do not, so fall back to the country the edge saw (or locale),
    // never to an assumption that everyone shops from the US.
    const searchRequest = parsed.data.destination
      ? parsed.data
      : (() => {
          const country = countryFromRequest(request);
          return country ? { ...parsed.data, destination: { country } } : parsed.data;
        })();

    const wantsStream = request.nextUrl.searchParams.get('stream') === '1';
    if (wantsStream) {
      return streamSearch(searchRequest);
    }

    const result = await executeSearch(searchRequest);

    if (result.status === 'error') {
      return NextResponse.json(result, { status: 502 });
    }

    return NextResponse.json(result);
  } catch (error) {
    console.error('Intelligent search API error:', error);
    return NextResponse.json(
      {
        status: 'error',
        error: 'Search failed',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}

/**
 * SSE delivery for ?stream=1. Unexpected throws close the stream without a
 * `final` event — clients treat that as "fall back to batched POST".
 */
async function streamSearch(validated: Parameters<typeof executeSearch>[0]) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        await executeSearchStream(validated, (e) => {
          if (e.type === 'provider') {
            send('provider', {
              providerId: e.providerId,
              resultCount: e.resultCount,
              partial: e.partial,
            });
          } else if (e.type === 'partial') {
            send('partial', {
              results: e.results,
              providersDone: e.providersDone,
              providersPending: e.providersPending,
              totalCandidates: e.totalCandidates,
            });
          } else {
            send('final', e.response);
          }
        });
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}

// ── GET: Simple keyword-based search (backward compatible) ──────────────

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const query = searchParams.get('query');

    if (!query) {
      return NextResponse.json(
        { error: 'Query parameter is required' },
        { status: 400 }
      );
    }

    const sources = parseSources(searchParams.get('sources'));
    const numItems = searchParams.get('numItems') ? parseInt(searchParams.get('numItems')!) : 120;
    // Each source should return at least 20 items so we get meaningful results
    // regardless of how many sources are selected.
    const itemsPerSource = Math.max(20, Math.ceil(numItems / Math.max(sources.length, 1)));
    
    // Get Target-specific parameters
    const targetStoreId = searchParams.get('targetStoreId');
    const targetZip = searchParams.get('targetZip');
    const destinationCountry = countryFromRequest(request, searchParams.get('country')) ?? 'US';
    const destinationPostal = searchParams.get('postalCode') || targetZip || undefined;

    const sortParam = searchParams.get('sort');
    const orderParam = searchParams.get('order');

    const walmartParams: WalmartSearchParams = {
      query,
      sort: isValidSort(sortParam) ? sortParam : 'relevance',
      order: isValidOrder(orderParam) ? orderParam : undefined,
      start: searchParams.get('start') ? parseInt(searchParams.get('start')!) : undefined,
      numItems: itemsPerSource,
      categoryId: searchParams.get('categoryId') || undefined,
    };

    // Build fetch promises only for selected sources
    const fetchers: Promise<SettledResult>[] = [];

    const walmartPromise = sources.includes('walmart')
      ? walmartAPI.searchProducts(walmartParams)
      : Promise.resolve(null);
    fetchers.push(walmartPromise);

    const bestBuyPromise = sources.includes('bestbuy')
      ? bestBuyAPI.searchProducts({ query, pageSize: itemsPerSource })
      : Promise.resolve(null);
    fetchers.push(bestBuyPromise);

    // Target is served from our own catalog index, never from Redsky:
    // redsky.target.com answers every server request with a PerimeterX 435 (see
    // lib/target-catalog.ts). Going through the adapter also means a missing
    // backend reports `index_unavailable` instead of surfacing that raw 435.
    const targetPromise = sources.includes('target')
      ? getProvider('target').search({
          requestId: `legacy-${query}-target`,
          query,
          resultLimit: itemsPerSource,
        })
      : Promise.resolve(null);
    fetchers.push(targetPromise);

    const ebayPromise = sources.includes('ebay')
      ? ebayAPI.searchProducts({ 
          q: query, 
          limit: itemsPerSource,
          fieldgroups: 'EXTENDED',
        })
      : Promise.resolve(null);
    fetchers.push(ebayPromise);

    // Etsy is one of the few server-reachable retailers: its Open API v3 takes
    // a single `x-api-key` header and has no edge bot manager. The client does
    // two calls (search + image hydration) and degrades to image-less listings
    // if hydration fails.
    const etsyPromise = sources.includes('etsy')
      ? etsyAPI.search({ keywords: query, limit: itemsPerSource })
      : Promise.resolve(null);
    fetchers.push(etsyPromise);

    // Amazon's Product Advertising API: SigV4-signed POST, ten items per call.
    // `itemsPerSource` is clamped inside the client, so a large page size simply
    // returns the maximum Amazon will give in one request.
    const amazonPromise = sources.includes('amazon')
      ? amazonAPI.searchItems({ keywords: query, itemCount: itemsPerSource })
      : Promise.resolve(null);
    fetchers.push(amazonPromise);

    // Lowe's Product Catalog API: one `GET /search/items` per search, partner
    // token plus `X-Partner-Id`. Gated on credentials so an unapproved partner
    // does not turn every legacy search into a 401 in the source panel.
    const lowesPromise =
      sources.includes('lowes') && isLowesConfigured()
        ? lowesAPI.searchItems({ searchTerms: query, maxResults: itemsPerSource })
        : Promise.resolve(null);
    fetchers.push(lowesPromise);

    const shopifyPromise = sources.includes('shopify')
      ? searchShopifyWithExternalMerchants({
          query,
          // Brands that don't sell on Shopify join the Shopify slice; their
          // offers link to the brand's own product page.
          pagination: { limit: itemsPerSource },
          filters: {
            ships_to: {
              country: destinationCountry,
              ...(destinationPostal ? { postal_code: destinationPostal } : {}),
            },
            available: true,
          },
        })
      : Promise.resolve(null);
    fetchers.push(shopifyPromise);

    const [walmartResult, bestBuyResult, targetResult, ebayResult, etsyResult, amazonResult, lowesResult, shopifyResult] =
      await Promise.allSettled(fetchers);

    const unifiedProducts: UnifiedProduct[] = [];
    const sources_: UnifiedSearchResponse['sources'] = {};

    // Process Walmart results
    if (sources.includes('walmart')) {
      const result = walmartResult as PromiseSettledResult<Awaited<ReturnType<typeof walmartAPI.searchProducts>>>;
      if (result.status === 'fulfilled' && result.value) {
        const products = result.value.items?.map(normalizeWalmartProduct) || [];
        unifiedProducts.push(...products);
        sources_.walmart = { count: products.length };
      } else {
        console.error('Walmart API error:', result.status === 'rejected' ? result.reason : 'null result');
        sources_.walmart = { count: 0, error: result.status === 'rejected' ? result.reason?.message : 'Failed to fetch from Walmart' };
      }
    }

    // Process Best Buy results
    if (sources.includes('bestbuy')) {
      const result = bestBuyResult as PromiseSettledResult<Awaited<ReturnType<typeof bestBuyAPI.searchProducts>>>;
      if (result.status === 'fulfilled' && result.value) {
        const products = result.value.products?.map(normalizeBestBuyProduct) || [];
        unifiedProducts.push(...products);
        sources_.bestbuy = { count: products.length };
      } else {
        console.error('Best Buy API error:', result.status === 'rejected' ? result.reason : 'null result');
        sources_.bestbuy = { count: 0, error: result.status === 'rejected' ? result.reason?.message : 'Failed to fetch from Best Buy' };
      }
    }

    // Process Target results
    if (sources.includes('target')) {
      const result = targetResult as PromiseSettledResult<ProviderSearchResult | null>;
      if (result.status === 'fulfilled' && result.value) {
        const value = result.value;
        const products: UnifiedProduct[] = value.products.map((candidate) => ({
          id: candidate.providerProductId,
          name: candidate.title,
          // Target's published catalog carries no price. Absent rather than 0,
          // so ProductCard renders "—" instead of a fabricated $0.00.
          price: candidate.price?.amount,
          image: candidate.imageUrls?.[0] ?? '',
          productUrl: candidate.productUrl ?? '',
          source: 'target',
        }));
        unifiedProducts.push(...products);
        if (value.unavailable) {
          sources_.target = { count: 0, error: value.unavailable.detail };
        } else if (products.length === 0 && value.warnings.length > 0) {
          // e.g. a precomputed-vocabulary coverage gap: say so instead of
          // letting "no results" imply Target has no matching products.
          sources_.target = { count: 0, error: value.warnings[0] };
        } else {
          sources_.target = { count: products.length };
        }
      } else {
        console.error('Target search error:', result.status === 'rejected' ? result.reason : 'null result');
        sources_.target = { count: 0, error: result.status === 'rejected' ? result.reason?.message : 'Failed to search Target' };
      }
    }

    // Process eBay results
    if (sources.includes('ebay')) {
      const result = ebayResult as PromiseSettledResult<Awaited<ReturnType<typeof ebayAPI.searchProducts>>>;
      if (result.status === 'fulfilled' && result.value) {
        const products = result.value.itemSummaries?.map(normalizeEbayProduct) || [];
        unifiedProducts.push(...products);
        sources_.ebay = { count: products.length };
      } else {
        console.error('eBay API error:', result.status === 'rejected' ? result.reason : 'null result');
        sources_.ebay = { count: 0, error: result.status === 'rejected' ? result.reason?.message : 'Failed to fetch from eBay' };
      }
    }

    // Process Etsy results
    if (sources.includes('etsy')) {
      const result = etsyResult as PromiseSettledResult<Awaited<ReturnType<typeof etsyAPI.search>>>;
      if (result.status === 'fulfilled' && result.value) {
        const products = result.value.listings.map(normalizeEtsyProduct);
        unifiedProducts.push(...products);
        sources_.etsy = { count: products.length };
        if (result.value.hydrationError) {
          console.warn('Etsy image hydration failed:', result.value.hydrationError);
        }
      } else {
        console.error('Etsy API error:', result.status === 'rejected' ? result.reason : 'null result');
        sources_.etsy = { count: 0, error: result.status === 'rejected' ? result.reason?.message : 'Failed to fetch from Etsy' };
      }
    }

    // Process Amazon results
    if (sources.includes('amazon')) {
      const result = amazonResult as PromiseSettledResult<Awaited<ReturnType<typeof amazonAPI.searchItems>>>;
      if (result.status === 'fulfilled' && result.value) {
        const products = result.value.items.map(normalizeAmazonProduct);
        unifiedProducts.push(...products);
        sources_.amazon = { count: products.length };
        if (result.value.errors.length > 0) {
          console.warn('Amazon partial errors:', result.value.errors);
        }
      } else {
        console.error('Amazon API error:', result.status === 'rejected' ? result.reason : 'null result');
        sources_.amazon = { count: 0, error: result.status === 'rejected' ? result.reason?.message : 'Failed to fetch from Amazon' };
      }
    }

    // Process Shopify results
    if (sources.includes('shopify')) {
      const result = shopifyResult as PromiseSettledResult<Awaited<ReturnType<typeof searchShopifyProducts>>>;
      if (result.status === 'fulfilled' && result.value) {
        const filtered = (result.value.products || []).filter((product) => {
          const variant = product.variants?.[0];
          const seller = variant?.seller;
          const productUrl = variant?.url ?? product.url;
          if (
            isCrossBorderMarketplaceHost(seller?.domain, destinationCountry) ||
            isCrossBorderMarketplaceHost(productUrl, destinationCountry)
          ) {
            return false;
          }
          const origin =
            countryFromHost(productUrl) ??
            countryFromHost(seller?.domain ?? seller?.url ?? seller?.name);
          return !origin || origin === destinationCountry;
        });
        const products = convertShopifyToUnified(filtered);
        unifiedProducts.push(...products);
        sources_.shopify = { count: products.length };
      } else {
        console.error('Shopify API error:', result.status === 'rejected' ? result.reason : 'null result');
        sources_.shopify = { count: 0, error: result.status === 'rejected' ? result.reason?.message : 'Failed to fetch from Shopify' };
      }
    }

    // Process Lowe's results
    if (sources.includes('lowes') && isLowesConfigured()) {
      const result = lowesResult as PromiseSettledResult<Awaited<ReturnType<typeof lowesAPI.searchItems>>>;
      if (result.status === 'fulfilled' && result.value) {
        const products = result.value.items.map(normalizeLowesProduct);
        unifiedProducts.push(...products);
        sources_.lowes = { count: products.length };
        if (result.value.warnings.length > 0) {
          console.warn("Lowe's partial read:", result.value.warnings);
        }
      } else {
        console.error(
          "Lowe's API error:",
          result.status === 'rejected' ? result.reason : 'null result'
        );
        sources_.lowes = {
          count: 0,
          error:
            result.status === 'rejected'
              ? result.reason?.message
              : "Failed to fetch from Lowe's",
        };
      }
    }

    // Interleave products from different sources for better UX
    const interleavedProducts = interleaveProducts(unifiedProducts);

    const response: UnifiedSearchResponse = {
      query,
      totalResults: unifiedProducts.length,
      items: interleavedProducts,
      sources: sources_,
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error('Search API error:', error);
    return NextResponse.json(
      { error: 'Failed to search products', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    );
  }
}

// Helper type for the settled results
type SettledResult = unknown;

// Interleave products from different sources
function interleaveProducts(products: UnifiedProduct[]): UnifiedProduct[] {
  const sourceBuckets: Record<RetailerSource, UnifiedProduct[]> = {
    walmart: products.filter(p => p.source === 'walmart'),
    bestbuy: products.filter(p => p.source === 'bestbuy'),
    target: products.filter(p => p.source === 'target'),
    ebay: products.filter(p => p.source === 'ebay'),
    shopify: products.filter(p => p.source === 'shopify'),
    etsy: products.filter(p => p.source === 'etsy'),
    amazon: products.filter(p => p.source === 'amazon'),
    lowes: products.filter(p => p.source === 'lowes'),
    backmarket: products.filter(p => p.source === 'backmarket'),
    // Never produced by search — the deals feed is its only entry point.
    slickdeals: products.filter(p => p.source === 'slickdeals'),
  };
  
  const sources: RetailerSource[] = [
    'walmart', 'bestbuy', 'target', 'ebay', 'shopify', 'etsy', 'amazon', 'lowes', 'backmarket',
  ];
  const result: UnifiedProduct[] = [];
  const maxLength = Math.max(...sources.map(s => sourceBuckets[s].length));
  
  for (let i = 0; i < maxLength; i++) {
    for (const source of sources) {
      if (i < sourceBuckets[source].length) {
        result.push(sourceBuckets[source][i]);
      }
    }
  }
  
  return result;
}
