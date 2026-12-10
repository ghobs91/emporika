// ── Ranking engine tests ────────────────────────────────────────────────

import { describe, it, expect } from 'vitest';
import { rankProducts, toWireResults } from '@/search/ranker';
import { buildTasteVector, emptyLedger, facetsFor, recordVote } from '@/lib/taste/ledger';
import type { CanonicalProduct, SearchPlan, NormalizedOffer, ShopperPreferences } from '@/search/types';

function makeOffer(overrides: Partial<NormalizedOffer> = {}): NormalizedOffer {
  return {
    offerId: `offer-${Math.random()}`,
    providerId: 'walmart',
    providerProductId: '123',
    title: 'Test Product',
    condition: 'new',
    availability: 'in_stock',
    price: { amount: 49.99, currency: 'USD' },
    evidence: {
      fieldsProvided: ['title', 'price', 'availability'],
      sourceSearches: ['test shoes'],
    },
    uncertaintyFlags: [],
    ...overrides,
  };
}

function makeProduct(offers: NormalizedOffer[]): CanonicalProduct {
  return {
    canonicalId: 'cp-test',
    identity: {
      title: 'Test Product',
      confidence: 'high',
      matchMethod: 'gtin',
    },
    title: 'Test Product',
    offers,
    sourceProviders: ['walmart'],
    sourceSearches: ['test shoes'],
    matchedFeatures: [],
    missingData: [],
    warnings: [],
  };
}

const basePlan: SearchPlan = {
  version: '1',
  canonicalIntent: 'test',
  searches: [{ query: 'test', purpose: 'broad' }],
  sourceStrategy: { searchMode: 'all_eligible' },
  hardFilters: {},
  ranking: [
    { criterion: 'price', weight: 0.4 },
    { criterion: 'availability', weight: 0.3 },
    { criterion: 'condition', weight: 0.3 },
  ],
  confidence: 1,
};

describe('Ranking engine', () => {
  it('ranks products by score descending', () => {
    const productA = makeProduct([makeOffer({ price: { amount: 10, currency: 'USD' } })]);
    const productB = makeProduct([makeOffer({ price: { amount: 100, currency: 'USD' } })]);

    const ranked = rankProducts([productB, productA], basePlan);
    expect(ranked[0].rank).toBe(1);
    expect(ranked[0].productScore).toBeGreaterThanOrEqual(ranked[1].productScore);
  });

  it('penalizes missing price data', () => {
    const withPrice = makeProduct([makeOffer({ price: { amount: 50, currency: 'USD' } })]);
    const withoutPrice = makeProduct([makeOffer({ price: undefined })]);

    const ranked = rankProducts([withPrice, withoutPrice], basePlan);
    expect(ranked[0].product).toBe(withPrice);
  });

  it('rewards in-stock over out-of-stock', () => {
    const inStock = makeProduct([makeOffer({ availability: 'in_stock' })]);
    const outOfStock = makeProduct([makeOffer({ availability: 'out_of_stock' })]);

    const ranked = rankProducts([outOfStock, inStock], basePlan);
    expect(ranked[0].product).toBe(inStock);
  });

  it('rewards new condition over used by default', () => {
    const newItem = makeProduct([makeOffer({ condition: 'new' })]);
    const usedItem = makeProduct([makeOffer({ condition: 'used' })]);

    const ranked = rankProducts([usedItem, newItem], basePlan);
    expect(ranked[0].product).toBe(newItem);
  });

  it('ranks by landed cost (price + shipping), not sticker price', () => {
    const cheapPlusShip = makeProduct([
      makeOffer({
        price: { amount: 90, currency: 'USD' },
        fulfillment: { shippingSupported: true, shippingCost: { amount: 20, currency: 'USD' } },
      }),
    ]);
    const flatHundred = makeProduct([
      makeOffer({
        price: { amount: 100, currency: 'USD' },
        fulfillment: { shippingSupported: true, shippingCost: { amount: 0, currency: 'USD' } },
      }),
    ]);

    const ranked = rankProducts([cheapPlusShip, flatHundred], basePlan);
    expect(ranked[0].product).toBe(flatHundred);
  });

  it('scores prices above $1000 on a sane bounded curve', () => {
    const mid = makeProduct([makeOffer({ price: { amount: 1200, currency: 'USD' } })]);
    const high = makeProduct([makeOffer({ price: { amount: 2500, currency: 'USD' } })]);

    const ranked = rankProducts([high, mid], basePlan);
    expect(ranked[0].product).toBe(mid);
    expect(ranked[0].productScore).toBeGreaterThan(0);
    expect(ranked[1].productScore).toBeGreaterThan(0);
  });

  it('treats unknown shipping as sticker price (no penalty, no bonus)', () => {
    const withShip = makeProduct([
      makeOffer({
        price: { amount: 100, currency: 'USD' },
        fulfillment: { shippingSupported: true, shippingCost: { amount: 10, currency: 'USD' } },
      }),
    ]);
    const unknownShip = makeProduct([
      makeOffer({
        price: { amount: 100, currency: 'USD' },
        fulfillment: { shippingSupported: true },
      }),
    ]);

    const ranked = rankProducts([withShip, unknownShip], basePlan);
    expect(ranked[0].product).toBe(unknownShip);
  });

  it('produces deterministic results', () => {
    const offers = [makeOffer(), makeOffer({ providerId: 'bestbuy' })];
    const product = makeProduct(offers);

    const result1 = rankProducts([product], basePlan);
    const result2 = rankProducts([product], basePlan);

    expect(result1[0].productScore).toBe(result2[0].productScore);
  });

  it('provides score breakdown for every product', () => {
    const product = makeProduct([makeOffer()]);
    const ranked = rankProducts([product], basePlan);

    expect(ranked[0].scoreBreakdown?.length ?? 0).toBeGreaterThan(0);
    expect((ranked[0].scoreBreakdown ?? []).every(b => typeof b.weightedContribution === 'number')).toBe(true);
  });

  it('does not emit generic "competitively priced" / "brand new" labels', () => {
    const product = makeProduct([makeOffer()]);
    const ranked = rankProducts([product], basePlan);
    const labels = [...ranked[0].reasonsToChoose, ...ranked[0].tradeoffs];

    expect(labels.some(l => /competitively priced/i.test(l))).toBe(false);
    expect(labels.some(l => /brand new/i.test(l))).toBe(false);
  });

  it('emits Free shipping when the best offer ships free', () => {
    const product = makeProduct([
      makeOffer({ fulfillment: { shippingSupported: true, shippingCost: { amount: 0, currency: 'USD' } } }),
    ]);
    const ranked = rankProducts([product], basePlan);
    expect(ranked[0].reasonsToChoose).toContain('Free shipping');
  });

  it('labels the lowest delivered price when a product has multiple offers', () => {
    const cheap = makeOffer({
      providerId: 'walmart',
      providerProductId: 'w',
      price: { amount: 90, currency: 'USD' },
      fulfillment: { shippingSupported: true, shippingCost: { amount: 0, currency: 'USD' } },
    });
    const pricey = makeOffer({
      providerId: 'bestbuy',
      providerProductId: 'b',
      price: { amount: 120, currency: 'USD' },
      fulfillment: { shippingSupported: true, shippingCost: { amount: 0, currency: 'USD' } },
    });

    const ranked = rankProducts([makeProduct([cheap, pricey])], basePlan);
    expect(ranked[0].reasonsToChoose).toContain('Lowest delivered price of 2 offers');
  });
});

