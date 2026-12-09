import { NextRequest, NextResponse } from 'next/server';
import { classifyProductType } from '@/search/product-type';
import { walmartAPI } from '@/lib/walmart';
import { bestBuyAPI } from '@/lib/bestbuy';
import { ebayAPI } from '@/lib/ebay';
import { costcoAPI } from '@/lib/costco';
import { etsyAPI } from '@/lib/etsy';
import { amazonAPI } from '@/lib/amazon';
import { isLowesConfigured, lowesAPI } from '@/lib/lowes';
import {
  searchShopifyProducts,
  searchShopifyWithExternalMerchants,
  convertShopifyToUnified,
} from '@/lib/shopify';
import { SHOPIFY_SOURCES_MERCHANTS_ONLY } from '@/types/shopify';
import {
  normalizeWalmartProduct,
  normalizeBestBuyProduct,
  normalizeEbayProduct,
  normalizeCostcoProduct,
  normalizeEtsyProduct,
  normalizeAmazonProduct,
  normalizeLowesProduct,
  UnifiedProduct,
  RetailerSource,
} from '@/types/unified';
import type { ProductCategory } from '@/types/categories';
import { categorizeProduct } from '@/lib/categorize-product';
import { loadCovisitationSnapshot } from '@/search/recommendations/store';
import { recommendFromSnapshot } from '@/search/recommendations/covisitation';

/**
 * Curated browse feed behind the /explore page.
 *
 * Unlike /api/search (which needs a shopper query), this fans out a small set
 * of category queries to the requested retailer(s), so a retailer-only or
 * category-only explore page has something meaningful to show. If `source` is
 * omitted every retailer is queried; if `merchant`/`merchantDomain` are given
 * the results are narrowed to that Shopify storefront.
 */

export const runtime = 'nodejs';
export const maxDuration = 60;

// Target is disabled — see search/providers/availability.ts.
const ALL_SOURCES: RetailerSource[] = ['walmart', 'bestbuy', 'ebay', 'costco', 'shopify', 'etsy', 'amazon', 'lowes'];
/**
 * Sources the feed will actually query:
 *
 * Lowe's is credential-gated, so listing it unconditionally would make every
 * explore page pay a guaranteed 401 until partner approval lands.
 */
const ENABLED_SOURCES = ALL_SOURCES.filter(
  (source) => source !== 'lowes' || isLowesConfigured()
);
const VALID_CATEGORIES: ProductCategory[] = ['electronics', 'home', 'fashion', 'sports', 'toys', 'all'];
const MAX_RESULTS = 60;
const QUERIES_PER_SOURCE = 3;

const CATEGORY_QUERIES: Record<ProductCategory, string[]> = {
  electronics: ['headphones', 'laptop', 'smart tv', 'tablet', 'gaming console'],
  home: ['kitchen', 'home decor', 'furniture', 'vacuum', 'coffee maker'],
  fashion: ['shoes', 'sneakers', 'jacket', 'handbag', 'sunglasses'],
  sports: ['fitness', 'running shoes', 'yoga mat', 'bike', 'camping gear'],
  toys: ['toys', 'lego', 'board games', 'action figures', 'puzzles'],
  all: ['headphones', 'kitchen', 'shoes', 'fitness', 'toys', 'home decor'],
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms)),
  ]);
}

function parseSource(param: string | null): RetailerSource | undefined {
  if (!param) return undefined;
  const normalized = param.trim().toLowerCase();
  return ALL_SOURCES.includes(normalized as RetailerSource)
    ? (normalized as RetailerSource)
    : undefined;
}

function parseCategory(param: string | null): ProductCategory | undefined {
  if (!param) return undefined;
  const normalized = param.trim().toLowerCase();
  return VALID_CATEGORIES.includes(normalized as ProductCategory)
    ? (normalized as ProductCategory)
    : undefined;
}

interface SourceParams {
  source: RetailerSource;
  queries: string[];
  merchantDomain?: string;
}

