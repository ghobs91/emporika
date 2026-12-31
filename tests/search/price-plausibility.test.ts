import { describe, it, expect } from 'vitest';
import {
  filterImplausibleOffers,
  isExternalShopifyOffer,
  IMPLAUSIBLE_PRICE_RATIO,
  ISOLATED_PRICE_FLOOR_RATIO,
  ISOLATED_PRICE_MIN_AMOUNT,
} from '@/search/price-plausibility';
import type { CanonicalProduct, NormalizedOffer } from '@/search/types';

let offerSeq = 0;

function makeOffer(overrides: Partial<NormalizedOffer> = {}): NormalizedOffer {
  offerSeq += 1;
  return {
    offerId: `offer-${offerSeq}`,
    providerId: 'walmart',
    providerProductId: `prod-${offerSeq}`,
    providerOfferId: `offer-ext-${offerSeq}`,
    title: 'Roborock Saros 20 Flow Robot Vacuum with Dock',
    condition: 'new',
    availability: 'in_stock',
    price: { amount: 1299.99, currency: 'USD' },
    evidence: {
      fieldsProvided: ['title', 'price', 'availability'],
      sourceSearches: ['robotic vacuum'],
    },
    uncertaintyFlags: [],
    ...overrides,
  };
}

function externalOffer(
  sellerName: string,
  amount: number,
  overrides: Partial<NormalizedOffer> = {}
): NormalizedOffer {
  offerSeq += 1;
  const sellerId = `gid://catalog/ExternalMerchant/${sellerName.toLowerCase().replace(/\W+/g, '')}`;
  return makeOffer({
    providerId: 'shopify',
    providerProductId: `gid://shopify/p/${offerSeq}`,
    providerOfferId: `gid://catalog/ExternalVariant/${offerSeq}`,
    seller: {
      id: sellerId,
      name: sellerName,
      type: 'retailer',
      domain: `${sellerName.toLowerCase().replace(/\W+/g, '')}.example`,
    },
    price: { amount, currency: 'USD' },
    ...overrides,
  });
}

function makeProduct(
  canonicalId: string,
  title: string,
  offers: NormalizedOffer[],
  brand?: string
): CanonicalProduct {
  return {
    canonicalId,
    identity: {
      title,
      brand,
      confidence: 'high',
      matchMethod: 'unmatched',
    },
    title,
    brand,
    offers,
    sourceProviders: [...new Set(offers.map((offer) => offer.providerId))],
    sourceSearches: ['test'],
    matchedFeatures: [],
    missingData: [],
    warnings: [],
  };
}