describe('Ranking engine — learned taste', () => {
  function tasteVectorLikingHeadphones() {
    const now = Date.now();
    const ledger = recordVote(
      emptyLedger(),
      facetsFor({ id: 'seed', name: 'Wireless Headphones', brand: 'Sony', price: 199 }),
      'up',
      { now }
    );
    return buildTasteVector(ledger, undefined, { now });
  }

  it('adds a taste term and says why, without touching the hard filters', () => {
    const headphones = { ...makeProduct([makeOffer({ title: 'Wireless Headphones' })]), title: 'Wireless Headphones' };
    const toaster = { ...makeProduct([makeOffer()]), title: 'Stainless Toaster' };
    const sansTaste = rankProducts([toaster, headphones], basePlan);
    const withTaste = rankProducts([toaster, headphones], basePlan, {
      taste: tasteVectorLikingHeadphones(),
    } as ShopperPreferences);

    const byId = new Map(withTaste.map((entry) => [entry.product.title, entry]));
    const plain = new Map(sansTaste.map((entry) => [entry.product.title, entry]));
    expect(byId.get('Wireless Headphones')!.productScore).toBeGreaterThan(
      plain.get('Wireless Headphones')!.productScore
    );
    const breakdown = byId.get('Wireless Headphones')?.scoreBreakdown ?? [];
    expect(breakdown.some((line) => /headphone/i.test(line.reason ?? ''))).toBe(true);
  });

  it('drops a downvoted product from the results entirely', () => {
    const now = Date.now();
    const ledger = recordVote(
      emptyLedger(),
      facetsFor({ id: 'cp-test', name: 'Stainless Toaster' }),
      'down',
      { now }
    );
    const vector = buildTasteVector(ledger, undefined, { now });
    const ranked = rankProducts([makeProduct([makeOffer()])], basePlan, {
      taste: vector,
    } as ShopperPreferences);
    expect(ranked).toHaveLength(0);
  });

  it('drops a whole suppressed product type, not just the voted product', () => {
    const now = Date.now();
    let ledger = recordVote(
      emptyLedger(),
      facetsFor({ id: 'rug-a', name: 'Washable Area Rug 5x7', price: 79 }),
      'down',
      { now }
    );
    ledger = recordVote(
      ledger,
      facetsFor({ id: 'rug-b', name: 'Shag Area Rug 8x10', price: 149 }),
      'down',
      { now }
    );
    const vector = buildTasteVector(ledger, undefined, { now });

    const sibling = { ...makeProduct([makeOffer()]), title: 'Vintage Distressed Area Rug' };
    const toaster = { ...makeProduct([makeOffer()]), title: 'Stainless Toaster' };
    const ranked = rankProducts([sibling, toaster], basePlan, {
      taste: vector,
    } as ShopperPreferences);

    // The sibling was never voted on, but its type was suppressed twice.
    expect(ranked.map((entry) => entry.product.title)).toEqual(['Stainless Toaster']);
  });
});

