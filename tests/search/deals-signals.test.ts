import { describe, expect, it } from 'vitest';
import type { BestBuyProduct } from '@/types/bestbuy';
import type { EbayItemSummary } from '@/types/ebay';
import type { WalmartProduct } from '@/types/walmart';
import {
  normalizeBestBuyProduct,
  normalizeEbayProduct,
  normalizeWalmartProduct,
} from '@/types/unified';

function walmartItem(overrides: Partial<WalmartProduct> = {}): WalmartProduct {
  return {
    itemId: 17567719685,
    parentItemId: 0,
    name: 'Mainstays 12-Cup Drip Coffee Maker',
    msrp: 24.99,
    salePrice: 16.96,
    upc: '000000000000',
    categoryPath: 'Home/Kitchen/Coffee Makers',
    thumbnailImage: 'https://i5.walmartimages.com/a.jpg',
    productTrackingUrl: '',
    productUrl: 'https://www.walmart.com/ip/17567719685',
    ...overrides,
  };
}

describe('Walmart sale signals', () => {
  it('records a clearance flag with the strikethrough price', () => {
    const product = normalizeWalmartProduct(
      walmartItem({ clearance: true, strikeThroughPrice: 24.99 })
    );
    expect(product.sale).toEqual({
      kind: 'clearance',
      label: 'Clearance',
      wasPrice: 24.99,
      declaredBy: 'walmart',
      evidence: 'merchant-flag',
    });
  });

  it('records a bare MSRP as the merchant list price, not as a clearance', () => {
    // Walmart shows this comparison on the product page; the feeds cap how far
    // it is trusted, but the provenance must stay explicit.
    const product = normalizeWalmartProduct(walmartItem({ msrp: 24.99, salePrice: 16.96 }));
    expect(product.originalPrice).toBe(24.99);
    expect(product.sale).toEqual({
      kind: 'compare-at',
      label: 'Was price',
      wasPrice: 24.99,
      declaredBy: 'walmart',
      evidence: 'merchant-compare-at',
    });
  });

  it('treats a strikethrough price without a flag as a merchant compare-at (rollback)', () => {
    const product = normalizeWalmartProduct(
      walmartItem({ clearance: false, strikeThroughPrice: 29.88, salePrice: 15 })
    );
    expect(product.sale).toMatchObject({
      kind: 'compare-at',
      label: 'Rollback',
      wasPrice: 29.88,
      evidence: 'merchant-compare-at',
    });
  });

  it('ignores the catalog-wide seasonal flags', () => {
    const product = normalizeWalmartProduct(
      walmartItem({ extraSavings: true, annualEvent: true, msrp: 16.96, salePrice: 16.96 })
    );
    expect(product.sale).toBeUndefined();
  });

  it('prefers the most specific flag when several are set', () => {
    const product = normalizeWalmartProduct(
      walmartItem({ clearance: true, flashDeal: true, strikeThroughPrice: 24.99 })
    );
    expect(product.sale?.kind).toBe('clearance');
  });
});

function bestBuyProduct(overrides: Partial<BestBuyProduct> = {}): BestBuyProduct {
  return {
    sku: 1234567,
    name: 'Sony WH-1000XM5 Wireless Headphones',
    type: 'HardGood',
    regularPrice: 399.99,
    salePrice: 329.99,
    onSale: true,
    url: 'https://www.bestbuy.com/site/1234567.p',
    ...overrides,
  };
}

describe('Best Buy sale signals', () => {
  it('records the onSale flag with the regular price as the comparison', () => {
    const product = normalizeBestBuyProduct(bestBuyProduct());
    expect(product.sale).toEqual({
      kind: 'on-sale',
      label: 'On sale',
      wasPrice: 399.99,
      declaredBy: 'bestbuy',
      evidence: 'merchant-flag',
    });
  });

  it('records nothing when Best Buy does not mark the item on sale', () => {
    const product = normalizeBestBuyProduct(bestBuyProduct({ onSale: false }));
    expect(product.sale).toBeUndefined();
  });
});

function ebayItem(overrides: Partial<EbayItemSummary> = {}): EbayItemSummary {
  return {
    itemId: 'v1|123|0',
    title: 'Sony WH-1000XM5 Wireless Headphones',
    price: { value: '299.99', currency: 'USD' },
    marketingPrice: { originalPrice: { value: '399.99', currency: 'USD' } },
    ...overrides,
  };
}

describe('eBay sale signals', () => {
  it('records eBay marketingPrice as a seller-declared discount', () => {
    const product = normalizeEbayProduct(ebayItem());
    expect(product.sale).toEqual({
      kind: 'on-sale',
      label: 'Seller discount',
      wasPrice: 399.99,
      declaredBy: 'ebay',
      evidence: 'merchant-flag',
    });
  });

  it('records nothing without a marketingPrice block', () => {
    const product = normalizeEbayProduct(ebayItem({ marketingPrice: undefined }));
    expect(product.sale).toBeUndefined();
  });
});
