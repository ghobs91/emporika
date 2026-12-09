// ── Tracked searches ───────────────────────────────────────────────────
//
// A tracked search is the promise that the home page will still be answering
// the question the shopper asked yesterday. These tests pin the parts of that
// promise that are pure logic: what a snapshot keeps, when a card counts as
// "new", what happens when a refresh comes back empty, and what survives a
// hand-edited localStorage payload.

import { describe, it, expect } from 'vitest';
import {
  MAX_TRACKED_SEARCHES,
  TRACKED_SNAPSHOT_ITEMS,
  compactProduct,
  createTrackedSearch,
  derivedTrackedLabel,
  isStale,
  newMatchIds,
  renameTrackedSearch,
  removeTrackedSearch,
  sanitizeTrackedSearches,
  shapeTrackedItems,
  trackedSearchHref,
  trackedSearchLabel,
  TRACKED_REVALIDATE_MS,
  upsertTrackedSearch,
  withFreshItems,
  type TrackedSearch,
} from '@/lib/tracked-searches';
import { parseSearchParams, type SearchUrlState } from '@/lib/search-url';
import type { RetailerSource, UnifiedProduct } from '@/types/unified';

function product(
  id: string,
  overrides: Partial<UnifiedProduct> = {}
): UnifiedProduct {
  return {
    id,
    name: `Product ${id}`,
    image: `https://example.com/${id}.jpg`,
    productUrl: `https://example.com/p/${id}`,
    source: 'walmart',
    price: 100,
    ...overrides,
  };
}

const STATE: SearchUrlState = {
  query: 'robot vacuum',
  filters: { maxPrice: 350 },
  sources: ['walmart', 'bestbuy'] as RetailerSource[],
  sort: 'relevance',
};

describe('derivedTrackedLabel', () => {
  it('spells out the price ceiling, because that is the intent', () => {
    expect(derivedTrackedLabel({ query: 'robot vacuum', filters: { maxPrice: 350 } })).toBe(
      'robot vacuum · under $350'
    );
  });

  it('collapses whitespace and adds a rating floor', () => {
    expect(
      derivedTrackedLabel({
        query: '  robot   vacuum ',
        filters: { minRating: 4, onSale: true },
      })
    ).toBe('robot vacuum · 4★+ · on sale');
  });

  it('prefers a shopper-supplied name', () => {
    const entry = { query: 'robot vacuum', filters: {}, label: 'Mop robots' };
    expect(trackedSearchLabel(entry)).toBe('Mop robots');
  });
});

describe('shapeTrackedItems', () => {
  const entry = { sources: STATE.sources, filters: STATE.filters, sort: STATE.sort };

  it('drops retailers the shopper excluded', () => {
    const shaped = shapeTrackedItems(entry, [
      product('a'),
      product('b', { source: 'ebay' }),
    ]);
    expect(shaped.map((item) => item.id)).toEqual(['a']);
  });

  it('applies the price ceiling the results page applied', () => {
    const shaped = shapeTrackedItems(entry, [
      product('cheap', { price: 300 }),
      product('at-ceiling', { price: 350 }),
      product('dear', { price: 400 }),
    ]);
    // `maxPrice` is exclusive everywhere else in the app; a tracked row must
    // not disagree about where the ceiling sits.
    expect(shaped.map((item) => item.id)).toEqual(['cheap']);
  });

  it('orders by the saved sort and caps the row', () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      product(`p${index}`, { price: 300 - index })
    );
    const byPrice = shapeTrackedItems({ ...entry, sort: 'price-asc' }, many);
    expect(byPrice).toHaveLength(TRACKED_SNAPSHOT_ITEMS);
    expect(byPrice[0].id).toBe('p19');
  });

  it('keeps relevance as the provider order', () => {
    const shaped = shapeTrackedItems(
      { ...entry, sort: 'relevance' },
      [product('z', { price: 10 }), product('a', { price: 300 })]
    );
    expect(shaped.map((item) => item.id)).toEqual(['z', 'a']);
  });
});

