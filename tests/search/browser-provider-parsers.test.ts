// ── Extension parser → wire-contract conformance ───────────────────────
//
// The extension fetches Target in the user's browser; the server trusts none
// of it. The single most dangerous failure mode is silent drift
// between what a provider module emits and what `browserProviderPayloadSchema`
// accepts: `.strict()` rejects the *entire batch* over one unexpected key, so a
// parser change could empty a retailer without any error surfacing.
//
// These tests run the real provider parser (the same module the service
// worker imports) against a fixture shaped like the response documented in
// `types/target.ts`, then push the output through the actual server schema. No network, no WebGPU — per
// the repo's test policy.

import { describe, expect, it } from 'vitest';
import { browserProviderPayloadSchema } from '@/search/browser-providers';
import { parseResponse as parseTarget } from '@/extension/src/providers/target.js';

// ── Fixtures ───────────────────────────────────────────────────────────

const targetResponse = {
  data: {
    search: {
      total: 2,
      products: [
        {
          tcin: '1010046012',
          item: {
            product_description: { title: 'Anker USB-C Cable, 6ft' },
            primary_brand: { name: 'Anker' },
            enrichment: {
              images: { primary_image_url: 'https://target.scene7.com/is/image/Target/1010046012' },
            },
            product_classification: { product_type_name: 'USB Cables' },
          },
          price: { current_retail: 12.99, reg_retail: 19.99 },
          ratings_and_reviews: {
            statistics: { rating: { average: 4.7, count: 812 } },
          },
          fulfillment: {
            shipping_options: { availability_status: 'IN_STOCK' },
          },
        },
        {
          // No price → must be dropped, never emitted as $0.
          tcin: '1010046013',
          item: { product_description: { title: 'No price listing' } },
        },
      ],
    },
  },
};

// ── Helpers ────────────────────────────────────────────────────────────

/** Push a parser's output through the exact schema the API validates with. */
function assertWireValid(providerId: 'target', products: unknown[]) {
  const parsed = browserProviderPayloadSchema.safeParse({
    providerId,
    query: 'usb cable',
    products,
  });
  if (!parsed.success) {
    throw new Error(
      `${providerId} payload rejected by the wire schema:\n${JSON.stringify(parsed.error.issues, null, 2)}`
    );
  }
  return parsed.data;
}

// ── Target ─────────────────────────────────────────────────────────────

describe('target provider parser', () => {
  const products = parseTarget(targetResponse);

  it('parses only complete products', () => {
    expect(products).toHaveLength(1);
    expect(products[0].providerProductId).toBe('target-1010046012');
  });

  it('emits a payload the server schema accepts', () => {
    const payload = assertWireValid('target', products);
    expect(payload.products).toHaveLength(1);
  });

  it('maps the fields entity resolution and ranking depend on', () => {
    const [product] = products;
    expect(product.title).toBe('Anker USB-C Cable, 6ft');
    expect(product.brand).toBe('Anker');
    expect(product.price).toEqual({ amount: 12.99, currency: 'USD' });
    // 19.99 > 12.99, so it is a genuine list price.
    expect(product.listPrice).toEqual({ amount: 19.99, currency: 'USD' });
    expect(product.condition).toBe('new');
    expect(product.availability).toBe('in_stock');
    expect(product.productUrl).toBe('https://www.target.com/p/-/A-1010046012');
    expect(product.rating).toBe(4.7);
    expect(product.reviewCount).toBe(812);
    expect(product.category).toBe('USB Cables');
  });

  it('never emits an unparseable page as products', () => {
    expect(parseTarget(null)).toEqual([]);
    expect(parseTarget({ data: { search: { products: 'nope' } } })).toEqual([]);
    // A PerimeterX challenge is JSON but has no product array.
    expect(parseTarget({ appId: 'PXGWPp4wUS', blockScript: 'https://captcha.px-cdn.net/x' })).toEqual([]);
  });

  it('never reports a list price below the current price', () => {
    const withRegLower = parseTarget({
      data: {
        search: {
          products: [
            {
              ...targetResponse.data.search.products[0],
              price: { current_retail: 20, reg_retail: 10 },
            },
          ],
        },
      },
    });
    expect(withRegLower[0].listPrice).toBeUndefined();
  });

  it('reports unknown availability instead of guessing in_stock', () => {
    const noFulfillment = parseTarget({
      data: {
        search: {
          products: [
            {
              ...targetResponse.data.search.products[0],
              fulfillment: undefined,
            },
          ],
        },
      },
    });
    expect(noFulfillment[0].availability).toBe('unknown');
  });
});
