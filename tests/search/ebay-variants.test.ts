// ── eBay variation groups ──────────────────────────────────────────────
// eBay search returns one representative item per variation group. The
// adapter hydrates the group so the filter panel and modal can show colour/size
// options and each variation's stock, while keeping the extra calls bounded.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { ebayAPI } from '@/lib/ebay';
import { getProvider } from '@/search/providers/adapter';

const groupHref = (id: string) =>
  `https://api.ebay.com/buy/browse/v1/item/get_items_by_item_group?item_group_id=grp-${id}`;

const summary = (id: string, extra: Record<string, unknown> = {}) => ({
  itemId: `item-${id}`,
  title: 'Cotton Tee',
  price: { value: '25.00', currency: 'USD' },
  image: { imageUrl: `https://img.example/${id}.jpg` },
  itemWebUrl: `https://www.ebay.com/itm/${id}`,
  localizedAspects: [
    { localizedName: 'Color', localizedValues: ['Red'] },
    { localizedName: 'Size', localizedValues: ['M'] },
    { localizedName: 'Type', localizedValues: ['Shirt'] },
  ],
  availability: [{ estimatedAvailabilityStatus: 'IN_STOCK' }],
  ...extra,
});

describe('ebay adapter variation groups', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hydrates variants with colour/size options, stock and per-variant image', async () => {
    vi.spyOn(ebayAPI, 'searchProducts').mockResolvedValue({
      itemSummaries: [
        summary('a', {
          itemGroupHref: groupHref('a'),
          availability: [{ estimatedAvailabilityStatus: 'IN_STOCK' }],
        }),
      ],
    } as Awaited<ReturnType<typeof ebayAPI.searchProducts>>);
    vi.spyOn(ebayAPI, 'getItemGroupItems').mockResolvedValue({
      items: [
        summary('a'),
        summary('b', {
          localizedAspects: [
            { localizedName: 'Color', localizedValues: ['Blue'] },
            { localizedName: 'Size', localizedValues: ['S'] },
            { localizedName: 'Type', localizedValues: ['Shirt'] },
          ],
          availability: [{ estimatedAvailabilityStatus: 'OUT_OF_STOCK' }],
          image: { imageUrl: 'https://img.example/b-blue.jpg' },
        }),
      ],
    });

    const result = await getProvider('ebay').search({
      requestId: 'req-ebay-1',
      query: 'cotton tee',
      resultLimit: 20,
    });

    expect(result.products).toHaveLength(1);
    const variants = result.products[0].variants;
    expect(variants).toHaveLength(2);
    expect(variants?.[0]).toMatchObject({
      providerVariantId: 'item-a',
      selectedOptions: [
        { name: 'Color', value: 'Red' },
        { name: 'Size', value: 'M' },
      ],
      availability: 'in_stock',
      imageUrl: 'https://img.example/a.jpg',
    });
    expect(variants?.[1]).toMatchObject({
      providerVariantId: 'item-b',
      selectedOptions: [
        { name: 'Color', value: 'Blue' },
        { name: 'Size', value: 'S' },
      ],
      availability: 'out_of_stock',
      imageUrl: 'https://img.example/b-blue.jpg',
      productUrl: 'https://www.ebay.com/itm/b',
    });
    expect(variants?.[0].selectedOptions?.some((o) => o.name === 'Type')).toBe(false);
    // The representative was in stock, so the parent stays purchasable.
    expect(result.products[0].availability).toBe('in_stock');
  });

  it('reports a failed variation group instead of silently hiding options', async () => {
    vi.spyOn(ebayAPI, 'searchProducts').mockResolvedValue({
      itemSummaries: [summary('a', { itemGroupHref: groupHref('a') })],
    } as Awaited<ReturnType<typeof ebayAPI.searchProducts>>);
    vi.spyOn(ebayAPI, 'getItemGroupItems').mockRejectedValue(new Error('boom'));

    const result = await getProvider('ebay').search({
      requestId: 'req-ebay-2',
      query: 'cotton tee',
      resultLimit: 20,
    });

    expect(result.products).toHaveLength(1);
    expect(result.products[0].variants).toBeUndefined();
    expect(result.warnings).toEqual([
      '1 eBay variation group could not be loaded; variant options may be incomplete.',
    ]);
  });
});
