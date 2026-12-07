// ── Shopify head tests ──────────────────────────────────────────────────
//
// The regression these pin is concrete: the home page shipped a leather tote in
// the electronics row and Chelsea boots in the toys row, because a drifted
// keyword query fell back to its raw result whenever too few items passed the
// categoriser. Drift must never become a card, however popular it is.

import { describe, it, expect } from 'vitest';
import { buildShopifyHead, SHOPIFY_HEAD_LIMIT } from '@/search/shopify-head';
import type { ShopifyProduct } from '@/types/shopify';

const money = (amount: number) => ({ amount: String(amount), currency: 'USD' });

function product(
  id: string,
  title: string,
  options: { description?: string; reviews?: number; rating?: number } = {}
): ShopifyProduct {
  return {
    id: `gid://shopify/p/${id}`,
    title,
    description: { plain: options.description ?? '' },
    url: `https://shop.example/products/${id}`,
    price_range: { min: money(19.99), max: money(19.99) },
    rating: { value: options.rating ?? 4.8, scale_max: 5, count: options.reviews ?? 100 },
  } as unknown as ShopifyProduct;
}

describe('buildShopifyHead', () => {
  it('keeps only items the categoriser files under the asking department', () => {
    const head = buildShopifyHead(
      [
        product('a', 'Samsung 65" Smart TV', { description: '4K UHD television' }),
        product('b', 'Leather Tote Bag', { reviews: 9000 }),
        product('c', 'Apple MacBook Air Laptop', { description: '13 inch notebook computer' }),
      ],
      'electronics'
    );

    expect(head.products.map((item) => item.title)).toEqual([
      'Samsung 65" Smart TV',
      'Apple MacBook Air Laptop',
    ]);
    // The popular tote is drift, and popularity is not an argument for it.
    expect(head.products.map((item) => item.title)).not.toContain('Leather Tote Bag');
    expect(head.onCategory).toBe(2);
    expect(head.candidates).toBe(3);
  });

  it('drops a query that produced nothing on-category instead of shipping drift', () => {
    const head = buildShopifyHead(
      [
        product('x', "Women's Classic Chelsea Boot", { description: 'slip on footwear' }),
        product('y', "Men's Slim Fit Jeans", { description: 'denim pants' }),
      ],
      'toys'
    );

    expect(head.dropped).toBe(true);
    expect(head.products).toEqual([]);
    expect(head.onCategory).toBe(0);
  });

  it('flags a thin shelf but still uses it', () => {
    const candidates = Array.from({ length: 4 }, (_, index) =>
      product(`t${index}`, `LEGO Building Blocks Set ${index}`, { description: 'toy bricks' })
    );
    const head = buildShopifyHead(candidates, 'toys');

    expect(head.dropped).toBe(false);
    expect(head.thin).toBe(true);
    expect(head.products).toHaveLength(4);
  });

  it('ranks by review count and honours the limit', () => {
    const candidates = Array.from({ length: 30 }, (_, index) =>
      product(`h${index}`, `Wireless Bluetooth Headphones ${index}`, {
        description: 'over ear audio headphones',
        reviews: index * 10,
      })
    );
    const head = buildShopifyHead(candidates, 'electronics');

    expect(head.products).toHaveLength(SHOPIFY_HEAD_LIMIT);
    expect(head.products[0].title).toBe('Wireless Bluetooth Headphones 29');
    expect(head.thin).toBe(false);

    const small = buildShopifyHead(candidates, 'electronics', { limit: 3 });
    expect(small.products).toHaveLength(3);
  });

  it('returns an empty, dropped result for an empty pool', () => {
    expect(buildShopifyHead([], 'home')).toEqual({
      products: [],
      onCategory: 0,
      candidates: 0,
      dropped: true,
      thin: true,
    });
  });
});

describe('buildShopifyHead and useful-but-misleading copy', () => {
  it('does not let "fits a 13-inch laptop" turn a tote into electronics', () => {
    // Observed live (2026-12-06): this exact product led the electronics row,
    // because the keyword categoriser saw "laptop" in the description and the
    // taxonomy was not consulted.
    const head = buildShopifyHead(
      [
        product('tote', 'Lola Crossbody Tote — Portland Leather', {
          description:
            'A compact leather crossbody tote that fits a 13-inch laptop, your phone and a notebook.',
          reviews: 4800,
        }),
        product('tv', 'Samsung 65" Smart TV', { description: '4K UHD television' }),
      ],
      'electronics'
    );

    expect(head.products.map((item) => item.title)).toEqual(['Samsung 65" Smart TV']);
    expect(head.onCategory).toBe(1);
  });

  it('uses the name, not the description, to decide what a product is', () => {
    // Same description, two titles: the named speaker is electronics, the
    // unnamed gadget is not guessed at. Descriptions describe compatibility.
    const head = buildShopifyHead(
      [
        product('named', 'Bluetooth Speaker Mini', {
          description: 'wireless speaker that pairs with laptops and phones',
        }),
        product('unnamed', 'Zzqx Pro Gadget', {
          description: 'wireless bluetooth speaker for laptops',
        }),
      ],
      'electronics'
    );

    expect(head.products.map((item) => item.title)).toEqual(['Bluetooth Speaker Mini']);
    expect(head.onCategory).toBe(1);
  });

  it('drops a product it cannot name instead of guessing a department', () => {
    // A backpack with a laptop compartment is a backpack. Guessing from copy is
    // what put bags at the top of the electronics row.
    const head = buildShopifyHead(
      [
        product('bag', 'The Roll Top 20L', {
          description: 'Waterproof roll-top backpack with a padded 16-inch laptop compartment.',
          reviews: 9000,
        }),
        product('misc', 'Zzqx Model 7', { description: 'As seen in the shop.' }),
      ],
      'electronics'
    );

    expect(head.dropped).toBe(true);
    expect(head.products).toEqual([]);
    expect(head.candidates).toBe(2);
  });
});