describe('toWireResults', () => {
  it('strips score breakdowns but preserves everything else', () => {
    const product = makeProduct([makeOffer(), makeOffer({ providerId: 'bestbuy' })]);
    const ranked = rankProducts([product], basePlan);

    const wire = toWireResults(ranked);

    expect(wire).toHaveLength(1);
    expect(wire[0].scoreBreakdown).toBeUndefined();
    expect(wire[0].bestOffer?.scoreBreakdown).toBeUndefined();
    for (const alt of wire[0].alternateOffers) {
      expect(alt.scoreBreakdown).toBeUndefined();
    }

    // Core fields survive
    expect(wire[0].rank).toBe(1);
    expect(wire[0].product.canonicalId).toBe('cp-test');
    expect(wire[0].bestOffer?.offer.providerId).toBeDefined();
    expect(wire[0].alternateOffers).toHaveLength(1);
  });

  it('does not mutate the input ranked list', () => {
    const product = makeProduct([makeOffer()]);
    const ranked = rankProducts([product], basePlan);

    toWireResults(ranked);

    expect(ranked[0].scoreBreakdown?.length).toBeGreaterThan(0);
    expect(ranked[0].bestOffer?.scoreBreakdown?.length).toBeGreaterThan(0);
  });
});

describe('Ranking robustness against malformed provider data', () => {
  // Some retailer payloads return a price object with no usable amount
  // (unavailable Best Buy listings were observed to do this). Ranking must
  // penalise it, not throw — a throw takes down the entire search response.
  const malformed = makeOffer({
    price: { currency: 'USD' } as unknown as NormalizedOffer['price'],
  });

  it('does not throw on a price object without an amount', () => {
    expect(() => rankProducts([makeProduct([malformed])], basePlan)).not.toThrow();
  });

  it('scores a missing amount below a real price', () => {
    const broken = rankProducts([makeProduct([makeOffer({
      offerId: 'broken',
      price: { currency: 'USD' } as unknown as NormalizedOffer['price'],
    })])], basePlan);
    const priced = rankProducts([makeProduct([makeOffer({
      offerId: 'priced',
      price: { amount: 20, currency: 'USD' },
    })])], basePlan);

    expect(broken[0].productScore).toBeLessThan(priced[0].productScore);
    expect(broken[0].bestOffer?.reasonsToChoose.join(' ')).not.toContain('NaN');
  });

  it('does not treat a malformed price as the lowest delivered offer', () => {
    const result = rankProducts([
      makeProduct([
        makeOffer({ offerId: 'a', price: { currency: 'USD' } as unknown as NormalizedOffer['price'] }),
        makeOffer({ offerId: 'b', price: { amount: 40, currency: 'USD' } }),
      ]),
    ], basePlan);

    // The real-price offer must win; an unknown price is not "cheapest".
    expect(result[0].bestOffer?.offer.offerId).toBe('b');
  });
});

describe('featureMatch criterion', () => {
  function featureReason(product: ReturnType<typeof rankProducts>[number]): string {
    return (
      product.scoreBreakdown?.find((entry) => entry.criterion === 'featureMatch')?.reason ?? ''
    );
  }

  function featurePlan(features: string[]): SearchPlan {
    return {
      ...basePlan,
      hardFilters: { requiredFeatures: features },
      ranking: [{ criterion: 'featureMatch', weight: 1 }],
    };
  }

  it('matches requested features against mined properties, in any order', () => {
    const product = makeProduct([
      makeOffer({
        title: 'Roborock Qrevo Curv Robot Vacuum',
        specifications: [{ label: 'Mop Type', value: 'Roller' }],
        features: ['Roller Mop'],
      }),
    ]);

    const ranked = rankProducts([product], featurePlan(['roller mop']));
    expect(featureReason(ranked[0])).toBe('Matched 1/1 requested features');
  });

  it('matches hyphenated feature text in the description', () => {
    const product = makeProduct([
      makeOffer({
        title: 'Robot Vacuum',
        description: 'A self-emptying base with a roller mop.',
      }),
    ]);

    const ranked = rankProducts([product], featurePlan(['self emptying', 'roller mop']));
    expect(featureReason(ranked[0])).toBe('Matched 2/2 requested features');
  });

  it('never matches the names of provided fields', () => {
    // Regression: the haystack used to be `evidence.fieldsProvided`, so the
    // word "price" (a field name) scored as a matched feature.
    const product = makeProduct([makeOffer({ title: 'Plain Vacuum' })]);

    const ranked = rankProducts([product], featurePlan(['price']));
    expect(featureReason(ranked[0])).toBe('Matched 0/1 requested features');
  });
});
