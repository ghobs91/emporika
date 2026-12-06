// ── Best Buy category scoping ──────────────────────────────────────────
//
// Best Buy's `(search=…)` order is phrase-blind, so a console query answers
// with PS4 games. `searchProducts` therefore resolves a catalogue category
// first, probes it, and only falls back to the unscoped search when the
// category has nothing. These tests pin the request sequence; fetch is stubbed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();

beforeEach(async () => {
  process.env.BESTBUY_API_KEY = 'test-key';
  const { resetBestBuyProductQueue } = await import('@/lib/bestbuy');
  resetBestBuyProductQueue();
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const json = (body: unknown) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'content-type': 'application/json' },
});

const CATEGORIES = {
  categories: [
    {
      id: 'pcmcat1572034351415',
      name: 'PlayStation 5',
      path: [
        { id: 'cat00000', name: 'Best Buy' },
        { id: 'abcat0700000', name: 'Video Games' },
        { id: 'pcmcat1741974777714', name: 'PlayStation' },
        { id: 'pcmcat1572034351415', name: 'PlayStation 5' },
      ],
  },
  ],
};

const catalog = (names: string[]) => ({
  from: 1,
  to: names.length,
  total: names.length,
  pageSize: 10,
  currentPage: 1,
  products: names.map((name, index) => ({ sku: 100 + index, name, type: 'HardGood', regularPrice: 1, salePrice: 1, onSale: false, url: 'https://example.test' })),
});

/**
 * Route by URL rather than by call order: a queued request from the previous
 * test can still land here, and `mockResolvedValueOnce` chains would then
 * shift by one.
 */
function serve({ categories = CATEGORIES, scoped = catalog([]), unscoped = catalog(['Something Else']) } = {}) {
  fetchMock.mockImplementation(async (url: string) => {
    const href = String(url);
    if (href.includes('/categories')) return json(categories);
    if (href.includes('categoryPath.id')) return json(scoped);
    return json(unscoped);
  });
}

/** Run a search to completion across the queue's 1s gaps. */
async function run<T>(promise: Promise<T>): Promise<T> {
  for (let i = 0; i < 8; i += 1) await vi.advanceTimersByTimeAsync(1_200);
  return promise;
}

const urls = () => fetchMock.mock.calls.map(([url]) => String(url));

describe('Best Buy category scoping', () => {
  it('searches the matched category instead of the raw phrase', async () => {
    const { bestBuyAPI } = await import('@/lib/bestbuy');
    serve({ scoped: catalog(['PlayStation 5 Console']), unscoped: catalog(['Wrong Thing']) });

    const result = await run(bestBuyAPI.searchProducts({ query: 'playstation 5 console', pageSize: 10 }));

    expect(result.products?.[0]?.name).toBe('PlayStation 5 Console');
    expect(urls().some((url) => url.includes('/categories((search=playstation%205%20console))'))).toBe(true);
    const scopedCalls = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('categoryPath.id'));
    expect(scopedCalls.at(-1)).toContain('(categoryPath.id="pcmcat1572034351415")');
  });

  it('falls back to the unscoped search when the category holds nothing', async () => {
    const { bestBuyAPI } = await import('@/lib/bestbuy');
    serve({ scoped: catalog([]), unscoped: catalog(['Something Else']) });

    const result = await run(bestBuyAPI.searchProducts({ query: 'playstation 5 console', pageSize: 10 }));

    expect(result.products?.[0]?.name).toBe('Something Else');
    const calls = urls();
    expect(calls.some((url) => url.includes('categoryPath.id'))).toBe(true);
    expect(calls.at(-1)).not.toContain('categoryPath.id');
  });

  it('skips the lookup entirely when scoping is off', async () => {
    const { bestBuyAPI } = await import('@/lib/bestbuy');
    serve({ scoped: catalog(['Wrong Thing']), unscoped: catalog(['Raw Order']) });

    await run(bestBuyAPI.searchProducts({ query: 'playstation 5 console', pageSize: 10, categoryScope: false }));

    const calls = urls();
    expect(calls.some((url) => url.includes('/categories'))).toBe(false);
    expect(calls.some((url) => url.includes('categoryPath.id'))).toBe(false);
  });

  it('still searches when the category lookup fails', async () => {
    const { bestBuyAPI } = await import('@/lib/bestbuy');
    fetchMock.mockImplementation(async (url: string) => {
      const href = String(url);
      if (href.includes('/categories')) return new Response('{"error":"nope"}', { status: 500 });
      return json(catalog(['Fallback Console']));
    });

    const result = await run(bestBuyAPI.searchProducts({ query: 'playstation 5 console', pageSize: 10 }));

    expect(result.products?.[0]?.name).toBe('Fallback Console');
  });
});
