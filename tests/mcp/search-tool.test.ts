// ── MCP search tool input contract tests ───────────────────────────────
//
// The tool only chooses what to *ask*; these tests pin that mapping and the two
// invariants that are easy to regress:
//   • a retailer filter naming only unsearchable stores is refused rather than
//     widened to the default roster (a model must not receive prices from
//     stores it explicitly did not ask for);
//   • provider coverage is turned off whenever the caller asked for a specific
//     ordering — a "price low to high" result that ends 9.99, 26.99, 9.99
//     breaks the one promise that ordering makes.
//
// Retailer availability depends on deployment credentials, so it is mocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { clampLimit, buildSearchRequest, DEFAULT_LIMIT, MAX_LIMIT } from '@/lib/mcp/search-tool';
import type { McpRetailer } from '@/lib/mcp/retailers';
import { searchRequestSchema } from '@/search/schemas';
import type { SearchRequest } from '@/search/types';

const resolveRequestedRetailersMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/mcp/retailers', () => ({
  resolveRequestedRetailers: resolveRequestedRetailersMock,
}));

function retailer(id: string, name: string, searchable: boolean, note?: string): McpRetailer {
  return { id: id as McpRetailer['id'], name, searchable, note };
}

/** Narrow a successful build, failing loudly if the build was refused. */
function built(args: Parameters<typeof buildSearchRequest>[0]): {
  request: SearchRequest;
  limit: number;
  rejectedRetailers: McpRetailer[];
} {
  const result = buildSearchRequest(args);
  if (!result.ok) throw new Error(`expected a built request, got: ${result.message}`);
  return result.built;
}

beforeEach(() => {
  resolveRequestedRetailersMock.mockReset();
});

describe('clampLimit', () => {
  it('defaults when the caller says nothing', () => {
    expect(DEFAULT_LIMIT).toBe(10);
    expect(clampLimit(undefined)).toBe(DEFAULT_LIMIT);
  });

  it('floors at 1 and caps at MAX_LIMIT', () => {
    expect(MAX_LIMIT).toBe(30);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(-12)).toBe(1);
    expect(clampLimit(1_000)).toBe(MAX_LIMIT);
  });

  it('floors a fractional limit', () => {
    expect(clampLimit(7.9)).toBe(7);
    expect(clampLimit(0.5)).toBe(1);
  });

  it('defaults for a non-finite limit', () => {
    expect(clampLimit(Number.NaN)).toBe(DEFAULT_LIMIT);
    expect(clampLimit(Number.POSITIVE_INFINITY)).toBe(DEFAULT_LIMIT);
  });
});

describe('buildSearchRequest — mapping', () => {
  it('maps prices and currency onto preferences.budget', () => {
    const { request } = built({ query: 'robot vacuum', max_price: 250, min_price: 75, currency: 'usd' });

    expect(request.preferences?.budget).toEqual({ max: 250, min: 75, currency: 'USD' });
  });

  it('adds no budget at all when the caller stated no price or currency', () => {
    const { request } = built({ query: 'robot vacuum' });

    expect('budget' in (request.preferences ?? {})).toBe(false);
  });

  it("adds no allowedConditions for 'any' and exactly the stated one otherwise", () => {
    const anyCondition = built({ query: 'robot vacuum', condition: 'any' }).request;
    const used = built({ query: 'robot vacuum', condition: 'used' }).request;

    expect(anyCondition.preferences?.allowedConditions).toBeUndefined();
    expect(used.preferences?.allowedConditions).toEqual(['used']);
  });

  it('keeps only the searchable retailers the caller named', () => {
    resolveRequestedRetailersMock.mockReturnValue({
      searchable: ['walmart', 'ebay'],
      rejected: [retailer('target', 'Target', false, 'Target is not currently searchable.')],
    });

    const result = buildSearchRequest({ query: 'robot vacuum', retailers: ['Walmart', 'eBay', 'target'] });
    if (!result.ok) throw new Error(result.message);

    expect(result.built.request.preferences?.includedProviders).toEqual(['walmart', 'ebay']);
    expect(result.built.rejectedRetailers.map((r) => r.id)).toEqual(['target']);
  });

  it('maps limit onto preferences.maxResults after clamping', () => {
    expect(built({ query: 'robot vacuum', limit: 5 }).request.preferences?.maxResults).toBe(5);
    expect(built({ query: 'robot vacuum', limit: 500 }).request.preferences?.maxResults).toBe(
      MAX_LIMIT
    );
  });

  it('maps each sort onto the request ordering', () => {
    const sortOf = (sort: Parameters<typeof built>[0]['sort']) =>
      built({ query: 'robot vacuum', sort }).request.sort;

    expect(sortOf('price_low_to_high')).toBe('price-asc');
    expect(sortOf('price_high_to_low')).toBe('price-desc');
    expect(sortOf('rating')).toBe('rating-desc');
    expect(sortOf('relevance')).toBe('relevance');
  });

  it('leaves sort off the request entirely when the caller did not ask', () => {
    const { request } = built({ query: 'robot vacuum' });

    expect('sort' in request).toBe(false);
  });

  it('maps country and postal code onto a destination with the country uppercased', () => {
    expect(built({ query: 'robot vacuum', country: 'us', postal_code: '94107' }).request.destination)
      .toEqual({ country: 'US', postalCode: '94107' });

    expect(built({ query: 'robot vacuum', country: 'ca' }).request.destination).toEqual({
      country: 'CA',
      postalCode: undefined,
    });
  });

  it('trims the query and builds no destination when neither country nor postal code was given', () => {
    const { request } = built({ query: '  robot vacuum  ' });

    expect(request.query).toBe('robot vacuum');
    expect('destination' in request).toBe(false);
  });

  it('refuses a postal code without a country rather than silently going national', () => {
    // Accepting it and dropping the field would return national pricing while
    // the model believes it asked for a local one.
    const result = buildSearchRequest({ query: 'robot vacuum', postal_code: '94107' });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('postal_code needs a country');
  });
});