async function fetchFromSource({ source, queries, merchantDomain }: SourceParams): Promise<UnifiedProduct[]> {
  switch (source) {
    case 'walmart': {
      const results = await Promise.allSettled(
        queries.map((query) =>
          withTimeout(walmartAPI.searchProducts({ query, numItems: 24, sort: 'bestseller' }), 15000)
        )
      );
      return results.flatMap((result) =>
        result.status === 'fulfilled'
          ? (result.value.items || []).map(normalizeWalmartProduct)
          : []
      );
    }
    case 'bestbuy': {
      const results = await Promise.allSettled(
        queries.map((query) => withTimeout(bestBuyAPI.searchProducts({ query, pageSize: 24 }), 15000))
      );
      return results.flatMap((result) =>
        result.status === 'fulfilled'
          ? (result.value.products || []).map(normalizeBestBuyProduct)
          : []
      );
    }
    case 'ebay': {
      const results = await Promise.allSettled(
        queries.map((query) =>
          withTimeout(ebayAPI.searchProducts({ q: query, limit: 24, fieldgroups: 'EXTENDED' }), 15000)
        )
      );
      return results.flatMap((result) =>
        result.status === 'fulfilled'
          ? (result.value.itemSummaries || []).map(normalizeEbayProduct)
          : []
      );
    }
    case 'costco': {
      const results = await Promise.allSettled(
        queries.map((query) => withTimeout(costcoAPI.searchProducts({ query, rows: 24 }), 15000))
      );
      return results.flatMap((result) =>
        result.status === 'fulfilled'
          ? (result.value.response?.docs || []).map(normalizeCostcoProduct)
          : []
      );
    }
    case 'etsy': {
      const results = await Promise.allSettled(
        queries.map((query) => withTimeout(etsyAPI.search({ keywords: query, limit: 24 }), 15000))
      );
      return results.flatMap((result) =>
        result.status === 'fulfilled'
          ? result.value.listings.map(normalizeEtsyProduct)
          : []
      );
    }
    case 'amazon': {
      const results = await Promise.allSettled(
        queries.map((query) =>
          withTimeout(amazonAPI.searchItems({ keywords: query, itemCount: 10 }), 15000)
        )
      );
      return results.flatMap((result) =>
        result.status === 'fulfilled' ? result.value.items.map(normalizeAmazonProduct) : []
      );
    }
    case 'lowes': {
      if (!isLowesConfigured()) return [];
      const results = await Promise.allSettled(
        queries.map((query) =>
          withTimeout(lowesAPI.searchItems({ searchTerms: query, maxResults: 24 }), 15000)
        )
      );
      return results.flatMap((result) =>
        result.status === 'fulfilled' ? result.value.items.map(normalizeLowesProduct) : []
      );
    }
    case 'shopify': {
      const runSearch = (query: string, shops?: string[]) =>
        shops
          ? // A merchant-scoped search names a Shopify shop, so it stays on
            // the merchant catalog — an external brand has no shop to match.
            searchShopifyProducts({
              query,
              sources: SHOPIFY_SOURCES_MERCHANTS_ONLY,
              filters: { ships_to: { country: 'US' }, available: true, shops },
              pagination: { limit: 50 },
              context: { address_country: 'US' },
            })
          : // Discovery also covers brands that don't sell on Shopify.
            searchShopifyWithExternalMerchants({
              query,
              filters: { ships_to: { country: 'US' }, available: true },
              pagination: { limit: 50 },
              context: { address_country: 'US' },
            });

      const results = await Promise.allSettled(
        queries.map(async (query) => {
          if (merchantDomain) {
            try {
              const scoped = await withTimeout(runSearch(query, [merchantDomain]), 15000);
              if (scoped?.products?.length) return convertShopifyToUnified(scoped.products);
            } catch {
              // Fall through to the unscoped search below.
            }
          }
          try {
            const global = await withTimeout(runSearch(query), 15000);
            return convertShopifyToUnified(global?.products ?? []);
          } catch {
            return [] as UnifiedProduct[];
          }
        })
      );
      return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    }
    default:
      return [];
  }
}

function titleKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 1)
    .slice(0, 5)
    .join(' ');
}

