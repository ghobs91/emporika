// ── MCP search projection tests ────────────────────────────────────────
//
// `formatSearchForMcp` is the only place that decides what a local model pays
// tokens for, so these tests pin the rules its own header states: one entry per
// product, no invented price, no fabricated field, and retailer ids rendered as
// the names a shopper would say.
//
// Fixtures are built by hand with small local factories rather than snapshots
// of a real pipeline response: the interesting behaviour is per-field presence,
// and a large literal would hide which field a failure came from.

import { describe, it, expect } from 'vitest';
import {
  formatSearchForMcp,
  MCP_MAX_RESULTS,
  MCP_DEFAULT_RESULTS,
  retailerName,
} from '@/lib/mcp/format';
import type {
  CanonicalProduct,
  NormalizedOffer,
  ProviderId,
  RankedProduct,
  SearchApiResponse,
  SearchMetadata,
} from '@/search/types';

function makeOffer(
  providerId: ProviderId,
  overrides: Partial<NormalizedOffer> = {}
): NormalizedOffer {
  return {
    offerId: `${providerId}-offer`,
    providerId,
    providerProductId: `${providerId}-product`,
    title: `${providerId} listing`,
    condition: 'new',
    evidence: { fieldsProvided: [], sourceSearches: ['robot vacuum'] },
    uncertaintyFlags: [],
    ...overrides,
  };
}

function makeProduct(
  title: string,
  overrides: Partial<CanonicalProduct> = {}
): CanonicalProduct {
  return {
    canonicalId: `canon-${title}`,
    identity: { title, confidence: 'high', matchMethod: 'unmatched' },
    title,
    offers: [],
    sourceProviders: ['walmart'],
    sourceSearches: ['robot vacuum'],
    matchedFeatures: [],
    missingData: [],
    warnings: [],
    ...overrides,
  };
}

function makeRanked(
  product: CanonicalProduct,
  options: {
    best?: NormalizedOffer;
    alternates?: NormalizedOffer[];
    reasons?: string[];
  } = {}
): RankedProduct {
  return {
    product,
    rank: 1,
    productScore: 0.9,
    bestOffer: options.best
      ? {
          offer: options.best,
          offerScore: 1,
          reasonsToChoose: [],
          tradeoffs: [],
          uncertaintyFlags: [],
        }
      : undefined,
    alternateOffers: (options.alternates ?? []).map((offer) => ({
      offer,
      offerScore: 0.5,
      reasonsToChoose: [],
      tradeoffs: [],
      uncertaintyFlags: [],
    })),
    reasonsToChoose: options.reasons ?? [],
    tradeoffs: [],
    uncertaintyFlags: [],
  };
}

function makeMetadata(overrides: Partial<SearchMetadata> = {}): SearchMetadata {
  return {
    plannerSource: 'fallback',
    providersSearched: [],
    providersFailed: [],
    providersUnavailable: [],
    totalCandidates: 0,
    entityResolutionCounts: {
      highConfidence: 0,
      mediumConfidence: 0,
      lowConfidence: 0,
      unmatched: 0,
    },
    filtersApplied: [],
    timingMs: { planning: 0, search: 0, entityResolution: 0, ranking: 0, total: 0 },
    ...overrides,
  };
}

function makeResponse(
  results: RankedProduct[],
  metadata: Partial<SearchMetadata> = {},
  extra: Partial<SearchApiResponse> = {}
): SearchApiResponse {
  return {
    status: 'results',
    query: 'robot vacuum',
    results,
    metadata: makeMetadata(metadata),
    ...extra,
  };
}

const format = (
  response: SearchApiResponse,
  options: { limit?: number; details?: boolean } = {}
) =>
  formatSearchForMcp(response, {
    limit: options.limit ?? MCP_DEFAULT_RESULTS,
    details: options.details ?? false,
  });

describe('retailerName', () => {
  it('renders shopper-facing names and falls back to the raw id', () => {
    expect(retailerName('walmart')).toBe('Walmart');
    expect(retailerName('bestbuy')).toBe('Best Buy');
    expect(retailerName('ebay')).toBe('eBay');
    expect(retailerName('lowes')).toBe('Lowe\u2019s');
    expect(retailerName('mystery-store')).toBe('mystery-store');
  });
});

