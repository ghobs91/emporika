import { NextResponse } from 'next/server';
import {
  CATEGORY_POPULAR_DEFAULT_LIMIT,
  fetchCategoryPopular,
  normalizeCategoryPopularLimit,
} from '@/search/category-popular';
import {
  POPULAR_CATEGORIES,
  isPopularCategory,
  type PopularCategory,
} from '@/types/categories';
import type { PopularItem, PopularSourceStatus } from '@/types/popular';

/**
 * Per-category popular feed for the home carousels (limit=15 by default) and
 * the full category pages (limit=60). Each request asks the retailers that
 * sell that category for ranked items — Best Buy, Walmart and eBay on the
 * four common shelves (all but Best Buy on the three extra shelves), plus
 * Shopify's taxonomy-filtered review-ranked picks — and merges them with the
 * same deterministic rules as /api/popular. Retailer order is preserved; the
 * Shopify pool is ranked locally before merging.
 */

export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 5 * 60 * 1000;

interface CategoryPopularPayload {
  category: PopularCategory;
  items: PopularItem[];
  count: number;
  sources: PopularSourceStatus[];
}

const cache = new Map<string, { at: number; payload: CategoryPopularPayload }>();

export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawCategory = url.searchParams.get('category') ?? '';
  if (!isPopularCategory(rawCategory)) {
    return NextResponse.json(
      {
        items: [],
        count: 0,
        sources: [],
        error: `Unknown or unsupported category. Supported: ${POPULAR_CATEGORIES.join(', ')}`,
      },
      { status: 400 }
    );
  }

  const rawLimit = url.searchParams.get('limit');
  const limit = rawLimit === null
    ? CATEGORY_POPULAR_DEFAULT_LIMIT
    : normalizeCategoryPopularLimit(Number(rawLimit));
  const cacheKey = `${rawCategory}:${limit}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return NextResponse.json({ ...cached.payload, cached: true });
  }

  try {
    const { items, sources } = await fetchCategoryPopular(rawCategory, limit);
    const payload: CategoryPopularPayload = {
      category: rawCategory,
      items,
      count: items.length,
      sources,
    };

    // Only pin a non-empty feed, so a transient outage does not cache an
    // empty carousel for the whole TTL.
    if (items.length > 0) cache.set(cacheKey, { at: Date.now(), payload });

    return NextResponse.json(payload);
  } catch (error) {
    console.error('Category popular API error:', error);
    return NextResponse.json(
      {
        category: rawCategory,
        items: [],
        count: 0,
        sources: [],
        error: 'Failed to load category popular items',
      },
      { status: 200 }
    );
  }
}
