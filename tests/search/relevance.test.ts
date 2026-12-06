// ── Query relevance tests ───────────────────────────────────────────────
//
// Pins the behaviour that the live bug turned on: a query naming one model
// must not answer with another model's ink, and must not let review counts or
// price decide which of those two is "best".

import { describe, it, expect } from 'vitest';
import {
  bestTitleRelevance,
  extractQueryRelevance,
  relevanceVerdict,
  scoreTitleRelevance,
} from '@/search/relevance';
import { applyHardFilters } from '@/search/filter';
import { rankProducts } from '@/search/ranker';
import { assembleRanked } from '@/search/orchestrator';
import type { CanonicalProduct, NormalizedOffer, SearchPlan } from '@/search/types';

function makeOffer(overrides: Partial<NormalizedOffer> = {}): NormalizedOffer {
  return {
    offerId: `offer-${Math.random().toString(36).slice(2, 8)}`,
    providerId: 'walmart',
    providerProductId: `p-${Math.random().toString(36).slice(2, 8)}`,
    title: 'Generic Product',
    condition: 'new',
    availability: 'in_stock',
    price: { amount: 100, currency: 'USD' },
    evidence: { fieldsProvided: ['title', 'price'], sourceSearches: ['hp smart tank 5001'] },
    uncertaintyFlags: [],
    ...overrides,
  };
}

function makeProduct(title: string, overrides: Partial<NormalizedOffer> = {}): CanonicalProduct {
  const offer = makeOffer({ title, ...overrides });
  return {
    canonicalId: `cp-${Math.random().toString(36).slice(2, 8)}`,
    identity: { title, confidence: 'high', matchMethod: 'normalized_title' },
    title,
    offers: [offer],
    sourceProviders: [offer.providerId],
    sourceSearches: ['hp smart tank 5001'],
    matchedFeatures: [],
    missingData: [],
    warnings: [],
  };
}

const MODEL_QUERY = 'HP - Smart Tank 5001';
const query = extractQueryRelevance(MODEL_QUERY);

// The plan a deterministic fallback builds for this query.
const plan: SearchPlan = {
  version: '1',
  canonicalIntent: MODEL_QUERY,
  searches: [{ query: 'hp smart tank 5001', purpose: 'broad' }],
  sourceStrategy: { searchMode: 'all_eligible' },
  hardFilters: { preferredBrands: ['hp'] },
  ranking: [
    { criterion: 'price', weight: 0.2 },
    { criterion: 'featureMatch', weight: 0.2 },
    { criterion: 'availability', weight: 0.15 },
    { criterion: 'shipping', weight: 0.1 },
    { criterion: 'condition', weight: 0.15 },
    { criterion: 'seller', weight: 0.1 },
    { criterion: 'brandPreference', weight: 0.15 },
  ],
  confidence: 1,
};

describe('extractQueryRelevance', () => {
  it('keeps the distinctive words and the model number', () => {
    expect(query.contentTokens).toEqual(['smart', 'tank', '5001']);
    expect(query.modelTokens).toEqual(['5001']);
    expect(query.wantsAccessory).toBe(false);
  });

  it('drops brand names, because every listing in a brand\'s catalogue has them', () => {
    expect(extractQueryRelevance('HP').contentTokens).toEqual([]);
  });

  it('drops stopwords and duplicates', () => {
    expect(extractQueryRelevance('the best new 4k monitor for gaming').contentTokens).toEqual([
      '4k',
      'monitor',
      'gaming',
    ]);
  });

  it('recognizes an accessory query', () => {
    expect(extractQueryRelevance('hp 564xl ink cartridge').wantsAccessory).toBe(true);
  });
});