describe('formatSearchForMcp — envelope', () => {
  it('echoes status, query and returned, and counts products', () => {
    const response = makeResponse([
      makeRanked(makeProduct('Robot vacuum A'), { best: makeOffer('walmart') }),
      makeRanked(makeProduct('Robot vacuum B'), { best: makeOffer('ebay') }),
    ]);

    const payload = format(response);

    expect(payload.status).toBe('results');
    expect(payload.query).toBe('robot vacuum');
    expect(payload.returned).toBe(2);
    expect(payload.returned).toBe(payload.products.length);
  });

  it('echoes a clarification response', () => {
    const payload = format(
      makeResponse([], {}, {
        status: 'clarification_required',
        clarification: {
          field: 'budget',
          question: 'What is your budget?',
          reason: 'no price signal in the query',
        },
      })
    );

    expect(payload.clarification).toEqual({
      question: 'What is your budget?',
      field: 'budget',
      reason: 'no price signal in the query',
    });
    expect(payload.note).toBeTruthy();
    expect(payload.note).toContain('What is your budget?');
  });
});

describe('formatSearchForMcp — a priced product', () => {
  it('reports price, currency, retailer, url, condition, stock and free shipping', () => {
    const offer = makeOffer('bestbuy', {
      productUrl: 'https://example.test/p/1',
      condition: 'open_box',
      price: { amount: 249.99, currency: 'USD' },
      availability: 'in_stock',
      fulfillment: { shippingCost: { amount: 0, currency: 'USD' }, shippingEstimate: 'Arrives Tue' },
    });

    const product = format(makeResponse([makeRanked(makeProduct('Robot vacuum'), { best: offer })]))
      .products[0];

    expect(product.price).toBe(249.99);
    expect(product.currency).toBe('USD');
    expect(product.retailer).toBe('Best Buy');
    expect(product.url).toBe('https://example.test/p/1');
    expect(product.condition).toBe('open_box');
    expect(product.inStock).toBe(true);
    // Free shipping is rendered as the word, never "$0.00".
    expect(product.shipping).toBe('free');
    expect(product.delivery).toBe('Arrives Tue');
  });

  it('renders a paid shipping rate as money', () => {
    const offer = makeOffer('ebay', {
      price: { amount: 10, currency: 'USD' },
      fulfillment: { shippingCost: { amount: 6.49, currency: 'USD' } },
    });

    expect(
      format(makeResponse([makeRanked(makeProduct('Robot vacuum'), { best: offer })])).products[0]
        .shipping
    ).toBe('$6.49');
  });

  it('writes a paid shipping rate in the shipping amount’s own currency', () => {
    // A Shopify storefront quoting GBP next to a GBP price must not turn into
    // "$9.99 shipping": the symbol is the currency's, not a hardcoded dollar.
    const offer = makeOffer('ebay', {
      price: { amount: 39.99, currency: 'GBP' },
      fulfillment: { shippingCost: { amount: 9.99, currency: 'GBP' } },
    });

    const shipping = format(makeResponse([makeRanked(makeProduct('Robot vacuum'), { best: offer })]))
      .products[0].shipping;

    expect(shipping).toBe('£9.99');
    expect(shipping).not.toContain('$');
  });

  it('leaves shipping and stock absent when the retailer reported neither', () => {
    const offer = makeOffer('walmart', { price: { amount: 20, currency: 'USD' } });
    const product = format(makeResponse([makeRanked(makeProduct('Robot vacuum'), { best: offer })]))
      .products[0];

    expect('shipping' in product).toBe(false);
    expect('inStock' in product).toBe(false);
  });

  it('reports a product with no priced offer with no price key at all', () => {
    const offer = makeOffer('target', { price: undefined });

    const product = format(makeResponse([makeRanked(makeProduct('Robot vacuum'), { best: offer })]))
      .products[0];

    // Never 0 and never null: absence is the only honest statement here.
    expect('price' in product).toBe(false);
    expect(product.price).toBeUndefined();
    expect('currency' in product).toBe(false);
    expect(product.retailer).toBe('Target');
  });

  it('promotes the cheapest priced offer when the ranked best offer states no price', () => {
    // A retailer that publishes no price must not hide a store that does: the
    // product is the same one the shopper asked about, and the price is stated
    // by the payload — nothing is invented.
    const ranked = makeRanked(makeProduct('Robot vacuum'), {
      best: makeOffer('target', { price: undefined }),
      alternates: [
        makeOffer('walmart', { price: { amount: 219.99, currency: 'USD' } }),
        makeOffer('bestbuy', { price: { amount: 249.99, currency: 'USD' } }),
      ],
    });

    const product = format(makeResponse([ranked])).products[0];

    expect(product.price).toBe(219.99);
    expect(product.currency).toBe('USD');
    expect(product.retailer).toBe('Walmart');
    // The promoted offer is the headline now, so it is not also an "other" store.
    expect(product.alsoAt?.map((row) => row.retailer)).toEqual(['Best Buy']);
    expect(product.cheapestElsewhere).toBeUndefined();
  });
});