describe('buildSearchRequest — provider coverage', () => {
  it('is off for any explicit ordering', () => {
    for (const sort of ['price_low_to_high', 'price_high_to_low', 'rating'] as const) {
      expect(
        built({ query: 'robot vacuum', sort }).request.preferences?.providerCoverage,
        `coverage for ${sort}`
      ).toBe(0);
    }
  });

  it('is on when the caller did not ask for an ordering, or asked for relevance', () => {
    expect(built({ query: 'robot vacuum' }).request.preferences?.providerCoverage).toBe(1);
    expect(built({ query: 'robot vacuum', sort: 'relevance' }).request.preferences?.providerCoverage)
      .toBe(1);
  });
});

describe('buildSearchRequest — unsearchable retailer filter', () => {
  it('refuses the search and explains itself when nothing named can be searched', () => {
    resolveRequestedRetailersMock.mockReturnValue({
      searchable: [],
      rejected: [
        retailer('target', 'Target', false, 'Target is not currently searchable.'),
        retailer('nowhere', 'nowhere', false, 'not a retailer this server knows'),
      ],
    });

    const result = buildSearchRequest({ query: 'robot vacuum', retailers: ['target', 'nowhere'] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('None of the requested retailers can be searched');
    expect(result.message).toContain('Target is not currently searchable.');
    expect(result.message).toContain('list_retailers');
    expect(result.rejected).toHaveLength(2);
  });

  it('never produces a request when it refuses', () => {
    resolveRequestedRetailersMock.mockReturnValue({ searchable: [], rejected: [] });

    const result = buildSearchRequest({ query: 'robot vacuum', retailers: ['target'] });

    expect(result.ok).toBe(false);
    expect('built' in result).toBe(false);
  });
});

describe('buildSearchRequest — validated by the search schema', () => {
  it('produces a request the API schema accepts', () => {
    resolveRequestedRetailersMock.mockReturnValue({
      searchable: ['walmart', 'ebay'],
      rejected: [retailer('target', 'Target', false, 'Target is not currently searchable.')],
    });

    const result = buildSearchRequest({
      query: 'robot vacuum with mop',
      min_price: 100,
      max_price: 600,
      currency: 'usd',
      condition: 'refurbished',
      retailers: ['walmart', 'ebay', 'target'],
      sort: 'price_low_to_high',
      limit: 12,
      country: 'us',
      postal_code: '94107',
    });
    if (!result.ok) throw new Error(result.message);

    expect(() => searchRequestSchema.parse(result.built.request)).not.toThrow();
  });

  it('accepts the unconstrained shape too', () => {
    const { request } = built({ query: 'robot vacuum' });

    expect(() => searchRequestSchema.parse(request)).not.toThrow();
  });
});