describe('scoreTitleRelevance', () => {
  it('scores the exact model 1.0', () => {
    const scored = scoreTitleRelevance(
      'HP Smart Tank 5001 Wireless All-in-One Printer',
      query
    );
    expect(scored.score).toBe(1);
    expect(scored.exactModel).toBe(true);
    expect(scored.missingTokens).toEqual([]);
  });

  it('scores a same-family printer below the exact model', () => {
    const scored = scoreTitleRelevance(
      'HP Smart Tank 5102 Wireless All-in-One Ink Tank Printer',
      query
    );
    expect(scored.score).toBeCloseTo(0.5, 5);
    expect(scored.exactModel).toBe(false);
    expect(scored.missingTokens).toEqual(['5001']);
  });

  it('scores an unrelated printer at 0', () => {
    expect(scoreTitleRelevance('Brother Monochrome Laser Printer', query).score).toBe(0);
  });

  it('treats a consumable as an accessory even when it names the brand', () => {
    const scored = scoreTitleRelevance('HP - 564XL High-Yield Ink Cartridge - Black', query);
    expect(scored.isAccessory).toBe(true);
    expect(scored.accessoryMismatch).toBe(true);
    // 564xl matches nothing in the query, and being ink caps it further.
    expect(scored.score).toBe(0);
  });

  it('does not mistake "Cartridge-Free" printers for accessories', () => {
    const scored = scoreTitleRelevance(
      'HP Smart Tank 6001 Wireless All-in-One Cartridge-Free Ink Tank Printer',
      query
    );
    expect(scored.isAccessory).toBe(false);
    expect(scored.accessoryMismatch).toBe(false);
  });

  it('only matches the model number as a whole token', () => {
    const family = scoreTitleRelevance('HP Smart Tank 5000 All-in-One Printer', query);
    expect(family.matchedTokens).not.toContain('5001');
  });
});

describe('accessory detection beyond printers', () => {
  const macQuery = extractQueryRelevance('mac mini m4');

  it('treats a dock for the device as an accessory', () => {
    const scored = scoreTitleRelevance('Mac Mini M4 Dock with 8TB NVMe SSD Expansion', macQuery);
    expect(scored.isAccessory).toBe(true);
    expect(scored.accessoryMismatch).toBe(true);
  });

  it('treats a stand hub for the device as an accessory', () => {
    expect(
      scoreTitleRelevance('Mac Mini M4 Stand Hub with SSD Enclosure', macQuery).isAccessory
    ).toBe(true);
  });

  it('treats a case "for" the device as an accessory', () => {
    expect(
      scoreTitleRelevance('Packmini Travel Case for Apple Mac mini (M4, M4 Pro)', macQuery)
        .isAccessory
    ).toBe(true);
  });

  it('does not treat the device sold with a stand as an accessory', () => {
    const monitorQuery = extractQueryRelevance('monitor');
    expect(
      scoreTitleRelevance('Dell UltraSharp 27 Monitor with Stand', monitorQuery).isAccessory
    ).toBe(false);
  });

  it('keeps docks when the shopper asked for one', () => {
    const dockQuery = extractQueryRelevance('mac mini dock');
    expect(
      scoreTitleRelevance('Mac Mini M4 Dock with 8TB NVMe SSD Expansion', dockQuery)
        .accessoryMismatch
    ).toBe(false);
  });
});

describe('relevanceVerdict', () => {
  it('drops a listing that shares no query term when a model was named', () => {
    const verdict = relevanceVerdict(
      query,
      scoreTitleRelevance('Dell UltraSharp 27 Monitor', query)
    );
    expect(verdict.drop).toBe(true);
  });

  it('drops a consumable listing for a different model', () => {
    const verdict = relevanceVerdict(
      query,
      scoreTitleRelevance('HP 31 32XL Ink Bottle Set for Smart Tank 7602 7301 Printer', query)
    );
    expect(verdict.drop).toBe(true);
  });

  it('keeps a same-family printer (a relative the shopper may accept)', () => {
    expect(
      relevanceVerdict(
        query,
        scoreTitleRelevance('HP Smart Tank 5102 Wireless All-in-One Printer', query)
      ).drop
    ).toBe(false);
  });

  it('keeps accessories when the shopper asked for one', () => {
    const inkQuery = extractQueryRelevance('hp 564xl ink cartridge');
    expect(
      relevanceVerdict(inkQuery, scoreTitleRelevance('HP 564XL Ink Cartridge - Black', inkQuery))
        .drop
    ).toBe(false);
  });

  it('never gates category queries — retailers answer those with synonyms', () => {
    const categoryQuery = extractQueryRelevance('tv stand');
    expect(
      relevanceVerdict(
        categoryQuery,
        scoreTitleRelevance('Popular Entertainment Console Beta', categoryQuery)
      ).drop
    ).toBe(false);
  });
});

