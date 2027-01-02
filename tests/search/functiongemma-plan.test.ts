import { describe, expect, it } from 'vitest';
import {
  applyExplicitSortCue,
  fallbackParseShoppingPlan,
  parsePlanWithFallback,
  parseShoppingSearchPlan,
} from '@/lib/queryPlanner/parser';
import {
  mapShoppingSort,
  providerConstraintsFromPlan,
  shoppingPlanToFacetHints,
  shoppingPlanToProductFilters,
  shoppingPlanToSearchRequest,
} from '@/lib/queryPlanner/adapter';
import { filterByExclusions } from '@/lib/queryPlanner/post-filter';

const CALL =
  '<start_function_call>call:plan_shopping_search{' +
  'brand:<escape>sony<escape>,' +
  'clean_query:<escape>noise cancelling headphones<escape>,' +
  'condition:<escape>refurbished<escape>,' +
  'exclude:[<escape>leather<escape>,<escape>beats<escape>],' +
  'include:[<escape>wireless<escape>,<escape>over ear<escape>],' +
  'price_max:250,' +
  'sort:<escape>price_asc<escape>' +
  '}<end_function_call>';

describe('FunctionGemma shopping plan parser', () => {
  it('parses escaped string values, arrays and numeric literals', () => {
    expect(parseShoppingSearchPlan(CALL)).toEqual({
      brand: 'sony',
      clean_query: 'noise cancelling headphones',
      condition: 'refurbished',
      exclude: ['leather', 'beats'],
      include: ['wireless', 'over ear'],
      price_max: 250,
      sort: 'price_asc',
    });
  });

  it('normalizes open box spellings and string prices', () => {
    const raw =
      '<start_function_call>call:plan_shopping_search{' +
      'clean_query:<escape>ipad pro<escape>,' +
      'condition:<escape>open box<escape>,' +
      'price_min:<escape>$100<escape>,' +
      'price_max:<escape>1,200<escape>,' +
      'sort:<escape>rating<escape>' +
      '}<end_function_call>';
    const plan = parseShoppingSearchPlan(raw);
    expect(plan?.condition).toBe('open_box');
    expect(plan?.price_min).toBe(100);
    expect(plan?.price_max).toBe(1200);
    expect(plan?.sort).toBe('rating');
  });

  it('accepts omitted optional keys and rejects invalid ranges', () => {
    const minimal =
      '<start_function_call>call:plan_shopping_search{' +
      'clean_query:<escape>desk lamp<escape>,' +
      'condition:<escape>any<escape>,' +
      'sort:<escape>relevance<escape>' +
      '}<end_function_call>';
    expect(parseShoppingSearchPlan(minimal)).toEqual({
      clean_query: 'desk lamp',
      condition: 'any',
      sort: 'relevance',
    });
    const badRange =
      '<start_function_call>call:plan_shopping_search{' +
      'clean_query:<escape>desk lamp<escape>,' +
      'condition:<escape>any<escape>,' +
      'price_min:200,' +
      'price_max:100,' +
      'sort:<escape>relevance<escape>' +
      '}<end_function_call>';
    expect(parseShoppingSearchPlan(badRange)).toBeNull();
  });

  it('parses escaped newlines and identifier values without corrupting JSON', () => {
    const raw =
      '<start_function_call>call:plan_shopping_search{' +
      'clean_query:<escape>headphones\\nwireless<escape>,' +
      'identifier:<escape>WH1000XM5<escape>,' +
      'condition:<escape>new<escape>,' +
      'sort:<escape>relevance<escape>' +
      '}<end_function_call>';
    const plan = parseShoppingSearchPlan(raw);
    expect(plan?.identifier).toBe('WH1000XM5');
    expect(plan?.clean_query).toContain('wireless');
  });
});

describe('fallback shopping plan parser', () => {
  it('extracts exclusions, condition, price bounds, brand, and sort', () => {
    const plan = fallbackParseShoppingPlan(
      'used sony wireless headphones under $200 not leather cheapest'
    );
    expect(plan.condition).toBe('used');
    expect(plan.price_max).toBe(200);
    expect(plan.sort).toBe('price_asc');
    expect(plan.exclude).toContain('leather');
    expect(plan.brand?.toLowerCase()).toBe('sony');
    expect(plan.clean_query.toLowerCase()).toContain('headphones');
    expect(plan.clean_query.toLowerCase()).not.toContain('leather');
  });

  it('does not treat "New Balance" as condition new', () => {
    const plan = fallbackParseShoppingPlan('new balance 327 sneakers');
    expect(plan.condition).toBe('any');
    expect(plan.clean_query.toLowerCase()).toContain('new balance');
  });

  it('routes non- terms into exclude and exact model numbers into identifier', () => {
    const plan = fallbackParseShoppingPlan('non leather, WH1000XM5 headphones');
    expect(plan.exclude).toContain('leather');
    expect(plan.identifier).toBe('WH1000XM5');
    expect(plan.include ?? []).not.toContain('leather');
  });

  it('keeps a BTU constraint out of price_max and in the include hints', () => {
    const plan = fallbackParseShoppingPlan(
      'ductless mini split with less than 10000 BTU'
    );
    expect(plan.price_max).toBeUndefined();
    expect(plan.price_min).toBeUndefined();
    expect(plan.clean_query).toBe('ductless mini split with less than 10000 BTU');
    expect(plan.include).toContain('less than 10000 BTU');
  });

  it('keeps a price bound when a dollar sign marks it as money', () => {
    const plan = fallbackParseShoppingPlan('ductless mini split under $1000');
    expect(plan.price_max).toBe(1000);
    expect(plan.clean_query).not.toContain('1000');
  });

  it('prefers a valid model call over the fallback', () => {
    const result = parsePlanWithFallback('anything', CALL);
    expect(result.source).toBe('functiongemma');
    expect(result.plan.brand).toBe('sony');
    const fallback = parsePlanWithFallback('red shoes under $40', null);
    expect(fallback.source).toBe('fallback');
    expect(fallback.plan.price_max).toBe(40);
  });
});