describe('compactProduct', () => {
  it('drops fields a card never renders', () => {
    const compact = compactProduct({
      ...product('a'),
      shipping: { cost: 0 } as UnifiedProduct['shipping'],
      checkoutUrl: 'https://example.com/checkout',
      variantId: 'gid://1',
      sale: { kind: 'on-sale', declaredBy: 'walmart', evidence: 'merchant-flag' },
    });
    expect(compact).not.toHaveProperty('checkoutUrl');
    expect(compact).not.toHaveProperty('variantId');
    expect(compact).not.toHaveProperty('shipping');
    expect(compact.name).toBe('Product a');
  });

  it('truncates long descriptions so a snapshot stays small', () => {
    const compact = compactProduct(product('a', { shortDescription: 'x'.repeat(900) }));
    expect(compact.shortDescription).toHaveLength(400);
  });
});

describe('createTrackedSearch', () => {
  it('addresses the entry by the canonical search URL', () => {
    const entry = createTrackedSearch(STATE, [product('a')]);
    expect(entry.id).toBe(trackedSearchHref(entry));
    expect(entry.id).toContain('/search/results?query=robot%20vacuum');
    expect(entry.id).toContain('maxPrice=350');
  });

  it('starts with a snapshot and no "new" cards', () => {
    const entry = createTrackedSearch(STATE, [product('a'), product('b')]);
    expect(entry.items).toHaveLength(2);
    expect(entry.seenIds).toEqual(['a', 'b']);
    expect(newMatchIds(entry, entry.items)).toEqual([]);
  });
});

describe('newMatchIds', () => {
  it('flags only ids the shopper has not been shown', () => {
    const entry = { seenIds: ['a', 'b'] };
    expect(newMatchIds(entry, [product('a'), product('c')])).toEqual(['c']);
  });

  it('says nothing when there is no previous snapshot to compare against', () => {
    expect(newMatchIds({ seenIds: [] }, [product('a')])).toEqual([]);
  });
});

describe('withFreshItems', () => {
  it('replaces the snapshot and remembers everything shown', () => {
    const entry = createTrackedSearch(STATE, [product('a')]);
    const next = withFreshItems(entry, [product('a'), product('b')], 1_000);
    expect(next.items.map((item) => item.id)).toEqual(['a', 'b']);
    expect(next.seenIds).toEqual(['a', 'b']);
    expect(next.refreshedAt).toBe(1_000);
  });

  it('keeps the last known matches when a refresh returns nothing', () => {
    const entry = createTrackedSearch(STATE, [product('a')]);
    const next = withFreshItems(entry, [], 1_000);
    expect(next.items.map((item) => item.id)).toEqual(['a']);
    // The refresh is still recorded, so the row does not retry on every mount.
    expect(next.refreshedAt).toBe(1_000);
  });

  it('tops a partial refresh up with the previous matches', () => {
    // Real shape of a Walmart outage: only Best Buy answers, so the fresh set
    // is a handful of items. Shrinking the row would read as lost matches.
    const previous = Array.from({ length: 12 }, (_, index) => product(`old${index}`));
    const entry = createTrackedSearch(STATE, previous);

    const next = withFreshItems(entry, [product('new1'), product('new2')], 1_000);

    expect(next.items).toHaveLength(TRACKED_SNAPSHOT_ITEMS);
    expect(next.items.slice(0, 2).map((item) => item.id)).toEqual(['new1', 'new2']);
    expect(next.items[2].id).toBe('old0');
  });

  it('never grows seenIds into every id ever served', () => {
    let entry = createTrackedSearch(STATE, [product('a')]);
    for (let index = 0; index < 120; index += 1) {
      entry = withFreshItems(entry, [product(`p${index}`)], 1_000 + index);
    }
    expect(entry.seenIds.length).toBeLessThanOrEqual(80);
    // …but the most recent ids are the ones retained.
    expect(entry.seenIds).toContain('p119');
  });
});