describe('formatSearchForMcp — condition and listPrice', () => {
  it('omits condition "unknown" and keeps a stated condition', () => {
    const unknown = format(
      makeResponse([
        makeRanked(makeProduct('A'), {
          best: makeOffer('walmart', { condition: 'unknown', price: { amount: 5, currency: 'USD' } }),
        }),
      ])
    ).products[0];
    const used = format(
      makeResponse([
        makeRanked(makeProduct('B'), {
          best: makeOffer('ebay', { condition: 'used', price: { amount: 5, currency: 'USD' } }),
        }),
      ])
    ).products[0];

    expect('condition' in unknown).toBe(false);
    expect(used.condition).toBe('used');
  });

  it('reports listPrice only when strictly above the price', () => {
    const above = format(
      makeResponse([
        makeRanked(makeProduct('A'), {
          best: makeOffer('walmart', {
            price: { amount: 80, currency: 'USD' },
            listPrice: { amount: 99.99, currency: 'USD' },
          }),
        }),
      ])
    ).products[0];

    const equal = format(
      makeResponse([
        makeRanked(makeProduct('B'), {
          best: makeOffer('walmart', {
            price: { amount: 80, currency: 'USD' },
            listPrice: { amount: 80, currency: 'USD' },
          }),
        }),
      ])
    ).products[0];

    const below = format(
      makeResponse([
        makeRanked(makeProduct('C'), {
          best: makeOffer('walmart', {
            price: { amount: 80, currency: 'USD' },
            listPrice: { amount: 60, currency: 'USD' },
          }),
        }),
      ])
    ).products[0];

    expect(above.listPrice).toBe(99.99);
    expect('listPrice' in equal).toBe(false);
    expect('listPrice' in below).toBe(false);
  });
});

describe('formatSearchForMcp — other stores', () => {
  it('gives one row per other retailer at its cheapest price, sorted and capped', () => {
    const headline = makeOffer('walmart', { price: { amount: 100, currency: 'USD' } });
    const ranked = makeRanked(makeProduct('Robot vacuum'), {
      best: headline,
      alternates: [
        // Same retailer as the headline: another listing, not another store.
        makeOffer('walmart', { offerId: 'w2', price: { amount: 50, currency: 'USD' } }),
        makeOffer('bestbuy', { offerId: 'b1', price: { amount: 80, currency: 'USD' } }),
        makeOffer('bestbuy', { offerId: 'b2', price: { amount: 70, currency: 'USD' } }),
        makeOffer('ebay', { offerId: 'e1', price: { amount: 60, currency: 'USD' } }),
        makeOffer('etsy', { offerId: 't1', price: { amount: 90, currency: 'USD' } }),
        makeOffer('shopify', { offerId: 's1', price: { amount: 45, currency: 'USD' } }),
        // No price: an alternate with nothing to compare is dropped.
        makeOffer('amazon', { offerId: 'a1', price: undefined }),
      ],
    });

    const product = format(makeResponse([ranked])).products[0];

    expect(product.alsoAt?.map((row) => row.retailer)).toEqual(['Shopify', 'eBay', 'Best Buy']);
    expect(product.alsoAt?.map((row) => row.price)).toEqual([45, 60, 70]);
    // Every other store listed is cheaper than the headline price.
    expect(product.cheapestElsewhere).toBe(true);
  });

  it('flags nothing when no other store undercuts the headline', () => {
    const ranked = makeRanked(makeProduct('Robot vacuum'), {
      best: makeOffer('walmart', { price: { amount: 100, currency: 'USD' } }),
      alternates: [makeOffer('bestbuy', { price: { amount: 120, currency: 'USD' } })],
    });

    const product = format(makeResponse([ranked])).products[0];

    expect(product.alsoAt?.map((row) => row.price)).toEqual([120]);
    expect('cheapestElsewhere' in product).toBe(false);
  });

  it('drops alsoAt entirely when every alternate is from the headline retailer', () => {
    const ranked = makeRanked(makeProduct('Robot vacuum'), {
      best: makeOffer('ebay', { price: { amount: 30, currency: 'USD' } }),
      alternates: [
        makeOffer('ebay', { offerId: 'e2', price: { amount: 31, currency: 'USD' } }),
        makeOffer('ebay', { offerId: 'e3', price: { amount: 32, currency: 'USD' } }),
      ],
    });

    const product = format(makeResponse([ranked])).products[0];

    expect('alsoAt' in product).toBe(false);
  });

  it('names a marketplace seller only when it is not the retailer', () => {
    const ranked = makeRanked(makeProduct('Robot vacuum'), {
      best: makeOffer('ebay', {
        price: { amount: 30, currency: 'USD' },
        seller: { name: 'refurb-depot' },
      }),
    });

    expect(format(makeResponse([ranked])).products[0].seller).toBe('refurb-depot');
  });
});

