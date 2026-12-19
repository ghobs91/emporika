// ── Tracked searches ───────────────────────────────────────────────────
//
// A tracked search is the promise that the home page will still be answering
// the question the shopper asked yesterday. These tests pin the parts of that
// promise that are pure logic: what a snapshot keeps, when a card counts as
// "new", what happens when a refresh comes back empty, and what survives a
// hand-edited localStorage payload.

import { describe, it, expect } from 'vitest';
import {
  MAX_OBSERVED_BRANDS,
  MAX_TRACKED_SEARCHES,
  TRACKED_SNAPSHOT_ITEMS,
  brandChoices,
  compactProduct,
  createTrackedSearch,
  derivedTrackedLabel,
  editTrackedSearch,
  isStale,
  newMatchIds,
  renameTrackedSearch,
  removeTrackedSearch,
  sanitizeTrackedSearches,
  shapeTrackedItems,
  mergeObservedBrands,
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

  it('keeps a capped variant matrix so a tracked row modal still has swatches', () => {
    const variants = Array.from({ length: 70 }, (_, i) => ({
      id: `v${i}`,
      source: 'shopify' as const,
      selectedOptions: [{ name: 'Color', value: `Color ${i}` }],
      availability: 'in_stock' as const,
      image: `https://example.com/${i}.jpg`,
    }));
    const compact = compactProduct(product('a', { variants }));
    expect(compact.variants).toHaveLength(60);
    expect(compact.variants?.[0]).toMatchObject({
      id: 'v0',
      source: 'shopify',
      availability: 'in_stock',
      image: 'https://example.com/0.jpg',
    });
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

describe('editTrackedSearch', () => {
  const now = 5_000;
  const base = createTrackedSearch(
    {
      ...STATE,
      filters: { maxPrice: 350, brands: ['iRobot'], features: ['Roller Mop'] },
    },
    Array.from({ length: 12 }, (_, index) => product(`p${index}`)),
    now
  );

  it('renames without touching the snapshot', () => {
    const [edited] = editTrackedSearch([base], base.id, trackedStateOf(base), 'Mop robots');

    expect(edited.id).toBe(base.id);
    expect(edited.label).toBe('Mop robots');
    expect(edited.items.map((item) => item.id)).toEqual(base.items.map((item) => item.id));
    expect(edited.refreshedAt).toBe(base.refreshedAt);
  });

  it('clears a name when the label is blank, falling back to the derived one', () => {
    const named = { ...base, label: 'Mop robots' };
    const [edited] = editTrackedSearch([named], named.id, trackedStateOf(named), '  ');

    expect(edited.label).toBeUndefined();
    // The fallback label states the brand filter too — a row pinned to iRobot
    // is not the same question as an unfiltered vacuum search.
    expect(trackedSearchLabel(edited)).toBe('robot vacuum · under $350 · iRobot');
  });

  it('moves the row to the new state and drops the old snapshot', () => {
    const [edited] = editTrackedSearch([base], base.id, {
      ...trackedStateOf(base),
      query: 'robot vacuum and mop',
      filters: { maxPrice: 250 },
      sort: 'price-asc',
    });

    // Same row (provenance kept), new question.
    expect(edited.createdAt).toBe(base.createdAt);
    expect(edited.query).toBe('robot vacuum and mop');
    expect(edited.filters).toEqual({ maxPrice: 250 });
    expect(edited.sort).toBe('price-asc');
    expect(edited.id).toBe(trackedSearchHref(edited));
    expect(edited.id).not.toBe(base.id);
    // The cards answered the old question, so they cannot answer this one.
    expect(edited.items).toEqual([]);
    expect(edited.seenIds).toEqual([]);
  });

  it('keeps the row in the collection instead of appending it', () => {
    const second = createTrackedSearch({ ...STATE, query: 'standing desk' }, [product('d')], 1);
    const next = editTrackedSearch(
      [base, second],
      base.id,
      { ...trackedStateOf(base), query: 'robot mop' }
    );

    expect(next).toHaveLength(2);
    expect(next[0].query).toBe('robot mop');
    expect(next[1].id).toBe(second.id);
  });

  it('merges into a row that already tracks the target state', () => {
    // Editing "robot vacuum" into "standing desk" while "standing desk" is
    // already tracked must leave one row, not two identical questions.
    const duplicate = createTrackedSearch(
      { ...STATE, query: 'standing desk', filters: {} },
      [product('desk')],
      now + 1_000
    );
    const next = editTrackedSearch(
      [base, duplicate],
      base.id,
      { ...trackedStateOf(base), query: 'standing desk', filters: {} },
      'Desks'
    );

    expect(next).toHaveLength(1);
    expect(next[0].label).toBe('Desks');
    expect(next[0].items.map((item) => item.id)).toEqual(['desk']);
    expect(next[0].refreshedAt).toBe(duplicate.refreshedAt);
    expect(next[0].createdAt).toBe(base.createdAt);
  });

  it('refuses a blank query and leaves the list untouched', () => {
    const list = [base];
    expect(editTrackedSearch(list, base.id, { ...trackedStateOf(base), query: '   ' })).toBe(
      list
    );
  });

  it('ignores an id that is not tracked', () => {
    const list = [base];
    expect(editTrackedSearch(list, 'not-a-row', trackedStateOf(base))).toBe(list);
  });
});

function trackedStateOf(entry: TrackedSearch) {
  return {
    query: entry.query,
    filters: entry.filters,
    sources: entry.sources,
    sort: entry.sort,
  };
}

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

  it('keeps discovered features and merchants on a stored row', () => {
    const entry = createTrackedSearch(
      {
        ...STATE,
        filters: {
          brands: ['Nespresso'],
          features: ['Decaffeinated for a smooth finish', '20,000 Pa'],
          merchants: ['Brew It Boutique'],
        },
      },
      [product('a')]
    );
    const [restored] = sanitizeTrackedSearches([entry]);
    expect(restored.filters.features).toEqual([
      'Decaffeinated for a smooth finish',
      '20,000 Pa',
    ]);
    expect(restored.filters.merchants).toEqual(['Brew It Boutique']);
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

describe('derivedTrackedLabel — brands', () => {
  it('names a single brand, because that is the whole question', () => {
    expect(
      derivedTrackedLabel({
        query: 'cordless stick vacuum',
        filters: { maxPrice: 199, brands: ['PRETTYCARE'] },
      })
    ).toBe('cordless stick vacuum · under $199 · PRETTYCARE');
  });

  it('counts a multi-brand filter instead of listing it', () => {
    expect(
      derivedTrackedLabel({
        query: 'vacuum',
        filters: { brands: ['PRETTYCARE', 'Tineco', 'INSE'] },
      })
    ).toBe('vacuum · 3 brands');
  });
});

describe('observed brands', () => {
  it('collects the brands a fresh snapshot actually returned', () => {
    const entry = createTrackedSearch(STATE, [
      product('a', { brand: 'Roborock' }),
      product('b', { brand: 'iRobot' }),
      product('c', { brand: 'Roborock' }),
      product('d'),
    ]);
    expect(entry.observedBrands).toEqual(['Roborock', 'iRobot']);
  });

  it('ignores brands from a retailer this row does not search', () => {
    const entry = createTrackedSearch(STATE, [
      product('a', { brand: 'Roborock' }),
      product('b', { brand: 'Dyson', source: 'target' }),
    ]);
    expect(entry.observedBrands).toEqual(['Roborock']);
  });

  it('accumulates across refreshes instead of replacing the list', () => {
    let entry = createTrackedSearch(STATE, [product('a', { brand: 'Roborock' })]);
    entry = withFreshItems(entry, [product('b', { brand: 'Shark' })], 2_000);
    expect(entry.observedBrands).toEqual(['Roborock', 'Shark']);
  });

  it('keeps brands that the current filters exclude', () => {
    // The shopper narrows to Roborock; Shark's cards disappear, but Shark must
    // stay pickable or the brand filter becomes a one-way door.
    const narrowed: SearchUrlState = {
      ...STATE,
      filters: { maxPrice: 350, brands: ['Roborock'] },
    };
    let entry = createTrackedSearch(narrowed, [product('a', { brand: 'Roborock' })]);
    entry = withFreshItems(
      entry,
      [product('b', { brand: 'Roborock' }), product('c', { brand: 'Shark' })],
      2_000
    );
    expect(entry.items.every((item) => item.brand === 'Roborock')).toBe(true);
    expect(entry.observedBrands).toEqual(['Roborock', 'Shark']);
  });

  it('remembers brands even when a refresh returns no matching card', () => {
    const entry = createTrackedSearch(STATE, [product('a', { brand: 'Roborock' })]);
    const next = withFreshItems(entry, [product('b', { brand: 'Shark', price: 900 })], 2_000);
    // Over the $350 ceiling, so it is not shown…
    expect(next.items.map((item) => item.id)).toEqual(['a']);
    // …but the brand was still seen and stays offerable.
    expect(next.observedBrands).toEqual(['Roborock', 'Shark']);
  });

  it('dedupes case-insensitively, keeping the first spelling', () => {
    expect(mergeObservedBrands(['Roborock'], ['roborock', 'iRobot', ' '])).toEqual([
      'Roborock',
      'iRobot',
    ]);
    expect(mergeObservedBrands([], ['Shark'])).toEqual(['Shark']);
  });

  it('caps how much brand memory a row carries', () => {
    const many = Array.from({ length: MAX_OBSERVED_BRANDS + 10 }, (_, index) => `B${index}`);
    expect(mergeObservedBrands([], many)).toHaveLength(MAX_OBSERVED_BRANDS);
  });

  it('offers current-card brands first, then the remembered ones', () => {
    const entry = createTrackedSearch(STATE, [
      product('a', { brand: 'Shark' }),
      product('b', { brand: 'Shark' }),
      product('c', { brand: 'Roborock' }),
    ]);
    const withMemory: TrackedSearch = {
      ...entry,
      observedBrands: ['Roborock', 'Shark', 'iRobot', 'Eufy'],
    };
    expect(brandChoices(withMemory)).toEqual(['Shark', 'Roborock', 'Eufy', 'iRobot']);
  });

  it('survives an edit that keeps the same state', () => {
    const entry = createTrackedSearch(STATE, [product('a', { brand: 'Roborock' })]);
    const edited = editTrackedSearch([entry], entry.id, STATE, 'Vacuums');
    expect(edited[0].observedBrands).toEqual(['Roborock']);
    expect(edited[0].label).toBe('Vacuums');
  });

  it('survives an edit that changes the query', () => {
    const entry = createTrackedSearch(STATE, [product('a', { brand: 'Roborock' })]);
    const edited = editTrackedSearch([entry], entry.id, { ...STATE, query: 'mop' });
    expect(edited[0].observedBrands).toEqual(['Roborock']);
    expect(edited[0].items).toEqual([]);
  });

  it('merges both lists when an edit lands on a row that already exists', () => {
    const source = createTrackedSearch(STATE, [product('a', { brand: 'Roborock' })], 1);
    const target = createTrackedSearch(
      { ...STATE, query: 'mop' },
      [product('b', { brand: 'Shark' })],
      2
    );
    const edited = editTrackedSearch([source, target], source.id, {
      ...STATE,
      query: 'mop',
    });
    expect(edited).toHaveLength(1);
    expect(edited[0].observedBrands).toEqual(['Roborock', 'Shark']);
  });

  it('loads a row stored before brand memory existed', () => {
    const entry = createTrackedSearch(STATE, [product('a', { brand: 'Roborock' })]);
    const legacy: Record<string, unknown> = { ...entry };
    delete legacy.observedBrands;
    const [restored] = sanitizeTrackedSearches([legacy]);
    expect(restored.observedBrands).toEqual([]);
  });

  it('keeps the brand filter itself through storage', () => {
    const entry = createTrackedSearch(
      { ...STATE, filters: { maxPrice: 350, brands: ['Roborock', 'Shark'] } },
      [product('a', { brand: 'Roborock' })]
    );
    const [restored] = sanitizeTrackedSearches([entry]);
    expect(restored.filters.brands).toEqual(['Roborock', 'Shark']);
  });
});