describe('shopping plan adapter', () => {
  const plan = {
    clean_query: 'headphones',
    include: ['wireless'],
    exclude: ['leather'],
    brand: 'Sony',
    identifier: 'WH1000XM5',
    condition: 'refurbished' as const,
    price_min: 50,
    price_max: 250,
    sort: 'price_asc' as const,
  };

  it('treats a UI-selected sort as an explicit ordering (no coverage reorder)', () => {
    const request = shoppingPlanToSearchRequest(
      {
        clean_query: 'robot vacuum',
        condition: 'any',
        sort: 'relevance',
      },
      { sort: 'price-asc' }
    );
    expect(request.sort).toBe('price-asc');
    expect(request.preferences?.providerCoverage).toBe(0);
  });

  it('maps sort values', () => {
    expect(mapShoppingSort('price_asc')).toBe('price-asc');
    expect(mapShoppingSort('price_desc')).toBe('price-desc');
    expect(mapShoppingSort('rating')).toBe('rating-desc');
    expect(mapShoppingSort('relevance')).toBe('relevance');
  });

  it('uses deterministic explicit sort cues when the model leaves relevance', () => {
    const plan = {
      clean_query: 'monitor',
      include: ['4k', 'free shipping'],
      condition: 'any' as const,
      sort: 'relevance' as const,
    };
    expect(
      applyExplicitSortCue('cheapest 4k usb-c monitor with free shipping', plan).sort
    ).toBe('price_asc');
  });

  it('maps plan to SearchRequest, candidate plan, filters and facet hints', () => {
    const request = shoppingPlanToSearchRequest(plan, {
      includedProviders: ['ebay'],
      maxResults: 50,
      destination: { country: 'US', postalCode: '10001' },
    });
    expect(request.query).toBe('headphones');
    expect(request.sort).toBe('price-asc');
    expect(request.preferences?.includedProviders).toEqual(['ebay']);
    expect(request.preferences?.budget).toEqual({
      min: 50,
      max: 250,
      currency: 'USD',
    });
    expect(request.candidatePlan?.hardFilters).toMatchObject({
      minPrice: 50,
      maxPrice: 250,
      preferredBrands: ['Sony'],
      exclusions: ['leather'],
      identifier: 'WH1000XM5',
    });
    expect(request.candidatePlan?.hardFilters.requiredFeatures).toBeUndefined();
    expect(request.preferences?.priorities).toEqual(['wireless']);
    expect(request.candidatePlan?.hardFilters.allowedConditions).toBeUndefined();
    expect(request.preferences?.allowedConditions).toBeUndefined();

    expect(shoppingPlanToProductFilters(plan)).toEqual({
      minPrice: 50,
      maxPrice: 250,
    });
    expect(shoppingPlanToFacetHints(plan)).toEqual({
      brands: ['Sony'],
      requiredFeatures: ['wireless'],
    });
  });

  it('searches the shopper query and leaves feature hints out of provider constraints', () => {
    const request = shoppingPlanToSearchRequest(plan, {
      originalQuery: 'cheap sony headphones with wireless',
    });
    expect(request.query).toBe('cheap sony headphones with wireless');
    expect(request.candidatePlan?.searches[0].query).toBe(
      'cheap sony headphones with wireless'
    );
    expect(request.candidatePlan?.hardFilters.requiredFeatures).toBeUndefined();
    expect(request.preferences?.priorities).toEqual(['wireless']);
    expect(providerConstraintsFromPlan(request.candidatePlan!)).toEqual({
      excludeTerms: ['leather'],
      identifier: 'WH1000XM5',
    });
  });

  it('keeps numeric spec hints for facet resolution but not provider query terms', () => {
    const numericPlan = {
      clean_query: 'ductless mini split',
      include: ['less than 10000 BTU', 'inverter'],
      condition: 'any' as const,
      sort: 'relevance' as const,
    };
    const request = shoppingPlanToSearchRequest(numericPlan);
    expect(request.candidatePlan?.hardFilters.requiredFeatures).toBeUndefined();
    expect(request.preferences?.priorities).toEqual(['inverter']);
    expect(providerConstraintsFromPlan(request.candidatePlan!)).not.toHaveProperty(
      'includeTerms'
    );
    expect(shoppingPlanToFacetHints(numericPlan)).toEqual({
      requiredFeatures: ['less than 10000 BTU', 'inverter'],
    });
  });

  it('applies exclusion terms post-fetch across title, brand and specs', () => {
    const products = [
      { title: 'Wireless Headphones', brand: 'Sony', specifications: [{ label: 'Material', value: 'Plastic' }] },
      { title: 'Wireless Headphones', brand: 'Sony', specifications: [{ label: 'Material', value: 'Leather' }] },
    ];
    const filtered = filterByExclusions(products, ['leather']);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].specifications?.[0].value).toBe('Plastic');
  });
});