describe('formatSearchForMcp — price range', () => {
  const priced = (title: string, amount: number) =>
    makeRanked(makeProduct(title), {
      best: makeOffer('walmart', { price: { amount, currency: 'USD' } }),
    });

  it('reports min, max and the median of an odd number of priced products', () => {
    const payload = format(makeResponse([priced('A', 10), priced('B', 40), priced('C', 20)]));

    expect(payload.priceRange).toEqual({ min: 10, max: 40, median: 20, currency: 'USD' });
  });

  it('averages the two middle prices for an even count', () => {
    const payload = format(
      makeResponse([priced('A', 10), priced('B', 21), priced('C', 30), priced('D', 41)])
    );

    // (21 + 30) / 2 = 25.5
    expect(payload.priceRange).toEqual({ min: 10, max: 41, median: 25.5, currency: 'USD' });
  });

  it('ignores unpriced products and is absent when nothing is priced', () => {
    const unpriced = makeRanked(makeProduct('Unpriced'), { best: makeOffer('target') });
    const range = format(makeResponse([unpriced, priced('A', 10)])).priceRange;
    const none = format(makeResponse([unpriced])).priceRange;

    expect(range).toEqual({ min: 10, max: 10, median: 10, currency: 'USD' });
    expect(none).toBeUndefined();
  });

  it('computes the span in one currency and names the ones it left out', () => {
    // A UK storefront quoting GBP beside US listings would otherwise be sorted
    // numerically into the same span and labelled with whichever currency came
    // first — "$40 – $1,200" where the 1,200 is pounds.
    const gbp = (title: string, amount: number) =>
      makeRanked(makeProduct(title), {
        best: makeOffer('ebay', { price: { amount, currency: 'GBP' } }),
      });

    const payload = format(makeResponse([priced('A', 10), priced('B', 40), gbp('C', 1200)]));

    expect(payload.priceRange).toEqual({
      min: 10,
      max: 40,
      median: 25,
      currency: 'USD',
      otherCurrencies: ['GBP'],
    });
  });

  it('follows the majority currency rather than the first listed product', () => {
    const gbp = (title: string, amount: number) =>
      makeRanked(makeProduct(title), {
        best: makeOffer('ebay', { price: { amount, currency: 'GBP' } }),
      });

    const payload = format(makeResponse([priced('A', 500), gbp('B', 10), gbp('C', 20)]));

    expect(payload.priceRange).toEqual({
      min: 10,
      max: 20,
      median: 15,
      currency: 'GBP',
      otherCurrencies: ['USD'],
    });
  });
});

describe('formatSearchForMcp — retailer coverage', () => {
  it('dedupes searched labels and failed/unavailable providers', () => {
    const payload = format(
      makeResponse([], {
        providersSearched: ['walmart', 'walmart', 'bestbuy'],
        providersFailed: [
          { providerId: 'etsy', errorType: 'missing_credentials' },
          { providerId: 'etsy', errorType: 'missing_credentials' },
          { providerId: 'amazon', errorType: 'network_error' },
        ],
        providersUnavailable: [
          { providerId: 'target', kind: 'blocked_by_edge', detail: 'Target is not searchable.' },
          { providerId: 'target', kind: 'blocked_by_edge', detail: 'Target is not searchable.' },
        ],
      })
    );

    expect(payload.retailers.searched).toEqual(['Walmart', 'Best Buy']);
    expect(payload.retailers.failed).toHaveLength(2);
    expect(payload.retailers.failed.map((f) => f.retailer)).toEqual(['Etsy', 'Amazon']);
    // A model repeating a diagnostic code is worse than a sentence.
    expect(payload.retailers.failed[0].reason).not.toBe('missing_credentials');
    expect(payload.retailers.failed[0].reason).toBe('credentials are missing, so it was not searched');
    expect(payload.retailers.failed[1].reason).toBe('did not respond');
    expect(payload.retailers.unavailable).toHaveLength(1);
    expect(payload.retailers.unavailable[0].reason).toBe('Target is not searchable.');
  });
});

