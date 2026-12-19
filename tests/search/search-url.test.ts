// ── Search URL contract ────────────────────────────────────────────────
// `/search/results` carries the whole search state in its query string. The
// parsed filters feed the same `ProductFilters` the sidebar writes, so the
// round-trip has to be exact: a shared link must reproduce the view, and a
// hand-edited URL must never crash the result set.

import { describe, it, expect } from 'vitest';
import { withoutDisabledProviders } from '@/search/providers/availability';
import {
  SEARCH_RESULTS_PATH,
  RETAILER_SOURCES,
  buildSearchQueryString,
  buildSearchUrl,
  parseSearchParams,
  type SearchUrlState,
} from '@/lib/search-url';

/** Parse a full href the way the app does (`useSearchParams` → URLSearchParams). */
function parse(href: string) {
  return parseSearchParams(new URLSearchParams(href.split('?')[1] ?? ''));
}

/** Disabled retailers are never selectable, so they are not part of "all". */
const ENABLED_SOURCES = withoutDisabledProviders([...RETAILER_SOURCES]);

const DEFAULT_STATE: SearchUrlState = {
  query: '',
  filters: {},
  sources: [...RETAILER_SOURCES],
  sort: 'relevance',
};

describe('parseSearchParams', () => {
  it('reads the example URL from the spec', () => {
    const state = parse('/search/results?query=mac%20mini&inStock=true&maxPrice=990');

    expect(state.query).toBe('mac mini');
    expect(state.filters).toEqual({ availableOnline: true, maxPrice: 990 });
    expect(state.sources).toEqual(ENABLED_SOURCES);
    expect(state.sort).toBe('relevance');
  });

  it('decodes "+" as a space, like any query string', () => {
    expect(parse('/search/results?query=mac+mini+pro').query).toBe('mac mini pro');
  });

  it('reads every supported filter', () => {
    const state = parse(
      '/search/results?query=desk' +
        '&inStock=true&onSale=true&freeShipping=true&hasReviews=true' +
        '&minPrice=50&maxPrice=990&minRating=4&shippingSpeed=twoDay' +
        '&categories=Desks,Brands&brands=Apple&conditions=new,used' +
        '&colors=Black%7CRed&sizes=M%7CL' +
        '&features=Roller%20Mop%7C20,000%20Pa&merchants=Target' +
        '&sources=bestbuy,ebay&sort=price-asc'
    );

    expect(state.filters).toEqual({
      availableOnline: true,
      onSale: true,
      freeShipping: true,
      hasReviews: true,
      minPrice: 50,
      maxPrice: 990,
      minRating: 4,
      shippingSpeed: 'twoDay',
      categories: ['Desks', 'Brands'],
      brands: ['Apple'],
      conditions: ['new', 'used'],
      colors: ['Black', 'Red'],
      sizes: ['M', 'L'],
      features: ['Roller Mop', '20,000 Pa'],
      merchants: ['Target'],
    });
    expect(state.sources).toEqual(['bestbuy', 'ebay']);
    expect(state.sort).toBe('price-asc');
  });

  it('drops malformed values instead of throwing', () => {
    const state = parse(
      '/search/results?query=desk&minPrice=abc&maxPrice=-5&minRating=9&shippingSpeed=teleport&sort=sideways&inStock=maybe'
    );

    expect(state.filters).toEqual({});
    expect(state.sort).toBe('relevance');
  });

  it('falls back to every retailer when `sources` is unknown or empty', () => {
    expect(parse('/search/results?query=desk&sources=sears').sources).toEqual(ENABLED_SOURCES);
    expect(parse('/search/results?query=desk&sources=').sources).toEqual(ENABLED_SOURCES);
    // Unknown ids mixed with known ones keep only the known ones.
    expect(parse('/search/results?query=desk&sources=ebay,sears').sources).toEqual([
      'ebay',
    ]);
  });

  it('drops disabled retailers from `sources` and never selects them', () => {
    expect(parse('/search/results?query=desk&sources=etsy').sources).toEqual(ENABLED_SOURCES);
    expect(parse('/search/results?query=desk&sources=etsy,target,ebay').sources).toEqual([
      'ebay',
    ]);
  });

  it('normalizes duplicate and padded list values', () => {
    expect(
      parse('/search/results?query=desk&categories=Desks,%20Desks%20,Chairs').filters
        .categories
    ).toEqual(['Desks', 'Chairs']);
  });

  it('ignores unknown keys', () => {
    expect(parse('/search/results?query=desk&utm_source=mail&minPrice=10').filters).toEqual({
      minPrice: 10,
    });
  });

  it('reads specification facets and their bounds', () => {
    const state = parse(
      '/search/results?query=table&spec.shape=Round%7CRectangular&specRange.height=in%7C12..36'
    );

    expect(state.filters.specs).toEqual({ shape: ['Round', 'Rectangular'] });
    expect(state.filters.specRanges).toEqual({
      height: { min: 12, max: 36, unit: 'in' },
    });
  });

  it('drops malformed specification params', () => {
    // A key that is not a slug, a range with one malformed bound and an
    // inverted range are all ignored rather than half-applied.
    const state = parse(
      '/search/results?query=table&spec.Shape=Round&spec.=Round&specRange.height=12..abc&specRange.width=40..10&specRange.depth=..'
    );

    expect(state.filters).toEqual({});
  });
});