describe('upsertTrackedSearch', () => {
  it('updates the same search instead of duplicating it', () => {
    const first = createTrackedSearch(STATE, [product('a')], 1);
    const renamed = { ...first, label: 'Mop robots' };
    const updated = createTrackedSearch(STATE, [product('b')], 2);

    const list = upsertTrackedSearch(upsertTrackedSearch([], renamed), updated);

    expect(list).toHaveLength(1);
    // A re-track refreshes the snapshot but keeps the shopper's name and when
    // they first asked.
    expect(list[0].label).toBe('Mop robots');
    expect(list[0].createdAt).toBe(1);
    expect(list[0].items.map((item) => item.id)).toEqual(['b']);
  });

  it('keeps the newest rows and drops the oldest past the cap', () => {
    let list: TrackedSearch[] = [];
    for (let index = 0; index < MAX_TRACKED_SEARCHES + 3; index += 1) {
      list = upsertTrackedSearch(
        list,
        createTrackedSearch({ ...STATE, query: `query ${index}` }, [product('a')], index + 1)
      );
    }
    expect(list).toHaveLength(MAX_TRACKED_SEARCHES);
    expect(list[0].query).toBe(`query ${MAX_TRACKED_SEARCHES + 2}`);
  });
});

describe('removeTrackedSearch / renameTrackedSearch', () => {
  const entry = createTrackedSearch(STATE, [product('a')]);

  it('removes by id', () => {
    expect(removeTrackedSearch([entry], entry.id)).toEqual([]);
  });

  it('clears a name when the label is blank', () => {
    const named = { ...entry, label: 'Mop robots' };
    const [cleared] = renameTrackedSearch([named], entry.id, '   ');
    expect(cleared.label).toBeUndefined();
    expect(trackedSearchLabel(cleared)).toBe('robot vacuum · under $350');
  });
});

describe('isStale', () => {
  it('treats a snapshot older than the revalidate window as stale', () => {
    const now = 10_000_000;
    expect(isStale({ refreshedAt: now - TRACKED_REVALIDATE_MS + 1 }, now)).toBe(false);
    expect(isStale({ refreshedAt: now - TRACKED_REVALIDATE_MS }, now)).toBe(true);
  });
});

describe('sanitizeTrackedSearches', () => {
  const good = createTrackedSearch(STATE, [product('a')]);

  it('drops malformed entries instead of failing the whole payload', () => {
    const list = sanitizeTrackedSearches([
      good,
      { id: 'x' }, // no query
      { ...good, id: 'y', query: '' },
      'nonsense',
      null,
    ]);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(good.id);
  });

  it('drops duplicate ids', () => {
    expect(sanitizeTrackedSearches([good, { ...good }])).toHaveLength(1);
  });

  it('rejects an unknown retailer rather than trusting it', () => {
    const broken = { ...good, sources: ['nope'] };
    expect(sanitizeTrackedSearches([broken])).toEqual([]);
  });

  it('returns an empty list for a non-array payload', () => {
    expect(sanitizeTrackedSearches({})).toEqual([]);
    expect(sanitizeTrackedSearches(undefined)).toEqual([]);
  });

  it('caps the list', () => {
    const many = Array.from({ length: MAX_TRACKED_SEARCHES + 4 }, (_, index) => ({
      ...createTrackedSearch({ ...STATE, query: `q${index}` }, [product('a')], index + 1),
    }));
    expect(sanitizeTrackedSearches(many)).toHaveLength(MAX_TRACKED_SEARCHES);
  });
});

describe('trackedSearchHref', () => {
  it('round-trips through the same parser the results page uses', () => {
    const entry = createTrackedSearch(
      {
        query: 'robot vacuum',
        filters: { maxPrice: 350, onSale: true },
        sources: ['walmart', 'bestbuy'] as RetailerSource[],
        sort: 'price-asc',
      },
      [product('a')]
    );

    const parsed = parseSearchParams(
      new URLSearchParams(trackedSearchHref(entry).split('?')[1] ?? '')
    );

    expect(parsed.query).toBe('robot vacuum');
    expect(parsed.filters).toEqual({ maxPrice: 350, onSale: true });
    expect(parsed.sources.sort()).toEqual(['bestbuy', 'walmart']);
    expect(parsed.sort).toBe('price-asc');
  });
});
