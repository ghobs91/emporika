import { describe, it, expect } from 'vitest';
import { getMerchantFavicon, getRetailerInfo } from '@/lib/retailer';

describe('getMerchantFavicon', () => {
  it('uses the shipped asset for a merchant that is also a retailer', () => {
    // The same store must not look like two different stores depending on
    // whether it answered as a retailer or as a Shopify merchant.
    expect(getMerchantFavicon('Target', 'target.com')).toBe(getRetailerInfo('target').favicon);
    expect(getMerchantFavicon("Lowe's", 'lowes.com')).toBe(getRetailerInfo('lowes').favicon);
    expect(getMerchantFavicon('Lowe’s')).toBe(getRetailerInfo('lowes').favicon);
    expect(getMerchantFavicon('Best Buy', 'bestbuy.com')).toBe(
      getRetailerInfo('bestbuy').favicon
    );
  });

  it('falls back to favicon.ico on the merchant storefront', () => {
    expect(getMerchantFavicon('Home Depot', 'www.homedepot.com')).toBe(
      'https://homedepot.com/favicon.ico'
    );
    expect(getMerchantFavicon('Nordstrom', 'shop.nordstrom.com')).toBe(
      'https://shop.nordstrom.com/favicon.ico'
    );
  });

  it('returns nothing when there is no storefront to serve an icon', () => {
    expect(getMerchantFavicon('Home Depot')).toBe('');
    expect(getMerchantFavicon('Home Depot', '   ')).toBe('');
  });

  it('never turns a payload value into an arbitrary URL', () => {
    // The domain arrives from a retailer payload, so it is validated as a bare
    // hostname before it becomes an image source: no scheme, no path, no port,
    // and nothing that is not a public-looking hostname.
    for (const domain of [
      'javascript:alert(1)',
      'localhost',
      '127.0.0.1',
      'a.b',
      'evil.example.com:8443',
      'ftp://files.example.com',
    ]) {
      expect(getMerchantFavicon('Unknown Store', domain), domain).toBe('');
    }
    // A path or scheme on a real host is trimmed back to that host.
    expect(getMerchantFavicon('Unknown Store', 'https://evil.example.com/steal.png?x=1')).toBe(
      'https://evil.example.com/favicon.ico'
    );
    expect(getMerchantFavicon('Unknown Store', 'evil.example.com/path')).toBe(
      'https://evil.example.com/favicon.ico'
    );
  });
});