describe('price plausibility guard', () => {
  it('recognises external Shopify offers from their variant or seller id', () => {
    expect(isExternalShopifyOffer(externalOffer('shopabunda', 41.94))).toBe(true);
    expect(isExternalShopifyOffer(makeOffer())).toBe(false);
  });

  it('removes a monthly-payment external price when the same product has real offers', () => {
    const bad = externalOffer('shopabunda', 41.94, {
      title: 'Roborock Saros 20 Flow Robot Vacuum with Dock',
    });
    const real = externalOffer('MadeForDeals', 1299.99, {
      title: 'Roborock Saros 20 Flow Robot Vacuum with Dock',
    });
    const product = makeProduct('cp-1', bad.title, [bad, real], 'Roborock');

    const filtered = filterImplausibleOffers([product]);

    expect(filtered).toHaveLength(1);
    expect(filtered[0].offers).toEqual([real]);
  });

  it('never removes a native retailer offer, even when it is the cheapest', () => {
    const nativeCheap = makeOffer({ price: { amount: 41.94, currency: 'USD' } });
    const externalReal = externalOffer('MadeForDeals', 1299.99, {
      title: nativeCheap.title,
    });
    const product = makeProduct('cp-1', nativeCheap.title, [nativeCheap, externalReal], 'Roborock');

    const filtered = filterImplausibleOffers([product]);

    expect(filtered).toHaveLength(1);
    expect(filtered[0].offers).toHaveLength(2);
    expect(filtered[0].offers).toContain(nativeCheap);
  });

  it('does not compare offers with different conditions or currencies', () => {
    const usedCheap = externalOffer('shopabunda', 41.94, { condition: 'used' });
    const newReal = externalOffer('MadeForDeals', 1299.99, { condition: 'new' });
    const product = makeProduct('cp-1', usedCheap.title, [usedCheap, newReal], 'Roborock');

    expect(filterImplausibleOffers([product])[0].offers).toHaveLength(2);
  });

  it('uses the same model family across products when entity resolution splits them', () => {
    const bad = externalOffer('shopabunda', 43.55, {
      title: 'Roborock Saros 20 Sonic Robot Vacuum and Mop',
    });
    const real = externalOffer('Improvemint', 1299.99, {
      title: 'Roborock Saros 20 Flow Robot Vacuum and Mop',
    });
    const products = [
      makeProduct('cp-1', bad.title, [bad], 'Roborock'),
      makeProduct('cp-2', real.title, [real], 'Roborock'),
    ];

    const filtered = filterImplausibleOffers(products);

    expect(filtered.map((product) => product.canonicalId)).toEqual(['cp-2']);
  });

  it('does not flag a genuinely cheap budget model that shares only its brand', () => {
    const cheapSony = externalOffer('Cherry Picks', 9.99, {
      title: 'Sony ZX Series Wired On-Ear Headphones MDR-ZX110',
    });
    const expensiveSony = [379.99, 399.99, 419.99].map((amount, index) =>
      makeOffer({
        providerId: 'shopify',
        title: `Sony WH-1000XM${index + 4} Wireless Noise Canceling Headphones`,
        price: { amount, currency: 'USD' },
      })
    );
    const products = [
      makeProduct('cp-1', cheapSony.title, [cheapSony], 'Sony'),
      ...expensiveSony.map((offer, index) =>
        makeProduct(`cp-sony-${index}`, offer.title, [offer], 'Sony')
      ),
    ];

    expect(filterImplausibleOffers(products)).toHaveLength(4);
  });

  it('propagates a proven installment-price seller to its remaining main listings', () => {
    const suspect = 'shopabunda';
    const badA = externalOffer(suspect, 41.94, {
      title: 'Roborock Alpha X1 Robot Vacuum',
    });
    const realA = externalOffer('MadeForDeals', 1299.99, {
      title: 'Roborock Alpha X1 Robot Vacuum',
    });
    const badB = externalOffer(suspect, 32.26, {
      title: 'Roborock Beta X2 Robot Vacuum',
    });
    const realB = externalOffer('MadeForDeals', 1599.99, {
      title: 'Roborock Beta X2 Robot Vacuum',
    });
    const singletonBad = externalOffer(suspect, 62.5, {
      title: 'Roborock Gamma Robot Vacuum with Dock',
    });
    const accessoryBad = externalOffer(suspect, 15, {
      title: 'Replacement Filter for Roborock Robot Vacuum',
    });

    const products = [
      makeProduct('cp-1', badA.title, [badA, realA], 'Roborock'),
      makeProduct('cp-2', badB.title, [badB, realB], 'Roborock'),
      makeProduct('cp-3', singletonBad.title, [singletonBad], 'Roborock'),
      makeProduct('cp-4', accessoryBad.title, [accessoryBad], 'Roborock'),
    ];

    const filtered = filterImplausibleOffers(products);
    const cp3 = filtered.find((product) => product.canonicalId === 'cp-3');

    expect(cp3).toBeUndefined();
    expect(filtered.find((product) => product.canonicalId === 'cp-4')).toBeDefined();
  });

  it('refuses to propagate suspicion across a major retailer catalogue', () => {
    const amazonBad = externalOffer('Amazon', 41.94, {
      title: 'Roborock Alpha X1 Robot Vacuum',
    });
    const realA = externalOffer('MadeForDeals', 1299.99, {
      title: 'Roborock Alpha X1 Robot Vacuum',
    });
    const amazonBadB = externalOffer('Amazon', 32.26, {
      title: 'Roborock Beta X2 Robot Vacuum',
    });
    const realB = externalOffer('MadeForDeals', 1599.99, {
      title: 'Roborock Beta X2 Robot Vacuum',
    });
    const amazonCheapButReal = externalOffer('Amazon', 62.5, {
      title: 'Roborock Gamma Robot Vacuum with Dock',
    });

    const products = [
      makeProduct('cp-1', amazonBad.title, [amazonBad, realA], 'Roborock'),
      makeProduct('cp-2', amazonBadB.title, [amazonBadB, realB], 'Roborock'),
      makeProduct('cp-3', amazonCheapButReal.title, [amazonCheapButReal], 'Roborock'),
    ];

    const filtered = filterImplausibleOffers(products);

    expect(filtered.find((product) => product.canonicalId === 'cp-3')).toBeDefined();
  });

  it('rejects an isolated extreme outlier against the brand product-type median', () => {
    const bad = externalOffer('Roborock', 83.52, {
      title: 'roborock Q8 Max Robot Vacuum and Mop Cleaner, DuoRoller Brush, 5500Pa Suction',
    });
    const realOffers = [1299.99, 1499.99, 1599.99].map((amount, index) =>
      makeOffer({
        title: `Roborock Vacuum Model ${index} Robot Vacuum and Mop`,
        providerId: 'walmart',
        price: { amount, currency: 'USD' },
      })
    );
    const products = [
      makeProduct('cp-1', bad.title, [bad], 'Roborock'),
      ...realOffers.map((offer, index) =>
        makeProduct(`cp-real-${index}`, offer.title, [offer], 'Roborock')
      ),
    ];

    const filtered = filterImplausibleOffers(products);

    expect(filtered.find((product) => product.canonicalId === 'cp-1')).toBeUndefined();
    expect(filtered).toHaveLength(3);
  });

  it('keeps the thresholds conservative', () => {
    expect(IMPLAUSIBLE_PRICE_RATIO).toBe(0.2);
    expect(ISOLATED_PRICE_FLOOR_RATIO).toBe(0.15);
    expect(ISOLATED_PRICE_MIN_AMOUNT).toBe(20);
  });
});