describe('bestTitleRelevance', () => {
  it('uses the best-titled offer in the cluster', () => {
    const best = bestTitleRelevance(
      [
        { title: 'HP 564XL Ink Cartridge' },
        { title: 'HP Smart Tank 5001 All-in-One Printer' },
      ],
      query
    );
    expect(best.exactModel).toBe(true);
    expect(best.score).toBe(1);
  });
});

describe('applyHardFilters relevance gate', () => {
  it('removes an ink cartridge for a specific-model query', () => {
    const result = applyHardFilters(
      makeProduct('HP - 564XL High-Yield Ink Cartridge - Black'),
      plan
    );
    expect(result.passed).toBe(false);
    expect(result.reason).toMatch(/consumable|None of the query terms/i);
  });

  it('keeps the exact model', () => {
    expect(
      applyHardFilters(
        makeProduct('HP Smart Tank 5001 Wireless All-in-One Printer'),
        plan
      ).passed
    ).toBe(true);
  });
});

describe('rankProducts relevance', () => {
  it('ranks the exact model above a cheaper cartridge claim', () => {
    const cartridge = makeProduct('HP 950XL High-Yield Ink Cartridge - Black', {
      price: { amount: 5.89, currency: 'USD' },
      reviewCount: 50000,
      rating: 4.9,
    });
    const printer = makeProduct('HP Smart Tank 5001 Wireless All-in-One Printer', {
      price: { amount: 169.99, currency: 'USD' },
      reviewCount: 12,
      rating: 4.1,
    });

    const ranked = rankProducts([cartridge, printer], plan);
    expect(ranked[0].product.title).toBe('HP Smart Tank 5001 Wireless All-in-One Printer');
    expect(ranked[0].relevanceScore).toBe(1);
    expect(ranked[1].relevanceScore!).toBeLessThan(0.5);
  });

  it('reports relevance in the score breakdown', () => {
    const ranked = rankProducts(
      [makeProduct('HP Smart Tank 5001 Wireless All-in-One Printer')],
      plan
    );
    const entry = ranked[0].scoreBreakdown?.find(b => b.criterion === 'queryRelevance');
    expect(entry?.reason).toMatch(/Exact model match/);
  });
});

describe('assembleRanked sort tiers', () => {
  it('keeps an exact match above a far more popular relative under most-popular', () => {
    const family = makeOffer({
      providerId: 'walmart',
      providerProductId: 'w-family',
      title: 'HP Smart Tank 5102 Wireless All-in-One Printer',
      price: { amount: 149.99, currency: 'USD' },
      reviewCount: 59023,
      rating: 4.9,
    });
    const exact = makeOffer({
      providerId: 'bestbuy',
      providerProductId: 'b-exact',
      title: 'HP Smart Tank 5001 Wireless All-in-One Printer',
      price: { amount: 169.99, currency: 'USD' },
      reviewCount: 308,
      rating: 4.5,
    });

    const result = assembleRanked([family, exact], plan, undefined, 10, 'most-popular');
    expect(result.ranked[0].product.title).toMatch(/5001/);
  });

  it('still lets reviews decide between equally relevant products', () => {
    const quiet = makeOffer({
      providerId: 'walmart',
      providerProductId: 'w-quiet',
      title: 'HP Smart Tank 5001 Wireless All-in-One Printer',
      reviewCount: 10,
    });
    const loud = makeOffer({
      providerId: 'bestbuy',
      providerProductId: 'b-loud',
      title: 'HP Smart Tank 5001 All-in-One Inkjet Printer',
      reviewCount: 9000,
    });

    const result = assembleRanked([quiet, loud], plan, undefined, 10, 'most-popular');
    expect(result.ranked[0].product.reviewCount).toBe(9000);
  });
});
