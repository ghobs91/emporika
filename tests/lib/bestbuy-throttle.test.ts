// ── Best Buy product-search throttling ──────────────────────────────────
//
// The product-search endpoint shares Best Buy's per-key, per-second quota.
// A gift run fans several searches out across the same second, and every
// request after the first used to answer `403 "reached the per second limit"`,
// which the pipeline silently reported as a retailer with no products.
//
// These tests pin the two behaviours that fix it: searches are serialized with
// a minimum gap, and a throttled request is retried once. No network: fetch is
// stubbed.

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

function ok() {
  return new Response(JSON.stringify({ products: [], total: 0, pageSize: 10, currentPage: 1 }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const throttle = () =>
  new Response('{"errorCode":"403","errorMessage":"The provided API Key has reached the per second limit allotted to it."}', {
    status: 403,
    statusText: 'Over Quota',
  });

describe('Best Buy product search throttling', () => {
  it('does not fire two searches inside the same second', async () => {
    const { bestBuyAPI } = await import('@/lib/bestbuy');
    const times: number[] = [];
    fetchMock.mockImplementation(async () => {
      times.push(Date.now());
      return ok();
    });

    // `categoryScope: false` keeps these to one request each: a scoped search
    // also spends a request on the category lookup.
    const first = bestBuyAPI.searchProducts({ query: 'burr coffee grinder', categoryScope: false });
    const second = bestBuyAPI.searchProducts({ query: 'pour over coffee maker', categoryScope: false });

    await vi.advanceTimersByTimeAsync(0);
    expect(times).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_100);
    await Promise.all([first, second]);
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1_000);
  });

  it('retries once when the per-second limit answers 403', async () => {
    const { bestBuyAPI } = await import('@/lib/bestbuy');
    fetchMock.mockResolvedValueOnce(throttle()).mockResolvedValueOnce(ok());

    const pending = bestBuyAPI.searchProducts({ query: 'ceramic mug set', categoryScope: false });
    await vi.advanceTimersByTimeAsync(1_200);
    await vi.advanceTimersByTimeAsync(1_200);
    const result = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.products).toEqual([]);
  });

  it('does not retry a non-quota failure and surfaces it', async () => {
    const { bestBuyAPI } = await import('@/lib/bestbuy');
    fetchMock.mockResolvedValue(new Response('{"error":"bad key"}', { status: 401 }));

    const pending = bestBuyAPI.searchProducts({ query: 'ceramic mug set', categoryScope: false });
    // Attach the rejection expectation before advancing the clock so the
    // pending rejection is never momentarily unhandled.
    const rejection = expect(pending).rejects.toThrow(/Best Buy products API error: 401/);
    await vi.advanceTimersByTimeAsync(1_200);
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
