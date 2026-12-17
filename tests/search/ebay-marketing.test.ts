import { afterEach, describe, expect, it, vi } from 'vitest';
import { EbayAPI, EbayScopeUnavailableError } from '@/lib/ebay';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EbayAPI Buy Marketing merchandised products', () => {
  it('requests a buy.marketing token and BEST_SELLING products for the category', async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push(url);
      if (url === 'https://api.ebay.com/identity/v1/oauth2/token') {
        const body = new URLSearchParams(String(init?.body));
        expect(body.get('grant_type')).toBe('client_credentials');
        expect(body.get('scope')).toBe('https://api.ebay.com/oauth/api_scope/buy.marketing');
        return new Response(
          JSON.stringify({ access_token: 'marketing-token', expires_in: 7200, token_type: 'Application Access Token' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://api.ebay.com/buy/marketing/v1/merchandised_product?')) {
        const params = new URL(url).searchParams;
        expect(params.get('category_id')).toBe('293');
        expect(params.get('metric_name')).toBe('BEST_SELLING');
        expect(params.get('limit')).toBe('100');
        const headers = init?.headers as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer marketing-token');
        expect(headers['X-EBAY-C-MARKETPLACE-ID']).toBe('EBAY_US');
        return new Response(
          JSON.stringify({
            merchandisedProducts: [{ epid: '123', title: 'Catalog TV' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`unexpected request ${url}`);
    });

    const api = new EbayAPI('test-id', 'test-secret');
    const response = await api.getMerchandisedProducts('293', 250);

    expect(response.merchandisedProducts?.[0]?.epid).toBe('123');
    expect(calls).toHaveLength(2);
  });

  it('remembers invalid_scope and skips the token endpoint on later calls', async () => {
    let tokenCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      tokenCalls++;
      expect(String(input)).toBe('https://api.ebay.com/identity/v1/oauth2/token');
      return new Response(
        JSON.stringify({ error: 'invalid_scope', error_description: 'not granted' }),
        { status: 400, statusText: 'Bad Request', headers: { 'Content-Type': 'application/json' } }
      );
    });

    const api = new EbayAPI('test-id', 'test-secret');
    await expect(api.getMerchandisedProducts('293')).rejects.toBeInstanceOf(EbayScopeUnavailableError);
    await expect(api.getMerchandisedProducts('293')).rejects.toBeInstanceOf(EbayScopeUnavailableError);
    expect(tokenCalls).toBe(1);
  });
});