describe('formatSearchForMcp — limit and details', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      makeRanked(makeProduct(`Robot vacuum ${index}`), {
        best: makeOffer('walmart', { price: { amount: 100 + index, currency: 'USD' } }),
      })
    );

  it('silently caps products at MCP_MAX_RESULTS even when asked for more', () => {
    const payload = format(makeResponse(many(50)), { limit: 50 });

    expect(MCP_MAX_RESULTS).toBe(30);
    expect(payload.products).toHaveLength(MCP_MAX_RESULTS);
    expect(payload.returned).toBe(MCP_MAX_RESULTS);
  });

  it('keeps the ranked order it was given while capping', () => {
    const payload = format(makeResponse(many(50)), { limit: 3 });

    expect(payload.products.map((p) => p.title)).toEqual([
      'Robot vacuum 0',
      'Robot vacuum 1',
      'Robot vacuum 2',
    ]);
  });

  it('omits description and features unless details were requested', () => {
    const ranked = makeRanked(
      makeProduct('Robot vacuum', {
        description: 'A very long marketing paragraph.',
        features: ['Self-emptying', 'LiDAR'],
      }),
      { best: makeOffer('walmart', { price: { amount: 10, currency: 'USD' } }) }
    );

    const brief = format(makeResponse([ranked]), { details: false }).products[0];
    const full = format(makeResponse([ranked]), { details: true }).products[0];

    expect('description' in brief).toBe(false);
    expect('features' in brief).toBe(false);
    expect(full.description).toBe('A very long marketing paragraph.');
    expect(full.features).toEqual(['Self-emptying', 'LiDAR']);
  });

  it('truncates a long description to at most 400 characters ending in an ellipsis', () => {
    const description = `${'lorem ipsum '.repeat(60)}tail`;
    const ranked = makeRanked(makeProduct('Robot vacuum', { description }), {
      best: makeOffer('walmart', { price: { amount: 10, currency: 'USD' } }),
    });

    const product = format(makeResponse([ranked]), { details: true }).products[0];

    expect(product.description).toBeDefined();
    expect(product.description?.length).toBeLessThanOrEqual(400);
    expect(product.description?.endsWith('\u2026')).toBe(true);
  });
});

describe('formatSearchForMcp — cache freshness', () => {
  const onePriced = () =>
    makeRanked(makeProduct('Robot vacuum'), {
      best: makeOffer('walmart', { price: { amount: 10, currency: 'USD' } }),
    });

  it('marks a cached response so the model cannot call a stored price live', () => {
    // The orchestrator serves a hit from `defaultSearchCache` for up to five
    // minutes; the server instructions tell the model to date such a price.
    // Asserting absence matters too — a `cached: false` would be a claim of
    // freshness the pipeline never actually verified.
    const cached = format(makeResponse([onePriced()], { cacheHit: true }));
    const fresh = format(makeResponse([onePriced()]));

    expect(cached.cached).toBe(true);
    expect('cached' in fresh).toBe(false);
  });
});

describe('formatSearchForMcp — note', () => {
  const onePriced = () =>
    makeRanked(makeProduct('Robot vacuum'), {
      best: makeOffer('walmart', { price: { amount: 10, currency: 'USD' } }),
    });

  it('is absent for a clean results response', () => {
    expect(format(makeResponse([onePriced()])).note).toBeUndefined();
  });

  it('tells the model to ask the clarification question', () => {
    const payload = format(
      makeResponse([], {}, {
        status: 'clarification_required',
        clarification: { field: 'budget', question: 'How much?', reason: 'no budget' },
      })
    );

    expect(payload.note).toBeTruthy();
    expect(payload.note).toContain('How much?');
  });

  it('tells the model to broaden a no_results search and lists suggestions', () => {
    const payload = format(
      makeResponse([], {}, {
        status: 'no_results',
        suggestionForNoResults: ['drop the price filter', 'try "vacuum"'],
      })
    );

    expect(payload.suggestions).toEqual(['drop the price filter', 'try "vacuum"']);
    expect(payload.note).toBeTruthy();
    expect(payload.note).toContain('drop the price filter');
  });

  it('flags partial coverage when a retailer failed', () => {
    const payload = format(
      makeResponse([onePriced()], {
        providersFailed: [{ providerId: 'etsy', errorType: 'missing_credentials' }],
      })
    );

    expect(payload.note).toBeTruthy();
    expect(payload.note).toContain('Partial coverage');
  });

  it('reports a failed search and carries the error text', () => {
    const payload = format(
      makeResponse([], {}, { status: 'error', error: 'planner unavailable' })
    );

    expect(payload.error).toBe('planner unavailable');
    expect(payload.note).toBeTruthy();
    expect(payload.note).toContain('planner unavailable');
  });

  it('still gives the model a retry instruction when the error text is missing', () => {
    const payload = format(makeResponse([], {}, { status: 'error' }));

    expect(payload.note).toBeTruthy();
    expect(payload.note).toContain('Search failed');
  });
});