function dedupe(products: UnifiedProduct[]): UnifiedProduct[] {
  const seenIds = new Set<string>();
  const seenTitles = new Set<string>();
  const out: UnifiedProduct[] = [];
  for (const product of products) {
    if (seenIds.has(product.id)) continue;
    const key = titleKey(product.name);
    if (key && seenTitles.has(key)) continue;
    seenIds.add(product.id);
    if (key) seenTitles.add(key);
    out.push(product);
  }
  return out;
}

function interleaveBySource(products: UnifiedProduct[]): UnifiedProduct[] {
  const buckets = new Map<string, UnifiedProduct[]>();
  for (const product of products) {
    const bucket = buckets.get(product.source) ?? [];
    bucket.push(product);
    buckets.set(product.source, bucket);
  }
  const keys = [...buckets.keys()];
  const out: UnifiedProduct[] = [];
  for (let i = 0; out.length < products.length; i++) {
    let pushed = false;
    for (const key of keys) {
      const bucket = buckets.get(key)!;
      if (i < bucket.length) {
        out.push(bucket[i]);
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  return out;
}

/**
 * No single product type may fill more than a third of the shelf.
 *
 * The category queries are not equally productive: "headphones" returns dozens
 * of overlapping listings from four retailers while "gaming console" returns a
 * handful. One type filling the whole page is the complement of one *query*
 * filling the whole page, and it is the difference between a shelf and a
 * keyword search. Trimmed items are dropped rather than delayed — the shelf
 * gets shorter rather than lying about what it covers.
 */
function capByProductType(products: UnifiedProduct[], limit: number): UnifiedProduct[] {
  const max_per_type = Math.max(4, Math.ceil(limit / 3));
  const counts = new Map<string, number>();
  return products.filter((product) => {
    const { type } = classifyProductType({
      name: product.name,
      ...(product.category ? { category: product.category } : {}),
    });
    const used = counts.get(type) ?? 0;
    if (used >= max_per_type) return false;
    counts.set(type, used + 1);
    return true;
  });
}

/**
 * Round-robin across product *types*. Grouping by category still stacks a
 * shelf — every headphone shares one category, so the page opens with a wall of
 * them even when laptops were fetched. Types are the unit a shopper perceives,
 * so they are the unit the shelf alternates on.
 */
function interleaveByType(products: UnifiedProduct[]): UnifiedProduct[] {
  const buckets = new Map<string, UnifiedProduct[]>();
  for (const product of products) {
    const { type } = classifyProductType({
      name: product.name,
      ...(product.category ? { category: product.category } : {}),
    });
    const bucket = buckets.get(type) ?? [];
    bucket.push(product);
    buckets.set(type, bucket);
  }
  const types = [...buckets.keys()];
  const out: UnifiedProduct[] = [];
  for (let round = 0; out.length < products.length; round++) {
    let pushed = false;
    for (const type of types) {
      const bucket = buckets.get(type)!;
      const next = bucket[round];
      if (next) {
        out.push(next);
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  return out;
}

/**
 * Round-robin across inferred product categories. A retailer-only browse
 * otherwise front-loads whichever category query happened to return first
 * (e.g. a wall of earbuds), so this mixes product types while preserving the
 * relative order within each category.
 */
function diversifyByCategory(products: UnifiedProduct[]): UnifiedProduct[] {
  const buckets = new Map<string, UnifiedProduct[]>();
  for (const product of products) {
    const category = categorizeProduct(product);
    const bucket = buckets.get(category) ?? [];
    bucket.push(product);
    buckets.set(category, bucket);
  }
  const keys = [...buckets.keys()];
  const out: UnifiedProduct[] = [];
  for (let i = 0; out.length < products.length; i++) {
    let pushed = false;
    for (const key of keys) {
      const bucket = buckets.get(key)!;
      if (i < bucket.length) {
        out.push(bucket[i]);
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  return out;
}

/**
 * Co-visitation boost: products in this shelf that the session's own seeds
 * tend to be viewed alongside. Only reorders items already fetched — the model
 * never injects a product the retailer query did not return, which is what
 * keeps an explore shelf on-topic.
 *
 * Long-term taste is applied in the browser instead (lib/taste/rerank.ts), so a
 * vote re-orders the shelf instantly and the affinity is never applied twice:
 * the server owns session context, the client owns the signed profile.
 */
async function applyCovisitation(
  products: UnifiedProduct[],
  seeds: readonly string[]
): Promise<{ products: UnifiedProduct[]; becauseYouViewed?: string }> {
  if (seeds.length === 0 || products.length === 0) return { products };
  try {
    const snapshot = await loadCovisitationSnapshot();
    if (!snapshot) return { products };
    const recommendations = recommendFromSnapshot(snapshot, { seeds, limit: 40 });
    if (recommendations.length === 0) return { products };

    const score = new Map<string, number>();
    recommendations.forEach((recommendation, index) => {
      score.set(recommendation.id, recommendations.length - index);
    });

    const boosted = products
      .map((product, index) => ({ product, index, boost: score.get(product.id) ?? 0 }))
      .sort((a, b) => {
        if (b.boost !== a.boost) return b.boost - a.boost;
        return a.index - b.index;
      })
      .map((entry) => entry.product);

    const seedMeta = seeds
      .map((id) => snapshot.items[id]?.meta?.name)
      .find((name): name is string => Boolean(name));

    return {
      products: boosted,
      ...(seedMeta ? { becauseYouViewed: seedMeta } : {}),
    };
  } catch (error) {
    console.warn('Explore co-visitation skipped:', error);
    return { products };
  }
}

/** Seeds arrive comma-separated; garbage is ignored rather than rejected. */
function parseSeeds(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((seed) => seed.trim())
    .filter((seed) => seed.length > 0 && seed.length <= 200)
    .slice(0, 12);
}

export async function GET(request: NextRequest) {  const searchParams = request.nextUrl.searchParams;
  const source = parseSource(searchParams.get('source'));
  const category = parseCategory(searchParams.get('category'));
  const merchant = searchParams.get('merchant')?.trim() || undefined;
  const merchantDomain = searchParams.get('merchantDomain')?.trim() || undefined;
  const query = searchParams.get('q')?.trim() || undefined;
  const seeds = parseSeeds(searchParams.get('seeds'));

  const queries = (
    query ? [query] : CATEGORY_QUERIES[category ?? 'all']
  ).slice(0, source ? 3 : QUERIES_PER_SOURCE);
  const sources = source ? [source] : ENABLED_SOURCES;

  try {
    const results = await Promise.all(
      sources.map((s) =>
        fetchFromSource({ source: s, queries, merchantDomain: s === 'shopify' ? merchantDomain : undefined })
      )
    );

    let products = results.flat();
    if (source) products = products.filter((product) => product.source === source);

    if (merchant || merchantDomain) {
      const merchantLower = merchant?.toLowerCase();
      const domainLower = merchantDomain?.toLowerCase();
      products = products.filter((product) => {
        if (product.source !== 'shopify') return false;
        const nameMatch = !!merchantLower && product.sellerName?.toLowerCase().includes(merchantLower);
        const domainMatch = !!domainLower && product.sellerDomain?.toLowerCase() === domainLower;
        return nameMatch || domainMatch;
      });
    }

    products = interleaveByType(
      capByProductType(diversifyByCategory(interleaveBySource(dedupe(products))), MAX_RESULTS)
    ).slice(0, MAX_RESULTS);

    // Session context: what this shopper just looked at, via co-visitation.
    const covisited = await applyCovisitation(products, seeds);
    products = covisited.products;

    return NextResponse.json({
      products,
      count: products.length,
      source,
      category: category ?? 'all',
      merchant,
      // Provenance, so the surface can say why the shelf is ordered this way
      // instead of personalising silently.
      personalisation: {
        applied: Boolean(covisited.becauseYouViewed),
        seeds: seeds.length,
        ...(covisited.becauseYouViewed
          ? { becauseYouViewed: covisited.becauseYouViewed }
          : {}),
      },
    });
  } catch (error) {
    console.error('Explore API error:', error);
    return NextResponse.json(
      { products: [], count: 0, error: 'Failed to load products' },
      { status: 200 }
    );
  }
}