describe('buildSearchQueryString', () => {
  it('writes the example URL from the spec byte for byte', () => {
    const state: SearchUrlState = {
      ...DEFAULT_STATE,
      query: 'mac mini',
      filters: { availableOnline: true, maxPrice: 990 },
    };

    expect(buildSearchQueryString(state)).toBe('query=mac%20mini&inStock=true&maxPrice=990');
    expect(buildSearchUrl(state)).toBe(
      `${SEARCH_RESULTS_PATH}?query=mac%20mini&inStock=true&maxPrice=990`
    );
  });

  it('omits defaults so links stay short', () => {
    expect(buildSearchUrl(DEFAULT_STATE)).toBe(SEARCH_RESULTS_PATH);
    expect(buildSearchUrl({ ...DEFAULT_STATE, query: 'mac mini' })).toBe(
      '/search/results?query=mac%20mini'
    );
  });

  it('omits switches that are off', () => {
    expect(
      buildSearchQueryString({
        ...DEFAULT_STATE,
        query: 'desk',
        filters: { availableOnline: true, onSale: false },
      })
    ).toBe('query=desk&inStock=true');
  });

  it('writes retailers in canonical order, only when narrowed', () => {
    expect(
      buildSearchQueryString({
        ...DEFAULT_STATE,
        query: 'desk',
        sources: ['ebay', 'bestbuy'],
      })
    ).toBe('query=desk&sources=bestbuy,ebay');
  });

  it('always puts query first, then filters, then stores and sort', () => {
    const queryString = buildSearchQueryString({
      query: 'desk',
      filters: { minRating: 4, categories: ['Desks'], availableOnline: true },
      sources: ['ebay'],
      sort: 'rating-desc',
    });

    expect(queryString).toBe(
      'query=desk&inStock=true&minRating=4&categories=Desks&sources=ebay&sort=rating-desc'
    );
  });

  it('writes spec facets key by key, sorted, with the range unit', () => {
    // Sorted keys keep a tracked search's id stable across selections made in
    // a different order.
    const queryString = buildSearchQueryString({
      ...DEFAULT_STATE,
      query: 'table',
      filters: {
        specs: { shape: ['Round', 'Rectangular'], material: ['Marble'] },
        specRanges: { height: { min: 12, max: 36, unit: 'in' } },
      },
    });

    expect(queryString).toBe(
      'query=table&spec.material=Marble&spec.shape=Round%7CRectangular&specRange.height=in%7C12..36'
    );
  });
});

describe('spec sliders', () => {
  it('round-trips a lower bound with the unit the listings stated', () => {
    // What the Suction Power slider writes: "at least 20,000 Pa" means min only.
    const state: SearchUrlState = {
      ...DEFAULT_STATE,
      query: 'robot vacuum',
      filters: { specRanges: { 'suction-power': { min: 20000, unit: 'Pa' } } },
    };
    const url = buildSearchUrl(state);

    expect(url).toContain('specRange.suction-power=Pa%7C20000..');
    expect(parse(url).filters.specRanges).toEqual({
      'suction-power': { min: 20000, unit: 'Pa' },
    });
  });

  it('keeps a unit whose spelling the listings use, not a lowercased slug', () => {
    // "Pa", "kPa", "mAh" and "sq ft" are what the specs say; lowercasing them
    // would make the label in the panel disagree with the card.
    for (const unit of ['Pa', 'kPa', 'mAh', 'sq ft', 'gal/min', '°F']) {
      const state: SearchUrlState = {
        ...DEFAULT_STATE,
        filters: { specRanges: { weight: { min: 1, max: 2, unit } } },
      };
      expect(parse(buildSearchUrl(state)).filters.specRanges, unit).toEqual({
        weight: { min: 1, max: 2, unit },
      });
    }
  });
});

describe('round trip', () => {
  it('parse(build(state)) is identity', () => {
    const state: SearchUrlState = {
      query: 'mac mini & display',
      filters: {
        availableOnline: true,
        minPrice: 100,
        maxPrice: 990,
        minRating: 4,
        shippingSpeed: 'free',
        categories: ['Desktops & All-in-Ones'],
        brands: ['Apple'],
        conditions: ['refurbished'],
        colors: ['Red'],
        sizes: ['M', 'L'],
        specs: { shape: ['Round', 'Rectangular'] },
        specRanges: { height: { min: 12.5, max: 36, unit: 'in' } },
      },
      sources: ['bestbuy', 'shopify'],
      sort: 'price-desc',
    };

    expect(parse(buildSearchUrl(state))).toEqual(state);
  });

  it('is stable: re-serializing parsed output is a no-op', () => {
    const href = '/search/results?query=mac%20mini&inStock=true&maxPrice=990&sort=price-asc';
    const once = buildSearchUrl(parse(href));
    expect(buildSearchUrl(parse(once))).toBe(once);
  });
});
